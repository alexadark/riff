# RIFF operating contract

The canonical source for the rules every skill shares: commands, state, autonomy, delegation, recovery and reporting. [The pilot](pilot.md) says what `riff next` decides, [evidence](evidence.md) holds validation, review and artifact formats, [Git delivery](git-delivery.md) the branch and PR rules, [model routing](model-routing.md) the roles of delegated work.

## At a glance

Read this first; the sections below hold the detail.

- `riff` means `node .riff-cli/bin/riff.mjs`. References live under `.riff-cli/references/`.
- Precedence: owner instructions, then repository rules, then the brief, then the RIFF profile, then a skill.
- Without RIFF state: some skills run degraded, the others stop and name the next step. Never install RIFF as a side effect.
- Subagents never change RIFF state; they hand state commands back. Writing workers commit on their own branch in their own worktree; the main agent merges.
- A wave is driven by `riff next`: it names one action at a time, and the command it names decides.
- `loop` mode stops a phase only for a blocker kind; the run goes on with the other ready phases.
- Before stopping with an active phase, `wave checkpoint`; after compaction, `wave resume`.
- Merge and deployment follow `riff delivery` and the owner's limits.

## Commands and references

`riff` means `node .riff-cli/bin/riff.mjs`. Before installation it means `node <RIFF source>/riff/bin/riff.mjs`, from the RIFF source checkout, never a plugin cache copy. Every command a skill names is listed by `riff --help`; when the CLI refuses a step, its message names what is missing.

Skills name the reference files to read at each step; they live under `.riff-cli/references/`. Open one only when the step needs it.

## Precedence

When instructions conflict, follow this order: the owner's own instructions (their messages and the personal instruction files of their host), then the repository's rules (project instruction files, contributing rules, Git configuration such as `finish.push`), then the brief of the current task, then the RIFF agent profile, then a RIFF skill or reference. A lower level fills gaps; it never overrides a higher one. Explicit limits for one change (local only, no push, no deploy) always hold.

## Without RIFF state

A checkout runs in RIFF mode when `.riff-cli/bin/riff.mjs` resolves and `.riff-data/state.json` is readable. In a linked worktree without its own `.riff-cli`, the main checkout's CLI (`$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.riff-cli/bin/riff.mjs`) may be used for read-only commands; never write another checkout's state.

Without RIFF state:

- `debug`, `quick`, `learn-stack`, `issue` and a map-only `onboard` run in degraded mode. Start the reply with one line saying so: RIFF isn't set up in this checkout, so there is no RIFF state, receipt, observation triage or hook check, and the agent's own checks are the only guardrails. Then work normally, skip the `riff` commands, and keep evidence in the report or a folder the brief names.
- `wave`, `add-phase`, `evolve` and `status` stop with one sentence naming the missing state and the next step (`onboard` for existing code, `start` for a new product).
- Never install or repair RIFF as a side effect: no `riff init` or `riff resync`, and no change to Git hooks, `core.hooksPath`, `.git/info/exclude`, or the host settings and skill links that `riff init --check` lists.

## Installing RIFF

`start` installs RIFF in a new project. In a repository that already has code, `onboard` owns the repository plumbing: it runs `riff init --check` first and installs only when nothing else is working on the repository.

Install RIFF on the machine with `riff install`, which copies the running version into `<riff home>/versions/<version>/` (`~/.riff` unless `RIFF_HOME` is set) and changes nothing when it's already there. Then connect the project with `riff init --non-interactive --language <en|fr> --autonomy <loop|guided>`, with `--scope scratch` for a prototype; `.riff-cli` then links to that installed version, never to a working checkout. Without a terminal, `init` takes the defaults silently (language `en`, scope `production`, autonomy `loop`), so pass them explicitly. Switching a project to another installed version is `riff use VERSION`, and moving a project connected earlier is `riff relink`; both are refused while a phase is active.

## Subagents and workers

