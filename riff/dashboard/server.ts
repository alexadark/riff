import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { Hono } from "hono";
import { selectReadyPhase } from "../lib/phase-selection.mjs";
import { stateDirFor } from "../lib/core/paths.mjs";
import { dashboardPhaseDir as phaseDir, dashboardRoadmap as parseRoadmap, observationList, type DashboardPhase as RoadmapPhase, type DashboardRoadmap as Roadmap } from "../lib/dashboard.mjs";
import { streamSSE } from "hono/streaming";
import {
  addProject,
  findFrameworkRoot,
  loadProfile,
  removeProject,
  resolveProjectConfig,
  resolveRegistry,
  type DashboardConfig,
  type DashboardLevel,
  type RegistryEntry,
} from "./parsers/profile.ts";
import {
  availableExplainLevels,
  extractDuration,
  readGates,
  resolvePhaseFiles,
  safeRead,
  type GateEntry,
} from "./parsers/phase.ts";
import { parseProjectState } from "./parsers/state.ts";
import { ProjectWatcher, type WatcherEvent } from "./services/watcher.ts";
import { diffStatForPhase } from "./services/git.ts";

type ExplainLevel = "technical" | "simple" | "eli5";

// ---------- Resolve framework root ----------

const FRAMEWORK_ROOT = findFrameworkRoot(import.meta.dir);
if (!FRAMEWORK_ROOT) {
  console.warn(
    "[server] could not locate RIFF framework root (no profile.yaml.example found above " +
      `${import.meta.dir}). Falling back to dashboard parent.`,
  );
}
const RESOLVED_FRAMEWORK_ROOT = FRAMEWORK_ROOT ?? join(import.meta.dir, "..");
const DASHBOARD_INSTANCE = process.env.RIFF_DASHBOARD_INSTANCE ?? "unmanaged";

// Boot-time snapshot used only for the startup banner. All API responses
// re-resolve the profile per request so edits to profile.yaml take effect
// without a server restart.
const { config: BOOT_CONFIG } = loadProfile(RESOLVED_FRAMEWORK_ROOT);

console.log(`[server] framework root: ${RESOLVED_FRAMEWORK_ROOT}`);
console.log(`[server] dashboard config: level=${BOOT_CONFIG.level} language=${BOOT_CONFIG.language}`);
console.log(`[server] registry: ${BOOT_CONFIG.projects.length} project(s)`);

// ---------- Shared event bus ----------

type ProjectScopedEvent = WatcherEvent & { project: string };

const sseSubscribers = new Set<(event: ProjectScopedEvent) => void>();

function broadcast(event: ProjectScopedEvent): void {
  for (const sub of sseSubscribers) {
    try {
      sub(event);
    } catch (err) {
      console.warn(`[sse] subscriber error:`, err);
    }
  }
}

// ---------- Project contexts ----------

interface ProjectContext {
  slug: string;
  root: string;
  watcher: ProjectWatcher;
}

/**
 * Build a per-project DashboardConfig. Level + language come from the
 * project override (if any), framework profile, or default baseline.
 * `projects` stays empty because the registry is framework-scoped.
 *
 * Called per request so that edits to `.planning/profile.yaml` (or to the
 * framework `profile.yaml`) take effect without a server restart. Cheap:
 * resolveProfile reads two short YAML files from disk.
 */
function projectConfigFor(projectRoot: string): DashboardConfig {
  const project = resolveProjectConfig(projectRoot, RESOLVED_FRAMEWORK_ROOT);
  return {
    level: project.level,
    language: project.language,
    projects: [],
  };
}

const contexts = new Map<string, ProjectContext>();

function buildContexts(registry: RegistryEntry[]): void {
  // Tear down any contexts that are no longer in the registry.
  const wantedSlugs = new Set(registry.filter((e) => e.exists).map((e) => e.slug));
  for (const [slug, ctx] of contexts) {
    if (!wantedSlugs.has(slug)) {
      void ctx.watcher.stop();
      contexts.delete(slug);
    }
  }
  // Spin up any new contexts.
  for (const entry of registry) {
    if (!entry.exists) continue;
    if (contexts.has(entry.slug)) continue;
    const watcher = new ProjectWatcher(entry.root);
    watcher.subscribe((event) => broadcast({ ...event, project: entry.slug }));
    watcher.start();
    contexts.set(entry.slug, {
      slug: entry.slug,
      root: entry.root,
      watcher,
    });
  }
}

