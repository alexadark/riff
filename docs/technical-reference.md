# Technical reference

[Back to the README](../README.md) · [Plain-language workflow](how-it-works.md)

This page keeps installation internals and contributor references out of the getting-started path. The linked framework rules remain authoritative for execution.

## Files and responsibilities

| Path in an application | Purpose |
| --- | --- |
| `PROJECT.md` | Shared product brief, vocabulary, constraints, and scope. |
| `docs/specs/readiness.json` | Explicit complete-discovery enrollment, artifact coverage and content digest inputs. |
| Dossier paths indexed by `PROJECT.md` | Stories, ASCII wireframes, design/tokens, data/architecture, Mermaid sources, risks and verification contracts. |
| `ROADMAP.yaml` | Shared phases, explicit priorities, prerequisites, and exclusions. Deferred checks are declared per phase under `verify_later`. |
| `docs/specs/run-contract.json` | Run contract: accesses, permissions given in advance, review policies and human gestures. Written by the planning skills, read by the CLI. |
| `taste.md`, `taste/` | Shared project conventions, selective topic loading and frontend direction. |
| `references/taste/stacks/` | Project-owned, source-backed stack research from `learn-stack`. |
| `.riff-cli` | Symlink to an installed version, `<riff home>/versions/<version>/`. The RIFF home is `~/.riff`, or the folder named by `RIFF_HOME`. `riff init` and `riff resync` never point it at a working checkout. |
| `.claude/settings.local.json` | Claude Code: RIFF hooks merged with existing ones, `autoCompactWindow: 400000`, the `riff` plugin enabled and its marketplace pointed at the installed version (resync removes the retired `riff-cockpit`). Machine-local, excluded from Git. |
| `.agents/skills/riff-*` | Codex: project-local links to the RIFF skills, through `.riff-cli`. |
| `.codex/agents/riff` | Codex: one folder link to the generated agent files of the model profiles, through `.riff-cli`. Each agent file behind it is a regular file, which the host requires. |
| `.codex/hooks.json` | Codex: RIFF hooks merged with existing Codex hooks. |
| `.riff-data/config.json` | Project preferences, recorded Codex hook approval, and the optional `reviewers` setting. |
| `.riff-data/state.json` | Current phase state, written only through the RIFF CLI. |
| `.riff-data/events.ndjson` | Short append-only event stream. |
| `.riff-data/receipts/` | Validation and review evidence tied to the reviewed Git tree. |
| `.riff-data/reviews/` | Review artifacts written by `riff review run`, before the agent records them. |
| `.riff-data/final-reports/` | One final report per run, written by `riff finish --check`. |
| `.riff-data/briefs/` | Worker briefs written by `riff brief make PHASE`. |
| `.riff-data/MAP.md` | Reusable current-system map from `onboard`, when it was saved. |
| `.riff-data/dashboard/phases/` | Derived explanations displayed by the dashboard. |
| `.riff-data/backups/` | Backups made when `resync` moved the state folder of an older installation. |

Initialization excludes `.riff-data/`, `.riff-cli`, `.claude/settings.local.json`, `.codex/hooks.json`, the skill and agent links and generated `.uxtest/runs/` through Git's local `info/exclude`. It also installs Git `pre-commit` and `commit-msg` wrappers that chain existing hooks. The shared dashboard registry is at `~/.config/riff-dashboard/registry.json`.

## Hosts

`riff init` and `riff resync` install both hosts in every project. Their files are machine-local and excluded from Git, so switching hosts needs no reinstall.

