---
name: add-phase
description: Add one justified vertical phase to an existing RIFF roadmap. Use when the user invokes this skill by name or approves a newly discovered product outcome, or when a wave needs a correction phase.
---

# Add a roadmap phase

Read `operating-contract.md` first; it defines `riff` and the shared rules. The CLI refuses to change or remove a phase with execution history, and, for an enrolled project, to activate work until the revised dossier has a fresh passing review.

## Goal

Add one already understood, independent outcome to the roadmap as one phase the `wave` skill can build. A request that needs product reconsideration, impact analysis across existing behavior or several interacting roadmap changes belongs to the `evolve` skill; never reduce it to a blind append.

## Done when

- The outcome is in product scope and no existing phase already covers it.
- One vertical, demonstrable phase is added with `done_when`, `verify`, an explicit P0 to P3 priority justified for this phase rather than copied from its neighbors, only real dependencies, blocking edges, risks, sensitivity and exclusions, and `owns` (the paths only this phase changes) when it can run beside other phases.
- `riff wave sync` passed and you reported when the phase becomes ready.
- Enrolled project: the dossier's story-to-phase mapping and affected references are updated, a fresh independent review covers the revised digest and `riff discovery check` passes before further work is activated.

## Verify

- `riff doctor` flags no phase without `done_when` or `verify`.
- The roadmap keeps its format, comments, key order and unknown fields: a targeted edit, never a conversion between top-level `phase-*` entries and a `phases` array, never a renumbering of completed phases.

## How to work

1. Read `PROJECT.md`, `ROADMAP.yaml`, `riff status` and the configured mode. On a large project, read the project-framing reference and reuse its stories, criteria, data boundaries, rights, integrations, decisions and earlier answers.
2. When the user invoked the skill and the outcome, priority or criteria are unclear, ask one to three short questions with a recommendation, in either mode. When a wave adds a correction phase, ask nothing.
3. If the outcome would widen the product contract without the user's explicit authorization, keep the existing scope and report that no phase was added.
4. Write each `verify` line as a command run from the project root that fails before the work and passes after it, naming the proving test the phase adds (`node --test test/export.test.mjs`), not the whole suite. A check no command can make stays a plain sentence. Tell the builder to write the proving test first and see it fail before writing the code. The project-framing reference has the rules for these lines.
5. On a large project, connect the phase to the stories and criteria it advances and detail only the data, permission, integration, recovery and validation boundaries useful now. Name independent work packages inside the phase, but don't plan file by file or activate anything.
6. A defect found by whole-version verification becomes an in-scope correction phase without another product approval; completed phases and their receipts stay untouched. A correction phase for a background review follows `background-reviews.md`.

## References

Under `.riff-cli/references/`: `project-framing.md`, `verify.md` (which verify lines RIFF runs), `evolution.md` (when the request is larger than one phase), `discovery.md` (enrolled dossier review), `background-reviews.md` (correction phases), `operating-contract.md` (modes, blocker kinds, phase contract).
