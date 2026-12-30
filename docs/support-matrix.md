# Support matrix

[Back to the README](../README.md) · [Calibrate a reviewer](calibration.md) · [Run metrics](metrics.md)

What this version of RIFF has proven on each host it integrates with, what is limited and what stays unverified. A host is an agent runtime whose sessions run RIFF: its integration lives in `riff/lib/hosts/<kind>/<host>.mjs`. The worker models of a host come from the `roles.hosts` table of `riff/references/model-profiles.json`; the reviewer models come from its `reviewers` table unless a project sets its own.

The stand-in hosts of the test suite prove the stand-ins (risk R-008). The one real run on a second host is the check that touches a real host, and it is recorded at the end of this file.

## Versions

Host versions were read from the installed binaries with `--version` on the machine that built this version, on 2026-12-05. Model versions are the catalog's (catalog version 2026-12-13.1; the default reviewers changed from `codex:gpt-6.1-sol` to Gemini 4 Neon through `agy` on 2026-12-13).

| Host | Installed version | Worker profiles (role: profile, model) | Default reviewers (all review types) |
| --- | --- | --- | --- |
| claude | 2.1.332 (Claude Code) | whole-phase: opus_5_5_medium, claude-opus-5-5; bounded-change: sonnet_5_6_medium, claude-sonnet-5-6; read: haiku_5_5_medium, claude-haiku-5-5; hard-diagnosis: opus_5_5_high, claude-opus-5-5 | agy:gemini-4-neon-high |
| codex | codex-cli 0.169.0 | whole-phase: astra_medium, gpt-6-astra; bounded-change and read: luna_high, gpt-6-luna; hard-diagnosis: astra_high, gpt-6-astra | agy:gemini-4-neon-high |

## Verified

Each line names the test that proves it. The host tests run once per host integration found under `riff/lib/hosts`, with stand-in host binaries and stand-in reviewers, so both hosts are covered the same way. The review tests run each reviewer runner against a stand-in of its CLI.

| What | Test | claude | codex |
| --- | --- | --- | --- |
| A whole twelve-phase run driven by `riff next` only: an access missing at preflight then provided, two phases built side by side, a review that fails twice and is kept as best attempt, a `verify_later` item, a background review that fails and gets its correction phase, a session killed in the middle and taken over. It ends with the final report, no stop, and zero questions in `riff metrics`. | `test/e2e/twelve-phases.test.mjs` | verified with stand-ins | verified with stand-ins |
| `riff init` installs the project for the host: hooks registered in its own configuration, pointing at the installed copy of RIFF, skills as links. | `test/host-fixtures.test.mjs` | verified with stand-ins | verified with stand-ins |
| The turn-end hook holds the driver session while the run has an action left, and lets it end after the final report. | `test/stop-hook.test.mjs`, `test/resume.test.mjs` | verified with stand-ins | verified with stand-ins |
| `riff next` returns the worker profile of the host for a build, and each host's agent files match the catalog. | `test/routing.test.mjs` | verified with stand-ins | verified with stand-ins |
| The reviewer runner of each host's CLI: its verdict becomes an artifact the record commands accept, a quota error moves to the next reviewer, and a sandbox failure is told apart from quoted text. | `test/review-run.test.mjs`, `test/review-chain.test.mjs`, `test/review-sandbox.test.mjs` | verified with a stand-in CLI | verified with a stand-in CLI |
| `node test/e2e/real-run.mjs` refuses without its limits, says when no other host is installed, can't be reached or is out of quota, and stops at `--max-usd` or `--max-calls` before the next model call. | `test/e2e/real-run.test.mjs` | verified with stand-ins | verified with stand-ins |

Real calls, outside the test suite:

- The reviewer runners of both hosts answered real reviews while this version was built: functional reviews through the claude CLI and security reviews through the codex CLI, recorded as review artifacts in the build's own state folder (not tracked in this repository).
- The calibration run of 2026-12-05 reviewed seven planted cases through the claude CLI with claude-opus-5-5 at high effort, for 0.4064 USD ([calibration](calibration.md)).
- A worker agent of the codex host started on 2026-12-06 (codex-cli 0.169.0): in a project installed with `riff init`, a non-interactive turn (`codex exec`) spawned the `luna-low` agent in two runs, one with the default feature settings and one with `multi_agent_v2` switched on, and each time the worker answered with the first sentence of its own agent file, a text the parent turn doesn't hold. In a copy of the project with the earlier layout, one link per agent file, the host refused the same request with "agent type is currently not available". The folder link `.codex/agents/riff` is what the host accepts. The task was one sentence to copy, not a build.

## Limited

- The stand-in hosts answer `--version` and log their calls; they never run an agent turn. A hook is called by running the command the host's configuration registers, with the input format the host integration declares, not by the host itself.
- The stand-in reviewers answer each numbered `done_when` line with "met" and return the findings a test plants. They prove how RIFF reads a verdict, not how a model judges.
- The real run builds its two phases with the fixture's own steps (one note file per phase, written by the script), in a project installed for the other host and run with that host's session environment. Its model calls are the reviews. No host integration of this version exposes a non-interactive agent turn, so the script can't hand the build itself to the other host's agent.
- The spending limit of the real run applies only as far as a CLI reports its cost. A CLI on a flat plan reports none: `--max-calls` (6 by default) is then the limit that holds, and the record says so. A single call can go over the limit, since it is checked between calls.
- The opencode reviewer runner exists for reviews only; it is not a host integration and is covered by stand-in tests only.

## Unverified

- A real session of either host driving a whole run of this version with `riff next`. The twelve-phase fixture proves the mechanism; a real run of more than ten phases on a product is measured on the next real project with `riff metrics`.
- Host versions other than those in the table. A host CLI that changes its hook input or its output format is caught only when a real session or a real review meets it.
- On the second host, everything the real run below doesn't cover: it passed on 2026-12-06 with real reviews, and its two phases were built by the script's own steps (see "Limited"), so an agent turn of that host building a phase stays unverified. A worker of that host starts (see "Real calls" above); what it builds wasn't measured.

## Real run on a second host

`node test/e2e/real-run.mjs --other-host --max-usd 10` builds a two-phase fixture through `riff next` on an installed host other than the one whose session runs it, with real functional and delivery reviews. It is the `verify_later` item of phase P-026: it is attempted once, and it never blocks the phase. It prints the lines below and the path of its log, which resolves the deferred entry with `riff deferred resolve ID --evidence LOG --status pass`.

<!-- real-run:start -->
- Date: 2026-12-06 (UTC)
- Host: codex (codex-cli 0.169.0), run from claude
- Worker profile on that host: astra_medium
- Reviewers: codex:gpt-6.1-sol@high, codex:gpt-6.1-sol@medium (lists: functional: codex:gpt-6.1-sol; delivery: codex:gpt-6.1-sol)
- Result: pass: final report written; 2 phases completed
- Cost: not reported by the CLI (3 model call(s) of at most 6; --max-usd 10 could not be applied)
- Log: `.riff-data/evidence/real-run-2026-12-05.log` in the checkout that built this version (the state folder isn't tracked); the deferred entry of P-026 records its SHA-256
<!-- real-run:end -->
