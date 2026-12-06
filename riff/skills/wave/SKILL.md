---
name: wave
description: Build or resume RIFF roadmap phases until each is verified and committed. Use when the user invokes this skill by name, names a RIFF phase or asks to continue the build.
---

# Run a RIFF wave

Read `operating-contract.md` first; it defines `riff` and the shared rules.

## Goal

Deliver each phase as a complete outcome a user can demonstrate, until the roadmap is done or nothing is ready.

## The loop

Call `riff next --json`, do the action it returns, and call it again, until it returns `stop` or `final-report`. `pilot.md` says what to do for each action. The CLI decides the order of the steps and enforces the gates; a `stop` names what is missing, so report it and don't work around it.

The rest of this skill is what the CLI can't decide: how to build, verify and report.

## Done when, for each phase

- Every `done_when` item from `riff wave context` is true in the running product. If the phase has none, derive them from `outcome` and `demo` and state them in the checkpoint.
- The actions of `riff next` for the phase all ran, up to its completion.

## Build

1. Read `riff wave context` for the phase the action names, its stories, criteria and contracts linked from `PROJECT.md`, the project taste and relevant topics, applicable lessons, and the security reference for a sensitive phase. Finish missing planning or design before building. On resume, check the checkpoint against current files and keep uncommitted work.
2. Establish the delivery branch before building (`git-delivery.md`).
3. Build the whole vertical outcome. Reuse existing components and services and keep behavior outside the phase intact.
4. Delegate where it pays: the role and profile come with the `build` or `fix` action, and `riff brief make PHASE` writes the worker's brief (`model-routing.md`). Several active phases form one batch: one worker per phase, one shared candidate (operating contract, "Phase batches").
5. Before staging the candidate, merge proven lessons into taste (an error seen twice needs a check, `learning.md`) and fix pending HIGH or CRITICAL observations.

## Verify

- Write the proving test first; the `expect-red` action shows it failing before the code exists.
- Size the tests to the change under `taste/testing.md`: at most five new tests per phase, only for costly behavior or a bug already seen; prune low-value tests in touched files; run related tests while building.
- For UI work, exercise the journey in a real browser and attach the screenshots to the verification manifest (`evidence.md`, "Browser evidence"). A build, a DOM snapshot or an HTTP 200 doesn't prove a screen works.
- Verify the assembled result, not only subagent outputs.
- Record each tradeoff when you make it with `riff wave decision <phase> --note ...`; reviewers judge it instead of reversing it. Fix HIGH and CRITICAL findings. A MEDIUM or lower finding you choose not to fix goes to `riff wave risk` instead of another round.

## Report

After each completed phase, continue: `riff next` names the next one. Open or update the draft PR only when publication is authorized (`git-delivery.md`). Report as the operating contract says; on `final-report`, give the owner the report `riff finish --check` wrote, with the TL;DR.

## References

`pilot.md` first, then the "At a glance" section of `operating-contract.md`. Open the others at the step that needs them: `evidence.md` (validation, browser evidence, reviews), `background-reviews.md`, `git-delivery.md`, `model-routing.md`, `learning.md`, `security.md`, `dashboard.md` (observation triage), `taste.md` and `taste/frontend.md`.
