---
name: wave
description: Build or resume RIFF roadmap phases until each is verified and committed. Use when the user invokes this skill by name, names a RIFF phase or asks to continue the build.
---

# Run a RIFF wave

`riff` means `node .riff-cli/bin/riff.mjs`. The CLI decides the order of the steps and enforces executed validation, review receipts, retries and completion; when it refuses a step, its message names what is missing. Without RIFF state, stop with one sentence naming the missing state and the next step (operating contract, "Without RIFF state"); as a subagent, hand state commands back to the main agent.

## Goal

Deliver the selected phase as a complete outcome a user can demonstrate, then continue with the next ready phase until the roadmap is done or a recorded blocker stops the wave.

## The loop

Call `riff next --json`, do the action it returns, and call it again. Repeat until it returns `final-report` or `stop`. Each action carries its phase, the `riff` command to run as given (or `null` when you act yourself), and a reason; `.riff-cli/references/pilot.md` says what to do for each action. Never run a step it didn't name and never skip one. A `stop` names what is missing: report it, don't work around it. `riff next` writes nothing; the command it names does the writing.

The sections below are what the CLI can't decide: how to build, verify and report.

## Done when, for each phase

- Every `done_when` item from `riff wave context` is true in the running product. If the phase has none, derive them from `outcome` and `demo` and state them in the checkpoint.
- `riff wave validate --run` passed on the staged candidate, and `riff wave review` recorded a passing functional review on that same candidate, plus security for a sensitive phase.
- The reviewed tree is committed, `riff wave complete <phase> --commit HEAD` succeeded and a short `EXPLAIN-POST.simple.md` is written.

On the last phase of the version, before completing it, record one improvement pass with `riff improve record`: zero to three proposals for the project or RIFF, drawn from the whole version; `wave complete` refuses the last phase without it. After the last phase, the connected journeys of the whole version are verified, a delivery review from `riff review run --type delivery` is recorded with `riff finish --review FILE`, and `riff finish --check` passes. Fix in-scope defects through an explicit correction phase.

## Verify