A subagent does the code, evidence and artifact drafts of its package and never changes RIFF state. It ends its report with the state commands its package needs (`riff wave sync`, `riff observations review`, `riff incident log`, `riff lesson record`, `riff lesson prove`, validation and review records), and the main agent runs them. A skill's "Done when" item that needs such a command is met when the subagent hands it back and the main agent runs it.

A writing worker commits its package on its own branch in its own worktree; the main agent merges that branch. A worker never commits to, merges into or pushes the integration or default branch, and returns a patch instead of commits only when its brief says so.

## When a RIFF hook blocks

RIFF's host hooks run in every session of an initialized checkout, inside a wave or not. Before a tool call they refuse a high-confidence destructive command and a likely production credential. After an edit they block when a touched file still holds a HIGH or CRITICAL finding (a likely secret, a destructive migration), even if it was already recorded. The Git pre-commit hook scans the staged files the same way; during an active phase it also lets a commit through only for a tree whose validation and reviews hold. The message names the file and the fix: remove the cause, don't work around the hook, and never call the hook command yourself. A destructive operation proceeds only with explicit approval and a narrowed target. What a hook finding does to the active phase is in [security](security.md).

## Product artifacts

- `PROJECT.md` is the product contract and dossier index: vocabulary, users, outcomes, constraints, decisions, assumptions, exclusions. It links detailed contracts instead of copying them. A production `start` follows [discovery](discovery.md); scratch work and the `quick` skill stay light.
- `ROADMAP.yaml` is the canonical phase list, shared with the original RIFF framework (which uses root `phase-*` entries; read both, never convert formats). Edit it with targeted changes that keep unknown fields, comments and key order.
- A phase is a vertical outcome a user can demonstrate. It has a priority (`P0` critical blocker, `P1` committed, `P2` normal, `P3` optional), `done_when` (observable conditions in the running product) and `verify` (the checks that prove them). `wave context` hands both over unchanged; `doctor` flags phases without them. Don't predict files or detailed implementation plans.
- A phase may list `owns`: the directories or files only it changes. Phases with `owns` that don't overlap can run in one batch (see below). Shared ground (database schema and migrations, design system, shared types, package manifests) belongs to no phase's `owns`; a phase that changes it either lists it, and then runs alone, or depends on the phase that does.
- `docs/specs/readiness.json` enrolls a project in the complete discovery contract: `discovery check` must pass before a phase activates, a revised dossier needs a new review, and removing the manifest doesn't remove the gate.
- `docs/specs/run-contract.json` is the [run contract](run-contract.md): accesses, permissions given in advance, the policy at the review limit, human gestures.
- `taste.md` and its topics hold project conventions under [the taste contract](taste.md).
- `.riff-data/state.json` is written only through the CLI; `.riff-data/events.ndjson` is the append-only event stream. The original framework's `.riff` and `.riff-state/` are foreign: never modify them. Only one runtime executes phases at a time.

## Autonomy and blockers

`loop` is the default and governs waves only: the `start` and `evolve` skills interview the user whatever the mode. In `loop`, resolve product and technical ambiguity yourself with the smallest reversible option that preserves the product contract, current behavior, user data, least privilege and external systems; record the assumption and continue. Never stop to ask for a decision or a test. Only a blocker kind stops the work:

- `credentials-or-access`: required credentials or external access are missing.
- `third-party-verification`: a required verification depends on a third party and can't be completed.
- `destructive-target`: a destructive operation is authorized in principle but its exact target can't be identified safely.
- `validation-failure`: a validation failed again after its targeted correction, or a review reached its round limit and the best attempt couldn't be kept.

