# The pilot and `riff next`

`riff next --json` prints the one next action of a run. It reads the RIFF state, the roadmap, the run contract and a few Git facts, and writes nothing. The command the action names does the writing, and its own gate decides. The same state and files always give the same action.

The output is one object:

```json
{ "action": "validate", "phase": "P-007", "role": null, "profile": null, "brief": null, "command": ["wave", "validate", "P-007", "--run", "--paths", "[\"src/a.js\"]"], "reason": "Validate the staged candidate of P-007: RIFF runs its verify commands and guardrails." }
```

- `command` is the argument list of a `riff` command. Run it as given: `riff` followed by each argument. When it is `null`, you act yourself and `reason` says what to do.
- `role` is set for `build` and `fix`. It names the kind of work, never a model or a host. `profile` is the worker profile of the current host for that role, and `brief` the path where `riff brief make PHASE` writes the brief; both come from the routing table (`model-routing.md`).
- A `stop` on a state no rule covers also carries `facts`: what the pilot read. It never guesses.

The loop is: call `riff next --json`, do the action, call it again. Don't skip an action and don't run a step it didn't name.

## What to do for each action

| Action | What you do |
| --- | --- |
| `sync` | Run the command (`riff wave sync`). The roadmap changed since the last sync. |
| `preflight` | Run the command. If an access is missing, the next call stops and names it: the owner provides it. |
| `wait` | A detached validation or review is still running. Don't start it again. If you already wait for it, keep waiting; otherwise run the command: it waits and prints the result. |
| `record` | A detached review finished and isn't recorded. Run the command, its own record command, unchanged; when it is `null`, fill the placeholders the reason shows. A background result its phase no longer waits for (a later candidate replaced it, or the review was recorded since) is never offered. |
| `resume` | Run the command. It records the starting point of an active phase, and makes this session the driver of a run whose driver is gone. |
| `activate` | Run the command. For a batch, the next calls activate the other members one by one. |
| `expect-red` | Run the command before you build. Each verify command is seen failing first. |
| `build` | Build the phase until each `done_when` line holds, then stage the complete candidate with `git add`. For a batch, follow the batch rules of the operating contract: one worker per phase, one shared candidate. The reason also names a staging problem to fix, such as unstaged edits or files outside the owned paths. |
| `fix` | When there is a command, run it first: it records the one targeted correction of a failed validation. Then correct the failure the reason names and stage the fix. |
| `validate` | Run the command. When it is `null`, the reason gives the command to complete (a check to pass with `--command`, or `--already-green` with a reason). |
| `review` | Run the command, then each record command it prints, unchanged ([fresh review artifact](evidence.md#fresh-review-artifact)). |
| `accept-best-attempt` | Run the command (`riff wave complete PHASE --best-attempt`): it restores the candidate with the fewest blocking findings and records each remaining one as a residual risk and one question for the final report. The next calls then name the commit and the completion. |
| `review-detached` | Run the command: the review starts in the background and the command returns. Then commit and complete the phase as the next calls say; the verdict is recorded later with `riff wave complete PHASE --review FILE`, and `wait` then runs `riff finish --wait-reviews`. See background-reviews.md. |
| `set-aside` | Run the command: the phase and every phase that depends on it are set aside ([phases set aside](evidence.md#phases-set-aside)). |
| `commit` | Commit the staged candidate. The pre-commit gate checks the same proof. |
| `improve` | Write zero to three improvement proposals for the whole version as a JSON array in the file the command names (an empty array is valid), then run the command. |
| `complete` | Run the command. It also removes finished worktrees. |
| `integrate` | Merge the branch the reason names, or run the command that imports the phase record from its worktree. |
| `delivery-review` | Run the command, then the record command it prints (`riff finish --review FILE`). |
| `final-report` | Run the command (`riff finish --check`). It writes the final report, prints its path and closes the run. Give the owner that report with its TL;DR. |
| `stop` | Stop and report the reason. It names what is missing, often something only the owner can give. |

## Rules the pilot applies

The rules are a table, tried in order; the first that holds gives the action. The data contracts list them (D-007, rows T-01 to T-24). In short:

1. A state, roadmap or run contract that can't be read stops the run.
   A run is driven by one session at a time. When another session drives it, alive and active in the last 15 minutes, `riff next` stops and names it. A command that can't tell its session is never refused.
2. A roadmap that changed is synchronized first. A dossier that fails `riff discovery check` stops the run.
3. Before a run opens, the accesses of the run contract are tested once.
4. Then, for the active phases: record a starting point, run the verify commands before the work, build or fix, validate, review, set aside at a limit, commit, record the improvement pass on the last phase, complete.
5. A phase completed in a batch worktree is integrated.
6. When every phase is finished, the delivery is reviewed, then `final-report` names `riff finish --check`.
7. When every phase left is held back by an open or failed entry of the deferred queue, directly or through a dependency, the run stops and names each entry, what it needs, the phases it holds back, the phases set aside, and `riff deferred resolve ID --evidence FILE --status pass|fail`. Once an entry passes, the next call activates the phases it held.
8. Anything else stops with the facts read.

Budgets come from where the commands read them. A failed validation allows one targeted correction (`riff wave retry`). A failed review allows another round up to the round limit ([review rounds](evidence.md#review-rounds-decisions-and-convergence)). At the limit, the run contract's `on_review_limit` chooses between the [best attempt](evidence.md#best-attempt) and [setting the phase aside](evidence.md#phases-set-aside).

Who does a `build` or `fix` comes from `riff/lib/routing.mjs`. Which reviews a candidate needs is one rule in `riff/lib/gates.mjs`, read by the pilot, the pre-commit gate, `riff wave complete` (also with `--accept-risks` and `--best-attempt`) and `riff finish --check`: a functional review always, and a security review when the phase is sensitive or when the candidate changes a file under a path of the run contract's `sensitive_paths`. A completed phase records the types its completion required (`requiredReviews`), and `finish --check` reads them; a phase completed before that record keeps the rule of the phase alone.

`riff review run` and `riff wave validate --run` work in a detached job and wait for it; a cut caller leaves it running. `riff review status` and `riff wave validate PHASE --status` report it or hand over its result.
