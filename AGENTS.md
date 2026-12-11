# AGENTS.md: where things live in the RIFF repository

RIFF is a framework that makes a coding agent build a product phase by phase, with proof at each step. This repository is the framework's source. It is also a RIFF project: RIFF builds RIFF, so `PROJECT.md`, `ROADMAP.yaml` and `.riff-data/` describe work on the framework itself.

This file routes and holds no rules. Each line points at the one place that owns the subject.

## Where things live

| Path | What it holds |
| --- | --- |
| `riff/` | Everything that ships. `riff install` copies this folder as one version. |
| `riff/bin/riff.mjs`, `riff/lib/` | The CLI. One module per command family in `riff/lib/commands/`. |
| `riff/skills/` | What a host loads when a skill is invoked. |
| `riff/references/` | The rules skills name and open at the step that needs them. |
| `riff/agents/` | Worker profiles, generated from `riff/references/model-profiles.json`. |
| `riff/dashboard/` | The local read-only dashboard, on Bun. |
| `test/` | `npm test` runs `test/*.test.mjs`. Subfolders hold the longer checks. |
| `docs/` | Guides for people who use or change RIFF. |
| `docs/specs/`, `docs/diagrams/` | The planning dossier that `PROJECT.md` indexes. |
| `docs/plans/`, `docs/_archive/`, `handoffs/` | History. None of it describes RIFF as it is today. |

## Where to go for a task

| Task | Start at |
| --- | --- |
| Change what a skill tells the agent | `riff/skills/<name>/SKILL.md` |
| Change a rule several skills share | `riff/references/operating-contract.md`, written once and linked |
| Change a CLI command | `riff/lib/commands/<name>.mjs`, then the matching `test/<name>.test.mjs` |
| Change how the next action is chosen | `riff/lib/pilot/` and `riff/references/pilot.md` |
| Change validation, receipts or reviews | `riff/lib/review/`, `riff/lib/gates.mjs`, `riff/references/evidence.md` |
| Add or change a host | `riff/lib/hosts/<kind>/<host>.mjs`, then `docs/support-matrix.md` |
| Add or change a model or a role | `riff/references/model-profiles.json` |
| Change the dashboard | `riff/dashboard/`, after reading `taste/runtime.md` |
| Update what users read | `README.md`, `docs/*.md` and `riff-documentation.html`, the field manual |
| Understand the product and its scope | `PROJECT.md`, then the dossier it links |
| See what is planned, active or done | `ROADMAP.yaml` and `node riff/bin/riff.mjs status` |

## Before changing anything

- Conventions of this repository: [taste.md](taste.md). Framework defaults: [riff/references/taste.md](riff/references/taste.md).
- Rules of a RIFF session (state, precedence, delegation, delivery): [riff/references/operating-contract.md](riff/references/operating-contract.md).
- Module layout and contracts: [docs/specs/architecture.md](docs/specs/architecture.md) and [docs/specs/data-contracts.md](docs/specs/data-contracts.md).

## Checks

- `npm test` is the guardrail recorded in `guardrails.json`. CI also runs `node --test test/e2e/*.test.mjs`.
- `test/texts.test.mjs`, `test/neutrality.test.mjs` and `test/naming.test.mjs` hold the text rules: one home per shared rule, no host or model name outside its allowed places, no old product name.
- Reviewer calibration and version comparison call real models and stay manual: [docs/calibration.md](docs/calibration.md), [docs/evals.md](docs/evals.md).