| | Claude Code | Codex |
| --- | --- | --- |
| Skills | Plugin `riff` from the marketplace in [`riff/.claude-plugin/marketplace.json`](../riff/.claude-plugin/marketplace.json), called as `/riff:wave`. Registered once per machine with `claude plugin marketplace add <checkout>/riff`. | Project links under `.agents/skills/`, or the native plugin [`riff/.codex-plugin/plugin.json`](../riff/.codex-plugin/plugin.json), called as `$riff:wave`. |
| Model profiles | Each Anthropic profile is a subagent in [`riff/agents/`](../riff/agents/), such as `riff:opus-5-5-medium`, with model and effort fixed. | Applied through native launch tools. |
| Hooks | `.claude/settings.local.json` | `.codex/hooks.json`, approved through `/hooks`, unless system-managed. |
| Context injection | `SessionStart` on startup, resume, `clear` and `compact`. RIFF never edits the project's `CLAUDE.md`. | `SessionStart` hook. |
| Compaction | `autoCompactWindow` set to 400,000 tokens; `doctor` warns when it's missing or higher. | Native Codex compaction. |
| Not available | `deep-audit`, which routes to Codex Security. | None. |

The plugin definitions expose skills; they aren't separate execution engines. Newly registered skills are exposed through the normal `riff init` and `riff resync` paths. Existing sessions keep the instructions loaded when they opened, so a newly exposed skill requires a fresh session. There is no separate consumer migration step.

## Hook safeguards

