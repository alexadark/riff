# Architecture and module layout

RIFF is a Node command-line program with no server of its own, apart from the local dashboard. Persistence is files: the project's Git repository, `ROADMAP.yaml`, the dossier, and the state folder `.riff-data/` (state, events, receipts, review artifacts), written only by the CLI under a file lock. Diagram: [architecture.mmd](../diagrams/architecture.mmd).

## Boundaries

| Part | Responsibility | Doesn't do |
| --- | --- | --- |
| Core (`riff/lib/core`) | State, events, lock, Git facts, configuration, evidence files | Know a host or a model |
| Roadmap and selection | Parse and normalize the roadmap, choose ready phases and batches from `owns` | Decide what to do next in a run |
| Gates (`riff/lib/gates.mjs`) | Say whether a validation or a review is valid for a tree | Run a review |
| Wave subcommands | One state change each, with its gate | Choose the order of the steps |
| Pilot (`riff/lib/pilot`) | Pure function: state and facts in, one action out | Write anything |
| Review (`riff/lib/review`) | Build the prompt, walk the reviewer list, run a reviewer CLI, write and hash the artifact | Know model names: they come from the catalog and the configuration |
| Hooks (`riff/lib/hooks`) | One file per event: session start, post edit, pre-commit, turn end | Hold host-specific output formats |
| Hosts (`riff/lib/hosts`) | Everything that differs per host: hook registration and decision format, install links, generated agent files, doctor checks | Hold product logic |
| Install (`riff/lib/install`) | Numbered copies, links, relink of projects | Edit state content |
| Dashboard (`riff/dashboard`) | Read-only view, plus a few local write routes | Parse the roadmap with its own code (after P-024) |
| Skills and references | What the code can't decide: how to interview, how to diagnose, how to write | Carry the loop, the routing or the rules a gate enforces |

Entry points: the `riff` command, the hook commands the hosts call, and the dashboard server on the loopback address. External integrations: reviewer CLIs (called as subprocesses with a time limit, read-only where the CLI allows it), Git, and the checks of the run contract (commands and URLs the project declares). No network call is made by the core itself.

## Target layout after P-004

The `owns` lists of the roadmap rely on these paths. P-004 creates them without changing behavior; later phases add files next to them.

```text
riff/bin/riff.mjs                 argument parsing and dispatch only, under 200 lines
riff/lib/core/cli.mjs             argument helpers, output, exit codes
riff/lib/core/git.mjs             Git facts (tree, head, status, worktrees)
riff/lib/core/paths.mjs           project root, state folder, installed copy
riff/lib/core/state.mjs           read and write state under lock
riff/lib/core/config.mjs          project configuration
riff/lib/core/events.mjs          append and read events
riff/lib/core/lock.mjs            file lock
riff/lib/core/evidence.mjs        evidence and receipt files
riff/lib/roadmap.mjs              parse, normalize; also returns the raw phases with unknown fields
riff/lib/phase-selection.mjs      ready phases, batches
riff/lib/gates.mjs                receipt valid for a tree
riff/lib/safety.mjs               secret scan and protected paths
riff/lib/commands/<command>.mjs   one file per top-level command, found by listing the folder;
                                  each exports its usage lines
riff/lib/commands/help.mjs        header, footer and order of the help text assembled from them
riff/lib/wave/<subcommand>.mjs    select, resume, sync, activate, context, checkpoint, validate,
                                  review, decision, risk, retry, park, complete
riff/lib/review/prompt.mjs        prompt assembly
riff/lib/review/chain.mjs         reviewer list, skips, budget
riff/lib/review/output.mjs        parse and validate a reviewer's answer against the output schema
riff/lib/review/artifact.mjs      build the artifact: reviewer identity, fingerprints, the validated
                                  output, and the extra fields the target returns
riff/lib/review/run.mjs           run one review end to end and write the artifact
riff/lib/review/rounds.mjs        rounds and limits
riff/lib/review/runners/<cli>.mjs one file per reviewer CLI
riff/lib/review/targets/<type>.mjs  phase, discovery, delivery, quick
riff/lib/hooks/<event>.mjs        session-start, post-tool, git-pre-commit, stop
riff/lib/hosts/hooks/<host>.mjs   hook registration and decision format per host
riff/lib/hosts/install/<host>.mjs links and manifests per host
riff/lib/hosts/agents/<host>.mjs  generated agent files per host
riff/lib/hosts/doctor/<host>.mjs  host checks
riff/lib/install/                 versions, links
riff/lib/doctor/<check>.mjs       one file per doctor check, found by listing the folder
test/<family>.test.mjs            install, hooks, wave, report, promote, review-prompt,
                                  review-chain, review-run, and one per later feature
test/helpers/                     shared setup, stand-in reviewers and hosts
```

Existing modules that already have their own file (lessons, guardrails, evals, dashboard data, agent generation) keep it or move under the folder above that matches.

## Rules for phases that build on this layout

1. A feature adds its own files. It edits a shared file only when that file is in its `owns`.
2. A new state key is added lazily by the module of the feature, with a default when the key is absent. No phase edits a central schema to add a key.
3. A new roadmap field is read from the raw phases by the module of the feature. The normalization isn't edited for it.
4. A new command, wave subcommand, hook event or doctor check is a new file in its folder; the dispatcher and the help file aren't edited, because a command carries its own usage lines.
5. Host names appear only under `riff/lib/hosts`, in the review runners, in the catalog, in generated agent files, in plugin manifests and in the installer code for old names. The neutrality test (P-005) counts every other occurrence.
6. Model names appear only in the catalog file `riff/references/model-profiles.json`, in the agent files generated from it, and in project configuration.
7. Shared user documentation (README, usage, technical reference, installation, the HTML manual) is edited only by the texts phase (P-023) and the install phase (P-025). Other phases document their feature in the reference file they own.
8. Dossier files under `docs/specs` and `docs/diagrams` aren't edited by a build phase: a change there is a planning change and goes through evolve.
9. Importing a module runs nothing.
10. A review target (`targets/<type>.mjs`) returns the extra fields of its artifact, such as the delta trees or the phase of a finding; `artifact.mjs` merges them. A phase that adds such a field edits its target, not the artifact module.
11. A phase edits only files under its `owns`. When a criterion turns out to need another file, the phase records a blocker; the fix is to extend `owns` in the roadmap through evolve, not to edit outside the list.

## Contracts between parts

- Pilot and commands: `riff next` names a command; the command does the writing and its gate decides. The pilot never bypasses a gate.
- Pilot and routing: the pilot asks `riff/lib/routing.mjs` for the role, the profile, the brief path and the review type and mode. Routing rules change in that module, not in the transition table.
- Review and gates: `riff review run` records the hash of the artifact it wrote; the record commands accept only a recorded hash (P-016).
- Hooks and hosts: a hook computes a neutral result (allow, block with a reason, continue with an action); the host file turns it into the format that host expects.
- Idempotency: every command can be run again after a cut. A finished detached job is picked up, never started twice (P-021).
- Failure handling: a command that can't take the lock within its limit fails with a distinct exit code and changes nothing; a reviewer that fails or times out is skipped and the next one runs; when none is left the command fails with the list.
- Permissions: the run contract is the single source for what a run may deploy or change (P-013). The owner-only commands keep their existing confirmation.

## Kept as is

Candidate identity by `git write-tree`, receipts valid for one tree, the limit of two failed rounds per review type, the state file written only through the CLI, the secret scan on edits and commits, and the format of `ROADMAP.yaml` for projects that use none of the new fields.
