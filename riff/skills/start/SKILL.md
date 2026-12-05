---
name: start
description: Plan a product before building it, from a light roadmap entry to a complete reviewed dossier, or turn a prototype into a production project. Use when the user invokes this skill by name, or asks RIFF to define a project before building.
---

# Start a RIFF project

`riff` means `node .riff-cli/bin/riff.mjs`. The CLI checks the readiness manifest, ties the discovery review to the dossier's content, refuses to activate a phase of an enrolled project until `riff discovery check` passes, and refuses a promotion with unresolved active work or missing reviews.

## Goal

Leave the project with a plan the `wave` skill can build from, at the depth the request needs, then stop. Pick the path first:

- Complete dossier: the user explicitly asks for a full application plan, or plans a new application for production.
- Light path: scratch work, a bounded spike, a change for the `quick` skill, or an existing small application with one clear outcome. An explicit full-app request beats a convenient light reading.
- Promotion: the project is scratch-scoped and the user explicitly asks to make it a production project. An ordinary push, deployment, merge, audit or review request isn't a promotion.

A risk probe may use a small isolated prototype; it never becomes product code or a hidden phase.

## Done when

- `PROJECT.md` and `ROADMAP.yaml` are written or conservatively updated, and every phase has `done_when` (observable conditions in the running product) and `verify` (the checks that prove them), sized to the phase.
- `riff wave sync` passed and each phase has its `EXPLAIN.simple.md`.
- `docs/specs/run-contract.json` is written before the dossier review, and `riff preflight` was run: each missing access is reported to the user with its identifier. On the light path, write it when a phase needs an access or a human gesture, or the user withdraws a permission.
- Complete path: the whole committed version is planned, each area of `docs/specs/readiness.json` lists useful files or a concrete `not_applicable` reason, a passing independent review covers the current dossier, and `riff discovery check` passes.
- Promotion: `riff promote --apply` succeeded and the scope reads production.
- When the repository already has lint, type or test commands, `riff guardrails record` wrote `guardrails.json` (the user's list wins over detection; nothing is invented for a project that has none yet).
- No phase is active. Building starts only when the user invokes the `wave` skill.

## Verify

- `riff doctor` flags no phase without `done_when` or `verify`.
- The dossier review comes from `riff review run --type discovery`, whose reviewer reads the whole dossier, not a subset; record it with the command it prints. Fix its findings, snapshot again and get a new review, two failed rounds at most before recording a blocker. Its evidence attests what it checked; it doesn't prove the product claims.
- A design reference counts as received only at a verifiable local path or an immutable capture. Until then it stays `pending_external`, and the dossier can't pass.

## How to work

1. Run `riff doctor`. When RIFF isn't installed in this checkout, install it first from the RIFF source, not a plugin cache copy: `node <RIFF source>/riff/bin/riff.mjs init --non-interactive --language <en|fr> --autonomy <loop|guided>` (add `--scope scratch` for scratch work); in a repository that already has code, run `init --check` first and follow the `onboard` skill's prerequisites. Then read the repository, existing `PROJECT.md`, `ROADMAP.yaml`, specs, documentation and taste before asking anything. Settle technical facts from the repository, approved template, taste and stack instead of asking the user.
2. On the complete path or a promotion, establish or conservatively merge the project's `taste.md`, with the frontend direction and design skills for a UI product. On the light path, read existing taste without creating a production file set. Read only the topics that apply.
3. Interview the user about the product, whatever the autonomy mode: the mode governs waves, not product definition. Ask a few questions at a time, in the user's language, about what the sources didn't settle: who the users are and what problem they have, the main journeys and screens, the data and who may see or change it, what this version excludes, how success is judged, and the design reference. Challenge vague or contradictory answers, offer concrete options with a recommendation, and continue until you could write the stories without guessing. Never ask for technical facts the sources settle. On the light path, ask only what's needed to state the outcome.
4. When there is no codebase yet, only an idea, the interview also settles the tech stack: present the realistic options with their trade-offs and a recommendation, NowStack by default when it fits the product, and let the user choose. Read the stack index and the chosen stack's taste file, record the choice as a decision in the dossier, and let the first roadmap phase set it up.
5. Present the summary with its remaining assumptions and let the user confirm or correct it before freezing shared files. In the same message, ask the run contract's questions, once: preview deployment, additive database change and production deployment are granted unless the user withdraws one, and a destructive operation is never granted in advance; whether a review that doesn't converge keeps the best attempt or parks the phase; which paths need a security review. From there, write the plan without further questions; only a blocker kind from the operating contract stops the work.
6. Write the plan. `PROJECT.md` is the product synthesis and index, `ROADMAP.yaml` the canonical phase list; detail lives in existing project paths or `docs/specs/` and `docs/diagrams/` and is linked, not copied. Preserve existing specs and unrelated changes. Never write placeholders. If a promised design reference is missing, plan everything else, record it as an external dependency and never invent or substitute a design. Create a RIFF design only when the user authorizes it.
7. Complete path: following the discovery reference, write numbered stories with acceptance criteria, journeys and screens with their states, responsive ASCII wireframes, the data model, the architecture and API contracts, Mermaid diagrams (architecture, database, critical sequences, states), the design handoff, risks and decisions, covering the twelve readiness areas. Once the summary is confirmed, write the areas in parallel: you fix the vocabulary, story list and data model first, then hand independent artifacts (wireframes and screen states, diagrams, API contracts, design handoff) to subagents from the table in `model-routing.md`, launched together, and check their coherence yourself. For each phase, list in `owns` the directories or files it is the only one to change, so independent phases can be built in parallel. Write the run contract (step 8) before the review. Run `riff discovery snapshot`, get the review, record it with `riff discovery review --evidence FILE`, fix and repeat until it passes, then run `riff discovery check`.
8. Run contract, in `run-contract.md`'s format:
   - Walk the roadmap phase by phase. For each, read its `done_when`, `verify`, stories and the architecture, and list what the build needs from outside the repository: an environment variable, a logged-in CLI, a reachable service, a local file. Settle names from the repository and the stack; when one stays uncertain, write the likeliest and say so in the report. Give each access the narrowest check that fails when the build would, and the phases that need it.
   - Record the answers of step 5: the permissions the user withdrew, the review policy, the sensitive paths. Don't ask again.
   - List the gestures only a human can make (an email to confirm, a payment to approve, a result to check in production), each before launch or at the end of the run.
   - Write the file, run `riff preflight`, and report each missing access and each gesture before launch to the user. A missing access doesn't stop planning.
9. Promotion: follow the promotion reference.

A request for model advice alone stops before discovery; optional advice never switches the primary model or adds a pause in `loop` mode.

Never publish issues or external artifacts unless asked, or relaunch your own host to do the work.

Report the path taken, the files written, the check results, what remains unverified outside the repository, and that building starts with the `wave` skill.

## References

Read when the step needs them, under `.riff-cli/references/`: `discovery.md` (dossier quality bar, design handoff states, readiness manifest, review lifecycle), `project-framing.md` (content of `PROJECT.md` and `ROADMAP.yaml`, light path), `operating-contract.md` (modes, blocker kinds, phase contract), `dashboard.md` (`EXPLAIN.simple.md`), `run-contract.md` (run contract format and checks), `promotion.md` (promotion steps), `evidence.md` (promotion review artifacts), `security.md`, `taste.md`, `taste/frontend.md` and `taste/stacks/INDEX.md`.