A phase stopped with a blocker kind is set aside with the phases that depend on it, and the run goes on: see [phases set aside](evidence.md#phases-set-aside).

Completing a phase with accepted residual risks (`riff wave complete <phase> --commit HEAD --accept-risks --reason "<owner decision>"`, see [evidence](evidence.md#review-rounds-decisions-and-convergence)) belongs to the owner. The agent runs it only on the owner's explicit instruction, quoting the decision in `--reason`, never on its own initiative, in `loop` mode included.

`guided` keeps confirmation at product decisions, before freezing shared artifacts, and between phases. A missing promised design is an external dependency: plan everything else, never invent or substitute it unless authorized.

## States and selection

Phase states: `ready`, `active`, `completed`, `parked`, `blocked`, imported `skipped`, and the legacy `awaiting_human`. RIFF still reads `awaiting_human` in older state, but no step creates it any more: don't run `riff wave await`, stop with a blocker kind instead. `blocked` means an external blocker, not an unmet dependency. The dashboard maps the states to Todo, In progress, Done, Blocked and Skipped. Which phase runs next is decided by `riff next`, never by hand.

## Driving a wave

A wave is a loop on `riff next --json`: do the action it returns, then call it again. The [pilot reference](pilot.md) says what to do for each action. Selection, activation, the red run before the work, validation, which reviews run and when, the review round limit, the best attempt, setting a phase aside, commit and completion order, the improvement pass, the delivery review and the final report are all decided there. Never run a step it didn't name and never skip one.

What stays with the agent: read `wave context`, the `PROJECT.md` index, the phase, and only the linked contracts, taste topics and design references the outcome needs; search for existing components, services and behavior before creating any; build the complete vertical outcome; stage it when it is coherent (`git write-tree` is its identity). Receipts are valid only for their recorded tree: any later change needs fresh affected evidence. Re-running an unchanged candidate, reopening a review for a better opinion or switching model is not progress.

## Phase batches

Independent phases run together when `riff next` activates several: their `owns` don't overlap and none depends on another.

1. Settle anything shared first. Then launch one subagent per phase, in one message, each in its own worktree from the same committed baseline, with its phase brief. Each builds and tests its phase and commits on its branch; none touches RIFF state. Don't copy `.riff-data` into these worktrees: with a copied active phase, the pre-commit hook asks each worker for review receipts it can't produce. Without state, the hook still scans for secrets.
2. Integrate every branch into the integration checkout without committing, and stage everything: the batch shares one candidate.
3. Follow `riff next` for validation, reviews, commit and completion of each member. A corrected candidate is a new tree, so every phase of the batch needs fresh validation and review.

When integration shows two phases colliding after all, finish them one after another.

## Delegation and worktrees

Delegate where it pays, following [model routing](model-routing.md): exploration of separate modules runs in parallel on read-only subagents, and each independent, sizeable package with settled contracts goes to its own subagent. A chain of dependent steps, a small change or checking your own work stays with you. You keep product decisions, architecture, shared contracts, integration, RIFF state and final judgment.

- Settle shared schema, API and component contracts first, under one owner; parallelize what depends on them afterwards.
- Each concurrent writer gets its own Git worktree and branch from a committed baseline that contains the contracts it needs: the phase's integration branch, never `main` by default (a worktree from HEAD lacks uncommitted integration changes). Resolve symlinks first so nobody writes into another checkout.
- Database migrations stay with the integrator: workers don't add migration files or regenerate snapshots, so two of them can't collide in the migration journal.
- Worktrees don't isolate databases, ports, caches or credentials: give writers separate test resources or serialize that work.
- A phase worker gets the brief `riff brief make PHASE` writes, and its report goes through `riff brief check FILE` ([model routing](model-routing.md#briefs-and-worker-reports)). Another worker's brief names the outcome, worktree path, owned files, contracts, exclusions, acceptance criteria, commands and expected evidence; send the smallest sufficient context.
- Workers never activate phases, touch RIFF state, publish or claim the phase complete. Merge their branches one at a time, resolve semantic conflicts, then verify the assembled journey: passing worker checks never prove the phase.
- `riff wave complete` removes finished worktrees ([worktree sweep](worktrees.md)); keep any with unresolved work.

RIFF state stays per checkout: a worktree that runs a whole phase works on a copy of `.riff-data` (a symlinked state directory is refused). When that phase is done, merge its branch, then bring its record back from the main checkout with `riff state import --from <worktree path> --phase <id>` (try `--dry-run` first). It merges the phase record, findings, improvements, observation decisions, receipts, evidence and validation report; it refuses another repository, an active-phase clash and overwriting a phase already terminal here, and keeps this checkout's plan fields.

## Waiting on long jobs

Never write a wait loop around `pgrep -f`, `ps | grep` or a similar process search: the pattern also matches the waiting shell's own command line, so the loop waits on itself. Agents have sat idle for 40 to 60 minutes this way.

- Validation and reviews: `riff wave validate --run` and `riff review run` do their work in a detached job, bounded by their own time limits, and wait for it. A cut caller leaves the job running; `riff next` then answers `wait` or `record` ([pilot](pilot.md)). Background reviews are in [background reviews](background-reviews.md).
- Any other long job: bound it with its own time limit option when it has one, start it in the background, keep its PID and `wait "$PID"`, or wait for a file the job writes when it ends. Example: `npm run e2e > .riff-data/e2e.log 2>&1 & pid=$!; wait "$pid"; echo "exit $?"`. Don't rely on a `timeout` command: not every system has one.
- Another session's validation: don't wait. RIFF refuses concurrent state writes with "RIFF is busy"; retry after it finishes.

## Context and recovery

Use the host's native compaction. Never claim to clear context, relaunch your own host to do the work, or create a scheduler. The one exception is `riff review run`, which calls a reviewer CLI read-only for the reviewer role.

Before an interruption (you stop with the phase still active), run `wave checkpoint <phase> --summary ... --next ...` with the verified outcome, decisions, remaining risk and next action. After compaction or in a new session, run `wave resume` and check the checkpoint against current files and evidence before trusting it; preserve the worktree and index. A new session must be able to continue from artifacts, state and evidence alone.

## Behavior to preserve

Reuse existing components and services; extend an abstraction only when its contract fits. Never drop features, weaken criteria, delete a failing regression test or loosen authorization to make a phase pass.

## Whole-version verification

After the last phase, verify the full-version criteria and connected journeys (authorization, data lifecycle, integration failure and recovery, design consistency, regressions), reusing phase evidence that covers the same final candidate. Never infer production behavior from a local or sandbox result. The delivery review and `finish --check` follow ([final delivery evidence](evidence.md#final-delivery-evidence)). A defect found here goes through an in-scope correction phase (`add-phase`), preserving completed history; new product scope still needs the user.

## Observations at completion

Observations fall in two categories:

- A pending HIGH or CRITICAL observation blocks every phase completion and the final check. Fix it before completion; it can't be deferred to a later phase.
- An `expert_review` finding is a security finding deferred to a human security expert with a conservative interim decision ([security](security.md)). It never blocks a phase or delivery; `finish --check` lists it for the final report.

Lower observations stay listed in the dashboard and need no triage note to complete a phase; fix them when cheap and in scope, following [observation triage](dashboard.md#end-of-work-observation-triage). The user doesn't judge technical validity.

## Reporting

Report the outcome, commit, checks, PR URL or local-only status, blocker and next step; keep receipts internal. At the end of a run, `riff finish --check` writes the final report; give it to the owner.

End every wave, checkpoint and final report with a TL;DR, without being asked:

- What was done, in two or three plain sentences a non-developer understands. No phase IDs, observation IDs, receipts, candidate hashes or RIFF terms.
- One recommendation: the next thing worth doing and why.
- What the owner must do personally, as concrete actions (who to contact, what to click or test, what to decide, by when if it matters), or "Nothing for you right now." Leave out anything the agent can do itself.

Never claim a merge, a push or a deployment that didn't happen. GitHub issues exist only through the `issue` skill. Use direct work for a tiny fix and the `quick` skill for a bounded change; RIFF phases are for dependent work that needs persistent progress.
