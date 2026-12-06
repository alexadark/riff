# RIFF model routing

The primary model is the one the user selected. RIFF never switches it: what this file and model advice say about models and effort is advice, applied by the owner or the host. This file says which role a delegated package has, how RIFF turns a role into a worker profile, and when not to delegate at all. It names roles only: the profile of each role for each host lives in the catalog, [model-profiles.json](model-profiles.json), under `roles.hosts`.

## When to delegate

Delegation pays off for two kinds of work: many independent reads (exploring separate modules, gathering sources) and independent, sizeable packages or phases with settled contracts. A chain of dependent steps stays with the primary model, at lower effort if the steps are simple: every subagent rereads context and every report has to be read back.

- No subagent for a few file reads, a small change, or checking your own work.
- Give each subagent a complete brief the first time, and never redo its work yourself.
- Launch independent subagents in one message so they run at once.

## Roles

| Role | Package |
| --- | --- |
| `read` | Read, search, extract, classify, summarize; output easy to check. Read-only. |
| `bounded-change` | A bounded, well-specified change with stable contracts, or the correction after a failed validation or review. |
| `whole-phase` | A whole phase, or code spanning data, permissions or integrations. |
| `hard-diagnosis` | A hard diagnosis or an architectural trade-off. |
| `functional-review`, `security-review`, `delivery-review`, `discovery-review` | The profile that judges each review type by default. |

`riff/lib/routing.mjs` decides. For a `build` action `riff next` returns the role `whole-phase`, for a `fix` action `bounded-change`, with the profile of that role on the current host and the path of the phase brief. The current host is the host integration whose session runs the command. Each host integration installs one worker agent per profile, generated from the catalog: launch the agent that the returned profile names.

Raise effort before changing model, only for a concrete difficulty the lower profile failed on, then come back down. Explicit user model choices and actual runtime availability win over the table. Changing model never resets the correction budget or the review round count, and never weakens a gate.

## Project overrides

A project changes the profile of a role in `.riff-data/config.json`:

```json
{ "workers": { "roles": { "whole-phase": "<profile>", "read": { "<host>": "<profile>" } } } }
```

A string applies on every host; an object applies on the hosts it names. A role without an entry, or a project without the `workers` key, uses the catalog. Reviewers keep their own keys under `reviewers` (see [reviewers.md](reviewers.md)): `riff review run` takes them from `reviewers.roles`, then `reviewers.chain`, then the catalog's `reviewers` list.

## Briefs and worker reports

`riff brief make PHASE` writes the brief of a phase from [brief-template.md](brief-template.md) and the state: outcome, `done_when`, `verify`, owned paths, the files to leave alone (the dossier, the RIFF state, the paths of the other active phases), the commands and the expected evidence. The same state gives the same file. Hand the file to the worker as its whole brief.

The worker hands back one JSON object: `phase`, `branch`, `commits`, `checks` (each `{ command, exit }`) and `missing_facts`. Save it to a file and run `riff brief check FILE`: it refuses a report of another shape, and records the missing facts with the phase. The final report lists them.

## Review table

The pilot asks routing for the reviews of a candidate. Reviews go to another model family than the builder's through `riff review run`. A functional review always. A security review when the phase is sensitive or the candidate touches a path of `sensitive_paths` in the run contract. A delta review when a passing review of the same phase and type exists and the diff since it is at most `reviewers.deltaMaxLines` lines, a full review otherwise.

## Planning

The `start` and `evolve` skills run in the primary session at medium effort for the interview and a light plan. For a complete production dossier, a higher session effort helps while settling the data model, architecture and phase split; suggest it to the owner, who changes it. The independent artifacts then go to `whole-phase` workers.

## Optional advice

`riff model-advice` (`show`, `recommend`, `plan`, `configure`) stays available for an explicit advice request or a project that turned it on; its input contract is [model-advice-input.md](model-advice-input.md). A wave doesn't call it by default, never waits on it, and it adds no pause in `loop` mode. Jev (OpenRouter) is called only with explicit consent to send the curated summary. Never send OpenAI execution through OpenRouter. An advice-only request returns the advice and stops before any work.