RIFF keeps six event handlers in each host (`SessionStart`, `PreCompact`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd`) and two chained Git hooks. Post-tool hooks collect focused warnings and validation needs; they don't run tests or typechecks after every edit. In Claude Code they skip `Bash`, which names no edited file; the pre-commit hook scans what it stages. Validation and candidate-bound review remain workflow checkpoints.

Installation rejects hook directories outside the project or its Git common directory, and a `core.hooksPath` folder tracked by Git (husky, `.githooks`): the wrappers hold machine-local paths that would break commits in other clones. Call the RIFF CLI from those tracked hooks instead. Existing hook sources are preserved through local backups and atomic wrapper replacement; an external symlink target is never overwritten. State mutations use a process lock.

Git keeps one hooks folder for every linked worktree of a repository, and the `.riff-cli` link exists only in the checkout where RIFF was initialized. The wrappers therefore look for the CLI in the current checkout, then in the main checkout, then at the absolute RIFF folder recorded at installation. When none is reachable, or Node is missing, they skip RIFF's checks in a checkout without RIFF state and block, with a message, a checkout that has it. Claude Code applies a session's project hooks in linked worktrees too (a subagent with worktree isolation, for example), so the Claude Code hook commands resolve the CLI the same way; in a checkout without RIFF state they still run the safety guards but record no events and create no state folder. Codex reads hooks only from the checkout's own `.codex/hooks.json`, which a new worktree doesn't have. Run `riff resync` in each project after updating RIFF to rewrite older wrappers and hook commands; `riff doctor` warns about a Git wrapper that predates worktree support, and about a linked worktree that holds a copy of RIFF state with an active phase (its commits would need review receipts).

The pre-commit scan reads filenames and content from the Git index. Unstaged edits or local deletions cannot hide content that would be committed. An index read failure blocks the commit. Private `.env` and `.env.*` files are rejected in any directory; `.example` templates are allowed but still scanned for secrets. Live Stripe secret and restricted keys are checked before tools, after edits, and before commits.

The pre-tool guard recognizes ordinary force-push flags and table-drop commands, alongside its existing destructive patterns. Normal pushes and `--force-with-lease` retain their existing behavior. Path warnings compare complete directory boundaries, so a sibling named `riff-original` isn't mistaken for `riff`. These are focused heuristic safeguards, not a shell sandbox or a complete secret scanner.

## Terminal commands

Run these from an initialized application, unless noted otherwise.

| Command | Purpose |
| --- | --- |
| `riff init` | Connect the project for both hosts and choose initial preferences. |
| `riff init --configure` | Revisit preferences. |
| `riff init --check [--json]` | Check installation prerequisites without changing anything: linked worktrees and their uncommitted work, `core.hooksPath`, hooks to chain, a RIFF copy inside a plugin cache, and the files `init` will touch. Exits 1 on a blocking problem. Works before installation. |
| `riff delivery [--merge standing\|ask\|none] [--deploy standing\|ask\|none]` | Print or set the project's merge and deployment policy (defaults: `merge=standing`, `deploy=ask`). Push follows `git config finish.push` and `finish.pushTo`, like `worktree-finish`. See the [Git delivery contract](../riff/references/git-delivery.md#merge-and-deployment-policy). |
| `riff install` | Copy this RIFF into `<riff home>/versions/<version>/`. Idempotent; refuses to overwrite an installed version whose content differs. Works from any folder. |
| `riff use VERSION` | Switch the project to an installed version, record it as `riff.version` in `.riff-data/config.json` and resync. Refused while a phase is active. |
| `riff relink [PROJECT...] --dry-run\|--apply` | Move projects connected earlier to an installed version and the name riff: framework and state links, the state folder name, skill links, hook identifiers, the Claude marketplace path and the Git hook wrappers. `--apply` keeps a backup under `<riff home>/backups/relink/`, never edits state content, is idempotent and is refused while a phase is active. Projects of the original framework are left untouched. |
| `riff relink --machine --dry-run` | Print the renames left on this machine as commands: the original framework's folder, this checkout, the hosted repository and its remotes. Runs none of them. |
| `riff resync` | Refresh managed links, hooks and Claude Code settings without changing the project's version; move an older state folder to `.riff-data/` when no phase is active. |
| `riff doctor` | Check installation, configuration, hooks for both hosts, reviewer CLIs, dependencies, and state. Prints the RIFF version in use and the newer versions installed, and warns when `.riff-cli` points at a working checkout. |
| `riff doctor --record-hooks-approved` | Record actual prior approval of the current Codex hooks, then check setup. |
| `riff status` | Print saved project progress. |
| `riff discovery snapshot` | Inspect dossier coverage and its content digest. |
| `riff discovery review --evidence FILE` | Record an independent discovery review for that digest. |
| `riff discovery check` | Verify current dossier and review integrity. |
| `riff next [--json]` | Print the one next action of the run, with the `riff` command to run, a reason, and for a build or fix the role, profile and brief path. Writes nothing. See [the pilot](../riff/references/pilot.md). |
| `riff preflight` | Test every access of the run contract for unfinished phases, one line each, and list the human gestures due before launch. Exits non-zero when an access is missing. See [run contract](../riff/references/run-contract.md). |
| `riff review run --type discovery\|functional\|security\|delivery\|functional,security [--phase ID[,ID...]\|--quick] [--since REF] [--timeout-minutes 25]` | Run the configured reviewers read-only on the current candidate, write the artifact to `.riff-data/reviews/`, and print the command that records it. The work runs in a detached job; `--detach` returns once each review has resolved its candidate (background reviews). |
| `riff review status [--phase ID] [--wait]` | Report the last detached review, or print its result once it ended. |
| `riff wave validate PHASE --status [--wait]` | Report the last detached validation of the phase, or print its result once it ended. |
| `riff wave validate PHASE --expect-red` | Run the verify commands of the frozen contract before the work and record which fail. See [verify lines](../riff/references/verify.md). |
| `riff wave complete PHASE --best-attempt` | At the review round limit with a run contract: restore the candidate with the fewest blocking findings and record its open findings as residual risks. |
| `riff wave complete PHASE --review FILE` | Record the verdict of a background review of a completed phase. |
| `riff finish --wait-reviews` | Wait, without holding the lock, for the background reviews of the open run. |
| `riff run status [--json]` | Show the open run, its review counts and its skipped reviewer profiles; `--json` prints the whole run record. |
| `riff run close` | Close the open run. |
| `riff deferred list` | List the deferred queue. |
| `riff deferred resolve V-0001 --evidence FILE --status pass\|fail` | Resolve a deferred entry with an evidence file; RIFF stores its path and SHA-256. |
| `riff metrics [--project-root PATH]... [--since DATE] [--until DATE] [--json]` | Print run figures from the event log and review artifacts. Calls no model, writes nothing. See [run metrics](metrics.md). |
| `riff worktree sweep [--dry-run]` | Remove finished linked worktrees and their merged branches; list what stays and why. |
| `riff brief make PHASE` | Write the worker brief of a phase to `.riff-data/briefs/PHASE.md`. |
| `riff brief check FILE` | Validate a worker report and record its missing facts for the final report. |
| `riff observations list` | List technical and security observations with their status. |
| `riff guardrails detect [--json]` | Show the lint, type and test commands the project already has (package scripts, Makefile, CI), without writing anything. |
| `riff guardrails record [--file FILE] [--timeout-seconds N]` | Write `guardrails.json` from detection or from the user's list, which wins. Runs each once: one already red keeps its findings as a baseline. See [evidence](../riff/references/evidence.md#project-guardrails). |
| `riff guardrails run` | Run every recorded guardrail as `wave validate --run` does; exits 1 on a new finding. Used by CI. |
| `riff lesson list` | List the lessons of `taste.md` and `taste/`, how often each was seen and what enforces it. |
| `riff lesson record --file FILE` | Record an occurrence of an error. The second one needs a check proved to catch it, or the reason none can. See [learning](../riff/references/learning.md#an-error-seen-twice-gets-a-check). |
| `riff lesson check [--since REF]` | Judge the lessons the staged candidate adds or changes and run their checks. |
| `riff lesson prove --file FILE --check ARGV --shows TEXT [--before REF]` | Show that a regression check fails before the fix and passes after it, or record why not with `--cannot REASON`. |
| `riff wave context [phase-id]` | Read phase references, checkpoint and candidate freshness. |
| `riff wave checkpoint phase-id --summary TEXT --next TEXT` | Persist a phase recovery checkpoint through the CLI. |
| `riff finish --review FILE` | Record the independent review of whole-version verification. |
| `riff finish --check` | Verify local completion and, for enrolled projects, final delivery evidence. Lists `expert_review` security points with their interim decisions. When it passes, writes the final report and closes the run. |
| `riff dashboard` | Start or attach to the shared local dashboard. |
| `riff dashboard --snapshot` | Print a dashboard data snapshot. |
| `riff --help` | List mechanical commands, including internal wave operations. |

A `riff` command run in a project delegates to the copy `.riff-cli` links to, so the version the project records is the one that runs; `install`, `use` and `relink` always run the copy you call. The conversation skill `wave` builds; `riff next` decides the order of the steps. Terminal subcommands such as `riff wave sync` manage the state; they aren't a replacement for the conversation skill.

## Roadmaps, reviews, and autonomy

New roadmaps use `version`, `project`, `phases`, and `out_of_scope`. The parser also accepts existing Claude roadmaps with top-level `phase-*` entries. Preserve the current layout, comments, and unknown fields rather than converting the file unnecessarily.

Ready work is selected by priority after its prerequisites are complete. Review receipts apply only to the exact recorded Git tree. A changed candidate needs fresh evidence. See the [operating contract](../riff/references/operating-contract.md) for the state definitions, retry budget, and completion rules.

`loop` is the default. `guided` retains planning confirmations and pauses between phases. Loop mode records conservative assumptions and continues rather than stopping for ordinary product decisions. Its blocker kinds are `credentials-or-access`, `third-party-verification`, `destructive-target`, and `validation-failure`. External publication still follows the user's explicit authorization.

`evolve` is the conversation skill for product changes that need a current-system impact analysis or several interacting roadmap changes. It checks the installed and onboarded prerequisites, reuses onboarding map findings while checking affected areas for drift, challenges the need, and updates only affected specifications and future phases. It preserves completed and active phase contracts, repoints dependencies before synchronization, and ends at planning readiness. It never activates a wave. A legacy bounded evolution does not silently enroll an existing project; a complete-version request follows the full discovery contract, and an enrolled changed dossier needs a fresh discovery review and check. Use only supported lifecycle states when replacing or deferring pending work.

## Reviews

`riff review run` is implemented under [`riff/lib/review/`](../riff/lib/review/), with prompt templates and the output schema in [`riff/references/review-prompts/`](../riff/references/review-prompts/). The reviewer rules are in [reviewers](../riff/references/reviewers.md) and the artifact rules in [evidence](../riff/references/evidence.md#fresh-review-artifact).

- **Candidate.** `functional` and `security` review the staged tree of the active phase, or the phases named by `--phase`. `--quick` reviews a staged change outside any phase; the result is advisory and prints no record command. `discovery` reviews the dossier digest from `discovery snapshot`. `delivery` reviews the committed `HEAD` tree with a clean worktree.
- **Reviewers.** The profiles of a review type come from `reviewers.roles[type]` in `.riff-data/config.json`, else `reviewers.chain`, else the catalog default in [`model-profiles.json`](../riff/references/model-profiles.json). A profile names a reviewer CLI RIFF knows (`via`) and a model, or `"via": "command"` for a program the project declares.
- **Fallback.** The next profile runs only when one can't: CLI missing, not logged in, quota, model unknown, timeout, output malformed twice, an earlier timeout in the open run, or a used budget. A negative review never triggers the next profile. When every profile is skipped, the command fails and lists each one with its reason. A review artifact written by a native subagent is refused; declare a reviewer route instead.
- **Verdict.** A HIGH or CRITICAL finding forces `fail`. A failed review can't be repeated on an unchanged candidate. Each review type gets two failed rounds by default (`reviewers.maxFailedRounds`).
- **Artifact.** `.riff-data/reviews/`, with the reviewer that ran, the requested model, the CLI version, the route, the prompt fingerprint and the profiles skipped with their reasons. The agent runs the printed record command (`riff wave review ...`, `riff discovery review --evidence FILE` or `riff finish --review FILE`); a record command accepts only an artifact whose hash `riff review run` recorded.
- **Same family.** The builder's family comes from the host running the command, or from `reviewers.builderFamily`. The dashboard labels a same-family review.
- **Security deferral.** Phase-scoped findings already marked `expert_review` are passed to the reviewer so they aren't reported again unless the candidate makes them worse.

Optional settings go under `reviewers` in `.riff-data/config.json`; without the key the catalog defaults apply, and `init` and `resync` don't write one. The shape, with per-type profiles, budgets and effort, is in [reviewers](../riff/references/reviewers.md#choosing-the-profiles-of-a-review-type). `riff doctor` checks that each reviewer CLI answers `--version`, without calling a model, and prints one line per budget.

To see how a reviewer judges before trusting it, [calibrate it](calibration.md): `node test/calibration/run.mjs` plays seven planted defects against the first functional reviewer of the project and reports which it found and at which level. `--dry` plays them with a stand-in, without a model call.

## Runs

A run groups the work of one build. The first `riff wave activate` opens it and a passing `riff finish --check` or `riff run close` closes it.

- **Run contract.** `docs/specs/run-contract.json` lists the accesses each phase needs, the permissions granted in advance (`preview_deploy`, `additive_database_change`, `production_deploy`, all `true` by default), `on_review_limit` (`best-attempt` by default, or `park`), `review_mode` (`blocking` by default, or `background`), `sensitive_paths` and the human gestures. A project without it behaves as before. When it exists it is the only source of deployment permissions for `riff delivery`. See [run contract](../riff/references/run-contract.md).
- **Preflight.** `riff preflight` tests each access. The activation that opens a run is refused while any access of an unfinished phase is missing; an activation inside an open run tests its own phase's accesses.
- **Pilot.** `riff next --json` returns one action (`sync`, `preflight`, `activate`, `expect-red`, `build`, `validate`, `review`, `commit`, `complete`, `final-report`, `stop` and the others in [the pilot](../riff/references/pilot.md)) with the command to run and a reason. The same state and files always give the same action. A `build` or `fix` action also carries a role (`whole-phase` or `bounded-change`), the worker profile of the current host for that role, and the brief path; roles map to profiles in the catalog ([model routing](../riff/references/model-routing.md)).
- **Round limit.** With `on_review_limit: best-attempt`, `riff wave complete PHASE --best-attempt` restores the candidate with the fewest blocking findings, records each remaining one as a residual risk and one question for the final report, and the phase completes. A remaining CRITICAL finding, or a HIGH finding of a security review, is never accepted this way. Then, with `park`, or without a run contract, `riff next` returns `set-aside`: the phase and its dependents are parked for the run, and the run goes on. The owner-only `--accept-risks` completion stays available. See [evidence](../riff/references/evidence.md#best-attempt).
- **Deferred queue.** A phase's `verify_later` items open entries when it completes. A phase named in `blocks` of an open or failed entry isn't selectable. `riff finish --check` refuses while an entry is open or failed. See [deferred checks](../riff/references/deferred.md).
- **Background reviews.** With `review_mode: background`, the functional review of an ordinary phase runs detached while the phase is committed and completed. A failing verdict appends a correction phase with `generated: true` and `corrects: ID`. See [background reviews](../riff/references/background-reviews.md).
- **Resume after a cut.** `riff wave validate --run` and `riff review run` work in a detached job and wait for it; a cut caller leaves the job running. The run records its driver session and a heartbeat; `riff next` stops in another session while the driver is alive and was active in the last 15 minutes. A command that can't tell its session is never refused.
- **Final report.** A passing `riff finish --check` writes `.riff-data/final-reports/<run>.md`: one line per phase, the deferred queue, the end-of-run gestures and the figures of `riff metrics` for the run. See [evidence](../riff/references/evidence.md#final-delivery-evidence).
- **Metrics.** `riff metrics` reads the event log and the review artifacts and prints, per run, the stops that needed a human with their waiting time, reviews by reviewer and type, repeated reviews, dossier reviews and phases completed the first time. A figure the log can't give is `unknown`, never 0. See [run metrics](metrics.md).
- **Worktree sweep.** `riff wave complete` runs the sweep after saving a completion; `riff worktree sweep` runs it by hand. It removes a linked worktree with nothing uncommitted whose branch is merged into the main checkout's branch, then deletes that branch; nothing is forced. See [worktree sweep](../riff/references/worktrees.md).
- **Worker briefs.** `riff brief make PHASE` writes the brief of a phase from the template and the state. The worker hands back one JSON object; `riff brief check FILE` validates it and records its missing facts, which the final report lists.

## Coexisting with the original RIFF framework

Both frameworks may share `PROJECT.md` and `ROADMAP.yaml` in an application. The original framework owns `.riff` and `.riff-state/`; this one owns `.riff-cli` and `.riff-data/`, plus the links and state folder of its earlier name in projects not yet relinked. Its hook identifiers start with `riff-managed-hook:` and its Git hook wrappers carry `# RIFF managed Git hook`, so neither is confused with the original framework's. Only one should execute a given phase at a time.

Initialization never creates or replaces the original framework's paths. Old paths of this framework are migrated only when the framework link and configuration prove ownership by this checkout. Existing hooks are chained. Don't manually rename or overwrite them.

## Dashboard

The dashboard is a separate Bun application. It reads registered projects and their display files; it doesn't invoke Codex, Claude, an AI API, or wave commands. It writes project state only through two RIFF commands: observation triage (`riff observations review`) and improvement decisions (`riff improve decide`). The deferred queue is resolved from Terminal. Its status view shows who reviewed the functional and security work, labels a same-family reviewer, and notes any fallback. Its default address is `http://127.0.0.1:4000`.

Read the [dashboard README](../riff/dashboard/README.md) and [projection contract](../riff/references/dashboard.md) for configuration and display-file rules.

## Framework rules and skills

- [Operating contract](../riff/references/operating-contract.md): product sources, selection, reviews, retries, and completion.
- [Project framing](../riff/references/project-framing.md): when a larger project needs deeper discovery.
- [Discovery](../riff/references/discovery.md): complete application dossier, external design handoff and independent readiness review.
- [Taste](../riff/references/taste.md): selective conventions, learning and Claude coexistence.
- [Frontend taste](../riff/references/taste/frontend.md): required design skills and rendered acceptance.
- [NowStack](../riff/references/taste/stacks/nowstack.md): starter conventions and version-aware evidence.
- [Security](../riff/references/security.md): sensitive boundaries, required review, and `expert_review` deferral.
- [Evidence](../riff/references/evidence.md): validation, review artifacts, best attempt, phases set aside and the final report.
- [Reviewers](../riff/references/reviewers.md): reviewer profiles per review type, runs, budgets and declared reviewer commands.
- [Model routing](../riff/references/model-routing.md): roles, when to delegate, worker briefs.
- [Pilot](../riff/references/pilot.md): the actions of `riff next`.
- [Run contract](../riff/references/run-contract.md), [deferred checks](../riff/references/deferred.md), [background reviews](../riff/references/background-reviews.md) and [worktree sweep](../riff/references/worktrees.md).
- [Start](../riff/skills/start/SKILL.md), [onboard](../riff/skills/onboard/SKILL.md), [evolve](../riff/skills/evolve/SKILL.md) and [wave](../riff/skills/wave/SKILL.md): core workflows.
- [Quick](../riff/skills/quick/SKILL.md), [debug](../riff/skills/debug/SKILL.md), and [add phase](../riff/skills/add-phase/SKILL.md): everyday changes.
- [Status](../riff/skills/status/SKILL.md) (summary or dashboard), [learn stack](../riff/skills/learn-stack/SKILL.md), [issue](../riff/skills/issue/SKILL.md) and [deep audit](../riff/skills/deep-audit/SKILL.md) (Codex only): less frequent workflows.

For framework code changes, the existing test command is `npm test` from the RIFF checkout. Claude Code runs skills from its plugin cache, which it refreshes only when the version changes, while `.riff-cli/references/` follows the RIFF folder directly: release every change to `riff/` with a new version in `bin/riff.mjs`, `.claude-plugin/marketplace.json` and `.codex-plugin/plugin.json`, or skill text and references drift apart. `npm test` checks that the three versions agree. To compare what an agent does with two revisions of RIFF, see [Compare two versions of RIFF](evals.md). Documentation changes need link, content, and rendering checks rather than a full application test run.

## Executed evidence and production lifecycle

See [candidate evidence](../riff/references/evidence.md) for the executable validation, review artifact, screenshot report, promotion, incident ledger and finalization contracts. Reports are generated under `.uxtest/runs/` and exposed by the existing dashboard. A status declaration alone no longer permits phase completion.

### Historical verification compatibility

If `wave sync` rejects `verificationRequired` on a completed or imported skipped
phase, inspect `wave context <id>`. A `null` verification requirement means the
stored record predates that field, not that verification passed or was waived.
After confirming this legacy boundary, use:

```sh
riff wave sync --preserve-legacy-verification
```

This explicit compatibility mode preserves the entire terminal record and its
receipts without backfilling the unknown field. It ignores only that field's
comparison when absent from a terminal record. All other historical drift,
explicit true/false contracts and active-phase drift still fail. New and pending
phases retain current verification requirements. Because history is unchanged,
use this flag on subsequent syncs of the same legacy project as well. This is
not a way to mark any phase verified or completed.