function currentRegistry(): RegistryEntry[] {
  // Re-read from disk on every call so add/remove are immediately visible.
  const { config } = loadProfile(RESOLVED_FRAMEWORK_ROOT);
  return resolveRegistry(config.projects);
}

// Initial wiring.
buildContexts(currentRegistry());

// ---------- Helpers ----------

function findPhase(roadmap: Roadmap | null, id: string): RoadmapPhase | null {
  if (!roadmap) return null;
  return roadmap.phases.find((p) => p.id === id) ?? null;
}

function phaseStatus(
  projectRoot: string,
  phase: RoadmapPhase,
  level: DashboardLevel,
): {
  has_explain: boolean;
  has_explain_post: boolean;
  available_levels: string[];
} {
  const files = resolvePhaseFiles(projectRoot, phase, level);
  return {
    has_explain: !!files.explain,
    has_explain_post: !!files.explain_post,
    available_levels: availableExplainLevels(projectRoot, phase),
  };
}

function firstContentLine(content: string | null): string | null {
  if (!content) return null;
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("```")) continue;
    return trimmed;
  }
  return null;
}

function explainPreview(projectRoot: string, phase: RoadmapPhase, level: DashboardLevel): string | null {
  const files = resolvePhaseFiles(projectRoot, phase, level);
  const sourcePath = files.explain_post ?? files.explain;
  if (!sourcePath) return null;
  return firstContentLine(safeRead(sourcePath));
}

function projectName(projectRoot: string, roadmap: Roadmap | null): string {
  if (roadmap?.name) return roadmap.name;
  return basename(projectRoot);
}

function isValidLevel(value: string | undefined): value is ExplainLevel {
  return value === "technical" || value === "simple" || value === "eli5";
}

interface ProgressBreakdown {
  total: number;
  done: number;
  in_progress: number;
  todo: number;
  blocked: number;
  skipped: number;
}

function progressOf(roadmap: Roadmap | null): ProgressBreakdown {
  const out: ProgressBreakdown = { total: 0, done: 0, in_progress: 0, todo: 0, blocked: 0, skipped: 0 };
  if (!roadmap) return out;
  for (const p of roadmap.phases) {
    out.total += 1;
    if (p.status === "done") out.done += 1;
    else if (p.status === "in-progress") out.in_progress += 1;
    else if (p.status === "todo") out.todo += 1;
    else if (p.status === "blocked") out.blocked += 1;
    else if (p.status === "skipped") out.skipped += 1;
  }
  return out;
}

function activePhase(roadmap: Roadmap | null): { id: string; slug: string; title: string } | null {
  if (!roadmap) return null;
  const target = roadmap.phases.find((p) => p.status === "in-progress");
  if (!target) return null;
  return { id: target.id, slug: target.slug, title: target.title };
}

function lastModifiedMs(projectRoot: string): number | null {
  // Use the freshest mtime across ROADMAP.yaml, STATE.md, and the phases dir.
  const candidates = [
    join(projectRoot, "ROADMAP.yaml"),
    join(projectRoot, "STATE.md"),
    join(projectRoot, ".planning"),
    join(projectRoot, stateDirFor(projectRoot), "state.json"),
    join(projectRoot, stateDirFor(projectRoot), "events.ndjson"),
    join(projectRoot, stateDirFor(projectRoot), "dashboard"),
    join(projectRoot, ".uxtest", "runs"),
  ];
  let latest: number | null = null;
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    try {
      const m = statSync(p).mtimeMs;
      if (latest === null || m > latest) latest = m;
    } catch {
      /* ignore */
    }
  }
  return latest;
}

function hasUxRuns(projectRoot: string): boolean {
  const runsPath = join(projectRoot, ".uxtest", "runs");
  try {
    return existsSync(runsPath) && statSync(runsPath).isDirectory();
  } catch {
    return false;
  }
}