- Run each `verify` item. Size the tests to the change under `references/taste/testing.md`: at most five new tests per phase, only for costly behavior or a bug already seen, prune low-value tests in touched files, run related tests while building and the full suite once on the final candidate. Reuse checks that already passed on the same candidate.
- The `validate` action runs the phase's verify commands (`riff wave validate <phase> --run`); a check that isn't a verify line is passed as a JSON argv with `--command '["npm","test"]'` (no shell). It must finish within 60 seconds unless `--timeout-seconds` or `validation.runTimeoutSeconds` raises the limit. It also runs every guardrail of `guardrails.json` (the project's lint, type and test commands) and fails on any new finding they report, whatever command you picked; fix the code, never the list.
- For UI work, exercise the journey in a real browser at desktop and narrow widths and attach screenshots to the verification manifest. A build, a DOM snapshot or an HTTP 200 doesn't prove a screen works.
- Verify the assembled result, not only subagent outputs.
- Reviews come from `riff review run`, which the `review` action names: it runs the configured reviewer (another model family when available) read-only on the frozen candidate and writes the artifact; record each with the command it prints. For a sensitive phase it asks for both types in one call, and for a phase batch it reviews every phase at once. The CLI runs them in parallel, bounds each with `--timeout-minutes` (default 25) and returns when all are done. Never background a review and poll for it, and never wait on `pgrep -f` or `ps | grep` (they match the waiting shell itself); see `operating-contract.md`. Reviews check product criteria, regressions, reuse, design fidelity and observations. Only if the bridge reports that no reviewer could run, use a fresh native subagent that didn't write the code, say so in the summary, and give its artifact `"reviewedBy": "native-subagent"` with a `"fallbackReason"`.
- Record each tradeoff with `riff wave decision <phase> --note ...` when you make it; reviewers receive these decisions. Only HIGH and CRITICAL findings block. Fix them; record a MEDIUM or lower finding you choose not to fix with `riff wave risk` instead of starting another round. From the 2nd round the reviewer only re-checks the earlier findings and the change since. After 2 failed rounds of one type, `riff next` returns `set-aside`: record what is left with `riff wave risk` first, then run the park command it names, and leave the phase to the owner (see `evidence.md`). Never resume such a phase yourself. The owner either resumes it for one more round or stops the rounds; only on that explicit instruction run `riff wave complete <phase> --commit HEAD --accept-risks --reason "<owner decision, quoted>"`, which completes it with the recorded residual risks so dependent phases can start. Never use `--accept-risks` on your own, in `loop` mode included.
- A security finding does not park the phase by itself: correct it and review again, within the same round limit. Defer to `expert_review` only what needs a human security expert's judgment rather than a code fix; apply and document the most conservative interim decision; those findings never block delivery and `riff finish --check` lists them for the final report.

## How to work

1. Follow the loop above. Read `riff wave context` for the phase the action names. When `riff next` activates several phases, they form one batch: follow the operating contract, one subagent per phase in its own worktree, one shared candidate. On resume, check the checkpoint against current files and keep uncommitted work.
2. Establish the evolution's integration branch before building.
3. Read only what the phase needs: its stories, criteria and contracts linked from `PROJECT.md`, the project taste and relevant topics, applicable lessons, and the security reference for a sensitive phase. Finish missing planning or design before building.
4. For a `build` or `fix` action, build the whole vertical outcome. Reuse existing components and services and keep behavior outside the phase intact. Delegate where it pays, per `references/model-routing.md`: explore separate modules in parallel on read-only subagents, settle shared contracts yourself, then hand each independent, sizeable package to its own subagent, all launched in one message so they run at once. Keep dependent steps and small changes yourself. Concurrent writers use separate worktrees and commit on their own branches; you merge them, own RIFF state and verify the assembled result. Subagents hand state commands back to you (see the operating contract).
5. Before freezing the candidate, merge proven lessons into taste (an error seen twice needs a check, `learning.md`) and fix pending HIGH or CRITICAL observations; they block completion. Lower ones stay listed in the dashboard.
6. After each `complete` action, write the short `EXPLAIN-POST.simple.md`. Run `riff wave checkpoint <phase> --summary ... --next ...` only when you stop before completion.
7. Open or update the draft PR only when publication is authorized; otherwise continue locally. Merge and deployment follow the project's delivery policy (`riff delivery`, described in `references/git-delivery.md`): with `merge: standing`, once final gates and required GitHub checks pass, merge into the target base and report the deployment it triggers; a separate production deployment step follows `deploy`.

In `loop` mode, never stop for a product or technical decision or to ask for a test: take the smallest reversible option, record the assumption and continue. Stop only on a `stop` action or with a CLI blocker kind. In `guided` mode, pause between phases. Model advice (`riff model-advice`) runs only on an explicit request; a request for advice alone stops before any phase work.

Never relaunch your own host to do the work, create a scheduler, or publish GitHub issues without the `issue` skill.

Report the outcome, commit, checks, PR URL or local-only status, and any real blocker.

On `final-report`, run its command, then write the final report. End every wave, checkpoint and final report with a TL;DR, without being asked:
- What was done, in two or three plain sentences a non-developer understands. No phase IDs, observation IDs, receipts, candidate hashes or RIFF terms.
- One recommendation: the next thing worth doing and why.
- What the owner must do personally, as concrete actions (who to contact, what to click or test, what to decide, by when if it matters), or "Nothing for you right now." Leave out anything the agent can do itself.

## References

Start with `pilot.md` (the actions of `riff next`) and the summary at the top of `operating-contract.md`; open the other files only at the step that needs them (`evidence.md` at validation and review, `git-delivery.md` at publication). Under `.riff-cli/references/`: `pilot.md`, `operating-contract.md` (states, modes, blocker kinds, delegation, worktrees, recovery, whole-version verification), `evidence.md` (validation, browser evidence, review artifacts), `git-delivery.md`, `model-routing.md` (subagent table), `learning.md` (lessons and improvement proposals), `dashboard.md` (observation triage), `taste.md` and `taste/frontend.md`.
