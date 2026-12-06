import { existsSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { stateDirFor } from "../../lib/core/paths.mjs";

export type WatcherEvent =
  | { type: "roadmap_changed" }
  | { type: "state_changed" }
  | { type: "phase_changed"; id: string; files: string[] }
  | { type: "uxtest_runs_changed"; files: string[] };

export type WatcherListener = (event: WatcherEvent) => void;

interface PendingPhaseChange {
  id: string;
  files: Set<string>;
}

/**
 * Watch RIFF artefacts in a project root and broadcast normalised events to
 * subscribed listeners. Events are debounced 500ms per phase / per top-level
 * file so a burst of writes only emits once.
 */
export class ProjectWatcher {
  private listeners = new Set<WatcherListener>();
  private watcher: FSWatcher | null = null;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingPhase = new Map<string, PendingPhaseChange>();
  private pendingTopLevel = new Set<string>();
  private pendingUxRuns = new Set<string>();

  constructor(private readonly projectRoot: string) {}

  start(): void {
    if (this.watcher) return;

    const targets = [
      join(this.projectRoot, "ROADMAP.yaml"),
      join(this.projectRoot, "STATE.md"),
      join(this.projectRoot, ".planning", "phases"),
      join(this.projectRoot, stateDirFor(this.projectRoot), "state.json"),
      join(this.projectRoot, stateDirFor(this.projectRoot), "events.ndjson"),
      join(this.projectRoot, stateDirFor(this.projectRoot), "dashboard"),
      join(this.projectRoot, ".uxtest"),
    ].filter((p) => existsSync(p));

    if (targets.length === 0) {
      console.warn(`[watcher] no targets to watch under ${this.projectRoot}`);
      return;
    }

    this.watcher = chokidar.watch(targets, {
      ignoreInitial: true,
      persistent: true,
      ignored: (path: string) => path.includes(`${sep}node_modules${sep}`),
      awaitWriteFinish: {
        stabilityThreshold: 200,
        pollInterval: 100,
      },
    });

    const handle = (path: string) => this.classify(path);
    this.watcher.on("add", handle);
    this.watcher.on("change", handle);
    this.watcher.on("unlink", handle);
    this.watcher.on("error", (err: unknown) => {
      console.warn(`[watcher] error:`, err);
    });
  }

  async stop(): Promise<void> {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.pendingPhase.clear();
    this.pendingTopLevel.clear();
    this.pendingUxRuns.clear();
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  subscribe(listener: WatcherListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private classify(absPath: string): void {
    const rel = relative(this.projectRoot, absPath);
    if (!rel || rel.startsWith("..")) return;

    if (rel === "ROADMAP.yaml") {
      this.pendingTopLevel.add("roadmap");
      this.scheduleFlush("__top__");
      return;
    }
    if (rel === "STATE.md") {
      this.pendingTopLevel.add("state");
      this.scheduleFlush("__top__");
      return;
    }
    if (rel === join(stateDirFor(this.projectRoot), "state.json") || rel === join(stateDirFor(this.projectRoot), "events.ndjson")) {
      this.pendingTopLevel.add("state");
      this.scheduleFlush("__top__");
      return;
    }

    const segments = rel.split(sep);
    if (segments[0] === ".planning" && segments[1] === "phases" && segments[2]) {
      const folder = segments[2];
      const filename = segments.slice(3).join("/") || folder;
      const id = this.parsePhaseId(folder);
      if (id === null) return;
      const entry = this.pendingPhase.get(id) ?? { id, files: new Set<string>() };
      if (filename) entry.files.add(filename);
      this.pendingPhase.set(id, entry);
      this.scheduleFlush(`phase:${id}`);
      return;
    }
    if (segments[0] === stateDirFor(this.projectRoot) && segments[1] === "dashboard" && segments[2] === "phases" && segments[3]) {
      const folder = segments[3];
      const filename = segments.slice(4).join("/") || folder;
      const id = this.parsePhaseId(folder);
      if (id === null) return;
      const entry = this.pendingPhase.get(id) ?? { id, files: new Set<string>() };
      if (filename) entry.files.add(filename);
      this.pendingPhase.set(id, entry);
      this.scheduleFlush(`phase:${id}`);
      return;
    }

    if (segments[0] === ".uxtest" && segments[1] === "runs") {
      this.pendingUxRuns.add(segments.slice(2).join("/") || ".uxtest/runs");
      this.scheduleFlush("uxtest:runs");
    }
  }

  private parsePhaseId(folderName: string): string | null {
    const statePath = join(this.projectRoot, stateDirFor(this.projectRoot), "state.json");
    if (existsSync(statePath)) {
      try {
        const state = JSON.parse(readFileSync(statePath, "utf8"));
        const ids = Array.isArray(state.phases)
          ? state.phases.map((phase: { id?: unknown }) => String(phase.id ?? "")).filter(Boolean)
          : [];
        ids.sort((left: string, right: string) => right.length - left.length);
        const id = ids.find((candidate: string) => folderName === candidate || folderName.startsWith(`${candidate}-`));
        if (id) return id;
      } catch { /* fall through to legacy numeric folders */ }
    }
    return /^(\d+(?:\.\d+)?)-/.exec(folderName)?.[1] ?? null;
  }

  private scheduleFlush(key: string): void {
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      this.flush(key);
    }, 500);
    this.timers.set(key, timer);
  }

  private flush(key: string): void {
    if (key === "__top__") {
      const top = this.pendingTopLevel;
      this.pendingTopLevel = new Set<string>();
      if (top.has("roadmap")) this.broadcast({ type: "roadmap_changed" });
      if (top.has("state")) this.broadcast({ type: "state_changed" });
      return;
    }
    if (key.startsWith("phase:")) {
      const id = key.slice("phase:".length);
      const entry = this.pendingPhase.get(id);
      this.pendingPhase.delete(id);
      if (!entry) return;
      this.broadcast({ type: "phase_changed", id, files: [...entry.files] });
      return;
    }
    if (key === "uxtest:runs") {
      const files = [...this.pendingUxRuns];
      this.pendingUxRuns = new Set<string>();
      this.broadcast({ type: "uxtest_runs_changed", files });
    }
  }

  private broadcast(event: WatcherEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.warn(`[watcher] listener error:`, err);
      }
    }
  }
}
