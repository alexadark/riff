---
name: quick
description: Make a small, bounded change with RIFF checks but no roadmap phase. Use when the user invokes this skill by name or asks for a quick fix that leaves the roadmap unchanged.
---

# Run a quick RIFF change

Read `operating-contract.md` first; it defines `riff` and the shared rules. The CLI records nothing for a quick change apart from the Git hooks, so these checks rest on you.

## Goal

Make one bounded change that leaves the product roadmap unchanged, on its own branch, in one atomic commit.

## Done when

- The changed behavior works and was checked once.
- A change that touches a sensitive boundary (authentication, access, customer data, payments, migrations, public APIs) was reviewed with `riff review run --type functional --quick`, plus `--type security`, and its HIGH or CRITICAL findings fixed before committing. Other quick changes need no external review: check them yourself.
- Observations from the change are triaged (`dashboard.md`, "End-of-work observation triage").
- The change is one atomic commit on its branch. Publication and merge follow `git-delivery.md`; otherwise the result stays local.

## Verify

- Check only the changed behavior and its regression boundary, and report the real output. Follow `taste/testing.md`: run the related tests, add a test only for costly behavior or a bug already seen.
- For a changed user journey, follow the browser evidence of `evidence.md` and generate the HTML report with `riff report --evidence FILE`.

## How to work

1. Establish or reconcile the change's scoped branch.
2. Read the project taste and only the relevant topics and lessons. For UI work, apply the design skills listed in the frontend taste. Read the security reference for a sensitive boundary.
3. Work as a single writer: inspect the affected boundary, implement, verify, review, commit. Let the Git hooks record the commit.
4. Merge a proven reusable lesson into taste, in proportion to the change. An error seen twice needs a check, recorded with `riff lesson record` (`learning.md`).
5. If the scope grows or a product decision appears, stop and recommend the `add-phase` skill.

A request for model advice alone stops before implementation (`model-routing.md`). Report as the operating contract says, with the PR URL or local-only status.

## References

Under `.riff-cli/references/`: `operating-contract.md`, `git-delivery.md`, `evidence.md` (browser evidence and reports), `learning.md`, `security.md`, `dashboard.md` (observation triage), `model-routing.md`, `taste.md` and `taste/frontend.md`.