function codexOperationalState(projectRoot: string): Record<string, unknown> | null {
  const statePath = join(projectRoot, stateDirFor(projectRoot), "state.json");
  if (!existsSync(statePath)) return null;
  try {
    const state = JSON.parse(readFileSync(statePath, "utf8")) as Record<string, any>;
    const eventsPath = join(projectRoot, stateDirFor(projectRoot), "events.ndjson");
    const events = existsSync(eventsPath)
      ? readFileSync(eventsPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .slice(-12)
          .reverse()
          .map((line) => {
            try { return JSON.parse(line); } catch { return { type: "malformed_event" }; }
          })
      : [];
    const phases = Array.isArray(state.phases) ? state.phases : [];
    const nextReady = selectReadyPhase(phases);
    const phaseNames = (status: string) => phases
      .filter((phase: any) => phase.status === status)
      .map((phase: any) => `${phase.id} - ${phase.title}`);
    return {
      objective: state.project?.objective ?? null,
      active_wave: state.activeWave ?? null,
      last_commit: state.lastCommit ?? null,
      last_validation: state.lastValidation ?? null,
      reviews: state.reviews ?? { functional: null, security: null },
      security_findings: observationList(state),
      improvements: Array.isArray(state.improvements) ? state.improvements : [],
      human_action: state.humanAction ?? null,
      model: state.model ?? null,
      next_ready: nextReady ? `${nextReady.id} - ${nextReady.title}` : null,
      parked: phaseNames("parked"),
      blocked: phaseNames("blocked"),
      awaiting_human: phaseNames("awaiting_human"),
      events,
    };
  } catch (err) {
    console.warn(`[state] failed to read ${statePath}:`, (err as Error).message);
    return null;
  }
}

function safeRunDir(projectRoot: string, runId: string): string | null {
  const runsRoot = resolve(projectRoot, ".uxtest", "runs");
  const candidate = resolve(runsRoot, runId);
  return candidate === runsRoot || candidate.startsWith(`${runsRoot}${sep}`) ? candidate : null;
}

function safeArtifactPath(runDir: string, artifactPath: string): string | null {
  const candidate = resolve(runDir, artifactPath);
  return candidate === runDir || candidate.startsWith(`${runDir}${sep}`) ? candidate : null;
}

function listUxRuns(projectRoot: string): { has_runs_dir: boolean; runs: unknown[] } {
  const runsRoot = join(projectRoot, ".uxtest", "runs");
  if (!hasUxRuns(projectRoot)) return { has_runs_dir: false, runs: [] };

  const runs: unknown[] = [];
  for (const entry of readdirSync(runsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const runDir = join(runsRoot, entry.name);
    const jsonPath = join(runDir, "run.json");
    if (!existsSync(jsonPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
      if (!parsed || typeof parsed !== "object") continue;
      const run = parsed as Record<string, unknown>;
      const stat = statSync(jsonPath);
      runs.push({
        ...run,
        run_id: typeof run.run_id === "string" && run.run_id ? run.run_id : entry.name,
        run_dir: entry.name,
        mtime_ms: stat.mtimeMs,
        flows: Array.isArray(run.flows) ? run.flows : [],
      });
    } catch {
      // Malformed run.json files are ignored so one bad run cannot break the dashboard.
    }
  }

  runs.sort((a, b) => {
    const left = a as { run_id?: unknown; mtime_ms?: unknown };
    const right = b as { run_id?: unknown; mtime_ms?: unknown };
    const byId = String(right.run_id ?? "").localeCompare(String(left.run_id ?? ""));
    if (byId !== 0) return byId;
    return Number(right.mtime_ms ?? 0) - Number(left.mtime_ms ?? 0);
  });
  return { has_runs_dir: true, runs };
}

// ---------- Who may talk to the server ----------

// The server binds to this address only, whatever HOST or HOSTNAME say, so no other machine can reach it.
const LOOPBACK_ADDRESS = "127.0.0.1";

// Names a request may carry in its Host header: the ones that reach 127.0.0.1 on this machine.
// Any other name is refused, even one whose DNS answer is 127.0.0.1, so a page served under that
// name (DNS rebinding) can't read or drive the dashboard. Keep this list in step with the README.
const ACCEPTED_HOSTNAMES = new Set(["127.0.0.1", "localhost"]);

function acceptedHost(host: string | undefined): boolean {
  if (!host) return false;
  try {
    return ACCEPTED_HOSTNAMES.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

/**
 * Gate of every write route. A write is accepted only when:
 * - its Origin header is exactly the dashboard's own origin, `http://` plus the Host the request was
 *   sent to (already checked against ACCEPTED_HOSTNAMES). A missing Origin is refused: browsers send
 *   Origin on every cross-origin request and on same-origin POST and DELETE, so only a non-browser
 *   client or a stripped request lacks it, and neither is the dashboard's page. `null` is refused too.
 * - its content type is application/json, which a cross-site form can't send without a preflight;
 * - its body parses as a JSON object.
 * Returns the parsed body, or the refusal to send.
 */
async function guardWrite(c: any): Promise<{ body: Record<string, any> } | Response> {
  const origin = c.req.header("origin");
  if (!origin || origin !== `http://${c.req.header("host")}`) {
    return c.json({ error: "Write refused: the request doesn't come from the dashboard's own page." }, 403);
  }
  const mediaType = (c.req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return c.json({ error: "Write refused: the body must be JSON (Content-Type: application/json)." }, 415);
  }
  let body: unknown;
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return c.json({ error: "Write refused: the body isn't valid JSON." }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return c.json({ error: "Write refused: the body must be a JSON object." }, 400);
  }
  return { body: body as Record<string, any> };
}

// ---------- App ----------

const app = new Hono();

app.use("*", async (c, next) => {
  if (!acceptedHost(c.req.header("host"))) {
    return c.json({ error: `Request refused: the dashboard answers only on ${[...ACCEPTED_HOSTNAMES].join(" and ")}.` }, 403);
  }
  await next();
});

/** GET /api/instance — side-effect-free dashboard process identity. */
app.get("/api/instance", (c) =>
  c.json({
    framework_root: RESOLVED_FRAMEWORK_ROOT,
    dashboard_instance: DASHBOARD_INSTANCE,
    pid: process.pid,
  }),
);

/** GET /api/projects — overview list of all registered projects. */
app.get("/api/projects", (c) => {
  const registry = currentRegistry();
  buildContexts(registry); // make sure contexts match registry
  const projects = registry.map((entry) => {
    if (!entry.exists) {
      return {
        slug: entry.slug,
        root: entry.root,
        name: basename(entry.root),
        exists: false,
        progress: progressOf(null),
        active_phase: null,
        state: null,
        last_modified_ms: null,
      };
    }
    const roadmap = parseRoadmap(entry.root);
    return {
      slug: entry.slug,
      root: entry.root,
      name: projectName(entry.root, roadmap),
      exists: true,
      progress: progressOf(roadmap),
      active_phase: activePhase(roadmap),
      state: parseProjectState(entry.root),
      last_modified_ms: lastModifiedMs(entry.root),
    };
  });
  // Fresh per-request profile read so edits to profile.yaml take effect
  // without restarting the server.
  const { config: liveConfig } = loadProfile(RESOLVED_FRAMEWORK_ROOT);
  return c.json({
    projects,
    profile: { dashboard: { level: liveConfig.level, language: liveConfig.language } },
    framework_root: RESOLVED_FRAMEWORK_ROOT,
    dashboard_instance: DASHBOARD_INSTANCE,
  });
});

/** POST /api/projects — add a project to the registry. Body: { path: string } */
app.post("/api/projects", async (c) => {
  const guarded = await guardWrite(c);
  if (guarded instanceof Response) return guarded;
  const body = guarded.body;
  const path = typeof body.path === "string" ? body.path.trim() : "";
  if (!path) return c.json({ error: "missing 'path'" }, 400);
  if (!path.startsWith("/")) return c.json({ error: "'path' must be absolute" }, 400);
  if (!existsSync(path)) return c.json({ error: `path does not exist: ${path}` }, 400);

  try {
    const registry = addProject(RESOLVED_FRAMEWORK_ROOT, path);
    buildContexts(registry);
    return c.json({ ok: true, registry });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

/** DELETE /api/projects/:slug — remove a project from the registry. */
app.delete("/api/projects/:slug", async (c) => {
  const guarded = await guardWrite(c);
  if (guarded instanceof Response) return guarded;
  const slug = c.req.param("slug");
  try {
    const registry = removeProject(RESOLVED_FRAMEWORK_ROOT, slug);
    buildContexts(registry);
    return c.json({ ok: true, registry });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

/** POST /api/pick-folder — open native macOS folder picker, return chosen path.
 *  Only works when the dashboard runs on the user's local machine (uses osascript).
 *  Response: { path } on selection, { cancelled: true } if user cancels, { error } otherwise. */
app.post("/api/pick-folder", async (c) => {
  const guarded = await guardWrite(c);
  if (guarded instanceof Response) return guarded;
  if (process.platform !== "darwin") {
    return c.json({ error: "folder picker is only available on macOS" }, 501);
  }
  const script =
    'try\n' +
    '  set chosen to choose folder with prompt "Select project folder"\n' +
    '  return POSIX path of chosen\n' +
    'on error number -128\n' +
    '  return "__CANCELLED__"\n' +
    'end try';
  try {
    const proc = Bun.spawn(["osascript", "-e", script], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      return c.json({ error: stderr.trim() || `osascript exited with ${exitCode}` }, 500);
    }
    const result = stdout.trim().replace(/\/$/, "");
    if (result === "__CANCELLED__" || !result) {
      return c.json({ cancelled: true });
    }
    return c.json({ path: result });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 500);
  }
});

/** GET /api/projects/:slug — single project info + full phase list. */
app.get("/api/projects/:slug", (c) => {
  const slug = c.req.param("slug");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);

  // Fresh per-request profile so a mid-session edit to .planning/profile.yaml
  // (or to the framework profile) takes effect on next render.
  const liveConfig = projectConfigFor(ctx.root);
  const roadmap = parseRoadmap(ctx.root);
  const phases = (roadmap?.phases ?? []).map((p) => {
    const meta = phaseStatus(ctx.root, p, liveConfig.level);
    return {
      id: p.id,
      slug: p.slug,
      title: p.title,
      status: p.status,
      priority: p.priority,
      description: p.description,
      depends_on: p.depends_on,
      has_explain: meta.has_explain,
      has_explain_post: meta.has_explain_post,
      available_levels: meta.available_levels,
      explain_preview: explainPreview(ctx.root, p, liveConfig.level),
    };
  });

  const previewPath = join(ctx.root, ".planning", "preview", "plan-preview.html");
  const has_preview = existsSync(previewPath);

  return c.json({
    slug: ctx.slug,
    root: ctx.root,
    name: projectName(ctx.root, roadmap),
    phases,
    progress: progressOf(roadmap),
    active_phase: activePhase(roadmap),
    state: parseProjectState(ctx.root),
    operational: codexOperationalState(ctx.root),
    config: { level: liveConfig.level, language: liveConfig.language },
    bootstrap_status: null,
    has_preview,
    has_uxruns: hasUxRuns(ctx.root),
  });
});

/** GET /api/projects/:slug/uxruns — parsed uxtest run indexes, newest first. */
app.get("/api/projects/:slug/uxruns", (c) => {
  const slug = c.req.param("slug");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);
  return c.json(listUxRuns(ctx.root));
});

/** GET /api/projects/:slug/uxruns/:runId/artifact?path=... — serve one run artifact. */
app.get("/api/projects/:slug/uxruns/:runId/artifact", (c) => {
  const slug = c.req.param("slug");
  const runId = c.req.param("runId");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);

  const artifactPath = c.req.query("path");
  if (!artifactPath) return c.json({ error: "missing artifact path" }, 400);

  const runDir = safeRunDir(ctx.root, runId);
  if (!runDir) return c.text("forbidden", 403);
  const candidate = safeArtifactPath(runDir, artifactPath);
  if (!candidate) return c.text("forbidden", 403);
  if (!existsSync(candidate)) return c.text("not found", 404);
  try {
    const stat = statSync(candidate);
    if (!stat.isFile()) return c.text("not found", 404);
  } catch {
    return c.text("not found", 404);
  }
  return new Response(Bun.file(candidate));
});

/** Observation triage and improvement decisions are the only project-state writes exposed by the dashboard. */
app.post("/api/projects/:slug/observations/:id", async (c) => {
  const guarded = await guardWrite(c);
  if (guarded instanceof Response) return guarded;
  const body = guarded.body;
  const ctx = contexts.get(c.req.param("slug"));
  if (!ctx || !existsSync(join(ctx.root, stateDirFor(ctx.root), "state.json"))) return c.json({ error: "RIFF project not found" }, 404);
  try {
    if (![body.status, body.revision, body.note].every((value) => typeof value === "string")) return c.json({ error: "Status, revision and reason are required" }, 400);
    const result = execFileSync("node", [join(RESOLVED_FRAMEWORK_ROOT, "bin", "riff.mjs"), "observations", "review",
      "--id", c.req.param("id"), "--revision", body.revision, "--status", body.status, "--note", body.note],
      { cwd: ctx.root, encoding: "utf8", timeout: 10000, maxBuffer: 65536 });
    return c.json(JSON.parse(result));
  } catch (error: any) {
    return c.json({ error: String(error.stderr || error.message).trim() }, 400);
  }
});

app.post("/api/projects/:slug/improvements/:id", async (c) => {
  const guarded = await guardWrite(c);
  if (guarded instanceof Response) return guarded;
  const body = guarded.body;
  const ctx = contexts.get(c.req.param("slug"));
  if (!ctx || !existsSync(join(ctx.root, stateDirFor(ctx.root), "state.json"))) return c.json({ error: "RIFF project not found" }, 404);
  try {
    if (!["taken", "dismissed"].includes(body.status) || typeof body.note !== "string") return c.json({ error: "Status taken or dismissed and a note are required" }, 400);
    const result = execFileSync("node", [join(RESOLVED_FRAMEWORK_ROOT, "bin", "riff.mjs"), "improve", "decide",
      "--id", c.req.param("id"), "--status", body.status, "--note", body.note],
      { cwd: ctx.root, encoding: "utf8", timeout: 10000, maxBuffer: 65536 });
    return c.json({ result: result.trim() });
  } catch (error: any) {
    return c.json({ error: String(error.stderr || error.message).trim() }, 400);
  }
});

/** GET /api/projects/:slug/phase/:id — full detail for one phase. */
app.get("/api/projects/:slug/phase/:id", async (c) => {
  const slug = c.req.param("slug");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);

  const id = c.req.param("id").trim();
  if (!id) {
    return c.json({ error: "invalid phase id" }, 400);
  }
  const roadmap = parseRoadmap(ctx.root);
  const phase = findPhase(roadmap, id);
  if (!phase) {
    return c.json({ error: "phase not found" }, 404);
  }

  const liveConfig = projectConfigFor(ctx.root);
  const levelQuery = c.req.query("level");
  const requestedLevel: ExplainLevel = isValidLevel(levelQuery) ? levelQuery : liveConfig.level;

  const files = resolvePhaseFiles(ctx.root, phase, requestedLevel);
  const explain = files.explain ? safeRead(files.explain) : null;
  const explain_post = files.explain_post ? safeRead(files.explain_post) : null;

  let metadata: {
    duration: string | null;
    files_stat: string | null;
    gates: GateEntry[];
  } | null = null;

  if (phase.status === "done") {
    const summary = files.summary ? safeRead(files.summary) : null;
    const duration = summary ? extractDuration(summary) : null;
    const phaseFolderRel = relative(ctx.root, phaseDir(ctx.root, phase));
    const filesStat = await diffStatForPhase(ctx.root, phaseFolderRel);
    metadata = {
      duration,
      files_stat: filesStat,
      gates: readGates(files.gates),
    };
  }

  const phaseMeta = phaseStatus(ctx.root, phase, liveConfig.level);
  const rawPaths = {
    plan: files.plan,
    summary: files.summary,
    verification: files.verification,
    gates: files.gates,
    refactor: files.refactor,
    plan_review: files.plan_review,
  };

  return c.json({
    project: ctx.slug,
    id: phase.id,
    slug: phase.slug,
    title: phase.title,
    status: phase.status,
    priority: phase.priority,
    description: phase.description,
    depends_on: phase.depends_on,
    explain,
    explain_post,
    current_level: requestedLevel,
    available_levels: phaseMeta.available_levels,
    metadata,
    raw_paths: rawPaths,
    // The raw view (public/app.js, renderRawBody) shows each file with its content.
    raw_files: Object.values(rawPaths)
      .filter((file): file is string => typeof file === "string" && file.length > 0)
      .map((file) => ({ path: relative(ctx.root, file), content: safeRead(file) ?? "" })),
  });
});

/** Explanation artifacts are produced by RIFF start/wave, never by the dashboard. */
app.get("/api/projects/:slug/phase/:id/generate", (c) => {
  return c.json(
    { error: "Dashboard is read-only. Run the RIFF start or wave skill to produce explanations." },
    409,
  );
});

// The plan preview is HTML a project wrote: it runs sandboxed, as a unique origin with no access to the dashboard's
// API, cookies or storage, and loads nothing from the network.
const PREVIEW_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** GET /api/projects/:slug/preview — serve the plan preview HTML if it exists. */
app.get("/api/projects/:slug/preview", (c) => {
  const slug = c.req.param("slug");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);

  const previewPath = join(ctx.root, ".planning", "preview", "plan-preview.html");
  if (!existsSync(previewPath)) {
    return c.json({ error: "no preview available", has_preview: false }, 404);
  }
  const file = Bun.file(previewPath);
  return new Response(file, { headers: PREVIEW_HEADERS });
});

/** GET /api/projects/:slug/preview/status — check if a plan preview exists. */
app.get("/api/projects/:slug/preview/status", (c) => {
  const slug = c.req.param("slug");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);

  const previewPath = join(ctx.root, ".planning", "preview", "plan-preview.html");
  const exists = existsSync(previewPath);
  let mtime: number | null = null;
  if (exists) {
    try {
      mtime = statSync(previewPath).mtimeMs;
    } catch { /* ignore */ }
  }
  return c.json({ has_preview: exists, mtime });
});

/** GET /api/projects/:slug/bootstrap-status — bootstrap progress for one project. */
app.get("/api/projects/:slug/bootstrap-status", (c) => {
  const slug = c.req.param("slug");
  const ctx = contexts.get(slug);
  if (!ctx) return c.json({ error: "project not found" }, 404);
  return c.json({ running: false, total: 0, done: 0, failed: 0, current: null });
});

/** GET /api/events — SSE stream of all project events. */
app.get("/api/events", (c) => {
  return streamSSE(c, async (s) => {
    let closed = false;
    let resolveDone: (() => void) | null = null;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const send = async (event: { type: string; [k: string]: unknown }) => {
      if (closed) return;
      try {
        await s.writeSSE({ event: event.type, data: JSON.stringify(event) });
      } catch {
        closed = true;
        resolveDone?.();
      }
    };

    const subscriber = (event: ProjectScopedEvent) => {
      void send(event);
    };
    sseSubscribers.add(subscriber);

    const heartbeat = setInterval(() => {
      void s.writeSSE({ event: "ping", data: "" }).catch(() => {
        closed = true;
        resolveDone?.();
      });
    }, 30_000);

    s.onAbort(() => {
      closed = true;
      clearInterval(heartbeat);
      sseSubscribers.delete(subscriber);
      resolveDone?.();
    });

    await send({ type: "ready" });

    await done;
    clearInterval(heartbeat);
    sseSubscribers.delete(subscriber);
  });
});

// ---------- Static assets ----------

const PUBLIC_DIR = join(import.meta.dir, "public");

app.get("/", async (c) => {
  const indexPath = join(PUBLIC_DIR, "index.html");
  if (!existsSync(indexPath)) {
    return c.html(
      `<!doctype html><html><body><h1>RIFF dashboard</h1><p>Frontend not built yet. Place files in <code>${PUBLIC_DIR}</code>.</p></body></html>`,
    );
  }
  const file = Bun.file(indexPath);
  return new Response(file, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
});

app.get("*", async (c) => {
  const url = new URL(c.req.url);
  const requested = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (requested.includes("..")) {
    return c.text("forbidden", 403);
  }
  const candidate = join(PUBLIC_DIR, requested);
  if (existsSync(candidate)) {
    try {
      const stat = statSync(candidate);
      if (stat.isFile()) {
        return new Response(Bun.file(candidate));
      }
    } catch {
      /* fall through */
    }
  }
  const indexPath = join(PUBLIC_DIR, "index.html");
  if (existsSync(indexPath)) {
    return new Response(Bun.file(indexPath), {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  return c.text("not found", 404);
});

// ---------- Boot ----------

const port = Number(process.env.PORT ?? 4000);

const server = Bun.serve({
  hostname: LOOPBACK_ADDRESS,
  port,
  fetch: app.fetch,
  idleTimeout: 0,
});

console.log(`[server] listening on http://${LOOPBACK_ADDRESS}:${server.port}`);

const shutdown = async () => {
  console.log("[server] shutting down");
  for (const ctx of contexts.values()) {
    await ctx.watcher.stop();
  }
  server.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
