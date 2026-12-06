# RIFF

RIFF is a framework that makes a coding agent build a product phase by phase, with proof at each step. A person plans the product with the agent, launches the build, and gets phases that are validated, reviewed by another model family and committed one by one.

This file is the product synthesis and the index of the dossier. `ROADMAP.yaml` is the phase list.

## Outcome of version 2

O-001: the owner spends time on planning, launches the build, and the build goes to the end without asking a question.

Measured target: zero questions between the launch of the wave and the final report, on a real project of more than ten phases. Everything that needs a human is known before launch or grouped in one report at the end.

O-002: RIFF is as deterministic as it can be. From the same state the next action is the same, and code chooses it.

O-003: RIFF doesn't depend on one host or one model. The core names roles; hosts and models are data.

Zero questions is a target measured by `riff metrics`, not a promise. An unexpected outage at a third party or an access that expires during the run sets the phase aside; the rest continues and the case lands in the final report.

## Users

- The owner of a project: plans with the agent, launches a wave, reads one report at the end.
- The agent that drives a wave: asks RIFF what to do next and does it.
- Worker agents: receive a generated brief for one package of work.
- Reviewers: models of another family, called by RIFF, that judge a candidate.
- The maintainer of RIFF: changes the framework, often with RIFF itself.

## Vocabulary

- Phase: one vertical outcome of the roadmap, with `done_when` and `verify`.
- Candidate: the staged tree of a phase, identified by `git write-tree`.
- Receipt: the record that a validation or a review passed for one tree.
- Gate: a check the CLI enforces before a state change (activation, completion, commit, finish).
- Dossier: the planning documents listed in `docs/specs/readiness.json`.
- Run: one launch of a wave, from the first activation to the final report.
- Run contract: the accesses, permissions and policies decided before a run, in `docs/specs/run-contract.json`.
- Deferred check: a verification that needs production, a third party or a human, queued instead of blocking the phase.
- Set aside: a phase that can't advance and waits with its dependents while the run goes on.
- Best attempt: the candidate with the fewest blocking findings among the review rounds of a phase.
- Role: a kind of work (read, bounded change, whole phase, hard diagnosis, a review type). A profile is the model and effort a host uses for a role.
- Host: the agent program that runs RIFF skills and hooks.
- Driver: the session that drives a run.

## Principles

1. Code decides, the model executes. The next action, the worker, the need for a review and what to do on a failure come from a function of the state. The model keeps the judgment inside a step: write the code, diagnose, write prose.
2. Human decisions are taken at planning time and written as data the CLI reads.
3. A local stop doesn't stop the run.
4. Nothing is accepted on someone's word: each gate checks proof an agent can't make up.
5. Everything is measured.
6. General, not personal: no path, account, host or model in the core.
7. The core stays: proof tied to `git write-tree`, receipts valid for one tree, a bounded correction budget, review by another model family.

## What exists today

Version 0.1 is in `main`: the CLI (`riff/bin/riff.mjs`), the skills, the references, the hooks, the review bridge, the dashboard, and phases P-001 to P-003 (repeated error ladder, project guardrails, portable evals), all completed.

Measured problems that version 2 answers are in [the change analysis](docs/specs/evolutions/2026-12-05-uninterrupted-run.md): 36 of 42 phase stops came from outside and were predictable at planning time; a dossier was reviewed once per edit (63 reviews for 61 versions); a third of phase reviews repeated a passing review after a small change; receipts name the wrong model.

## Version 2 in short

| Group | Phases | What changes |
| --- | --- | --- |
| Foundations | P-004 to P-006 | One module per command family, a neutrality check, automatic worktree cleanup |
| Reviews | P-007 to P-011 | One verdict per acceptance line, reviewers as data with budgets, delta reviews, one dossier review per session, calibration on planted bugs |
| Measures | P-012 | `riff metrics` |
| Run contract | P-013 to P-015 | Preflight of accesses, permissions given in advance, deferred checks, verify lines as commands seen failing first |
| Gates | P-016 | A gate accepts only proof RIFF produced |
| Pilot | P-017 to P-022 | `riff next`, set aside and best attempt, turn-end hook, generated briefs, resume after a cut, background reviews |
| Texts | P-023 | Skills say only what the code can't decide |
| Dashboard | P-024 | Local only, origin checked |
| Install and name | P-025 | Numbered copy in a neutral folder, the name riff everywhere |
| Proof | P-026 | A twelve-phase run with zero questions, on two hosts |
| Correction | P-027 | A phase set aside leaves a clean checkout, with its work kept under a Git ref |
| Correction | P-028 | A run goes on through a deferred block, a replaced background result, two background failures and a busy state lock |

## Exclusions

- A custom agent runtime, or RIFF relaunching its own host. The host's turn-end hook is the only mechanism that keeps the agent going.
- A model gateway or provider compatibility layer.
- Stress testing and stacked pull requests.
- Agents of the owner's personal assistant system are not wired into RIFF.
- Distribution through one host's plugin store as the source of truth. Host plugins become pointers to the installed copy.
- Rewriting the core (candidate identity, receipts, correction budget).
- Changing consumer projects during the build. Moving them is one explicit command after the version is delivered.

The list of deferred items is in [DEFERRED.md](DEFERRED.md).

## Facts, preferences, assumptions

Facts (measured or read in the code) are in the change analysis. Preferences of the owner are recorded as decisions in [decisions](docs/specs/decisions.md). Assumptions made during planning, each open to correction:

- The two checks that call real models (calibration run, real run on a second host) carry a limit of 10 USD each and never block a phase when they can't run.
- The folder of the original framework is renamed `riff-legacy` on the owner's machine.
- A remaining CRITICAL finding, or a HIGH finding of a security review, is never accepted as best attempt.
- A security review of a sensitive phase always blocks, even when reviews run in the background.
- Batches of at most four phases until delta reviews exist (P-009).

## Later fog of war

Not decided, and not needed for this version: distribution as a package, a hosted dashboard, more than one real second host, statistics on reviewer quality beyond seven planted cases.

## Dossier

- [Stories, criteria and journeys](docs/specs/stories.md)
- [Change analysis, phase mapping and build instructions](docs/specs/evolutions/2026-12-05-uninterrupted-run.md)
- [Architecture and module layout](docs/specs/architecture.md)
- [Data contracts](docs/specs/data-contracts.md)
- [Decisions](docs/specs/decisions.md)
- [Risks and verification](docs/specs/risks-and-verification.md)
- Diagrams: [architecture](docs/diagrams/architecture.mmd), [run and phase states](docs/diagrams/wave-run.mmd)
- [Readiness manifest](docs/specs/readiness.json)
- Source plans (French): `docs/plans/2026-11-28-run-sans-interruption.md` and `docs/plans/2026-12-05-revue-et-decisions.md`, kept on the owner's machine and not in the repository. The measurement scripts are in `docs/plans/2026-12-05-mesures-reviews/`.

Wireframes and a design handoff don't apply: RIFF is a command-line framework, and this version changes no screen of the dashboard.
