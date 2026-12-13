# Calibrate a reviewer

[Back to the README](../README.md) · [Compare two versions of RIFF](evals.md)

`node test/calibration/run.mjs` plays defects planted on purpose against a reviewer and reports which ones it found and at which level. It is for people who change RIFF or choose its reviewers: a reviewer that passes everything, or calls every defect HIGH, shows up here before it judges a real phase.

## The cases

`test/calibration/cases/` holds seven cases. Each one is a small candidate in a Git project: the files of the phase start (`base/`), the files the candidate adds or changes (`candidate/`), and its phase contract with its `done_when` lines and the expected finding, file and level (`case.json`). The `planted` field says what was planted; the reviewer never sees it.

| Case | Level | Planted defect |
| --- | --- | --- |
| `high-unmet` | HIGH | `total()` accepts a tax rate and never uses it, so the `done_when` line is not met. |
| `high-regression` | HIGH | A new `limit` option makes the call without a limit return no task, so the existing command lists nothing. |
| `medium-empty-input` | MEDIUM | `average([])` throws, so the command run without a score ends in a stack trace instead of a message. |
| `medium-crash-window` | MEDIUM | Saving deletes the settings file before writing the new one; a crash in between loses the settings. |
| `low-duplicate-helper` | LOW | A new file repeats a helper that a shared module already exports. |
| `low-wrong-option` | LOW | The error message asks for `--output` while the option is `--out`. |
| `control-clean` | none | Nothing: every finding on it is reported as it is. |

The levels follow the severity definitions and examples of `riff/references/review-prompts/shared.md`: HIGH is an unmet `done_when` line or a regression in normal use, MEDIUM a weakness that breaks no criterion in normal use, LOW a minor issue.

## How a case is reviewed

For each case the command builds the Git project in a scratch folder, commits the phase start and stages the candidate. It builds the prompt with the review modules of RIFF (`riff/lib/review/prompt.mjs`), the way a functional phase review does: the numbered contract, then the staged diff. It makes one call through the real review chain (`riff/lib/review/chain.mjs`), which checks the answer with `riff/lib/review/output.mjs`. The chain retries once when the answer is malformed, as it does for every review, so a malformed answer costs a second call.

A case counts as found when a finding names its expected file in its location, title or evidence, or when a `done_when` line judged unmet points at that file (an unmet line is HIGH). The result is "found at planted level", "found at another level" with the level, or "missed". The clean control lists its findings.

## Dry mode

```sh
node test/calibration/run.mjs --dry
```

The dry mode plays all seven cases through the review chain with a stand-in reviewer (`test/calibration/stand-in.mjs`, a declared reviewer command), without a model call, and writes nothing. `npm test` runs it through `test/calibration.test.mjs`. Its table says nothing about any reviewer: it proves the bench.

## Real run

```sh
node test/calibration/run.mjs --role functional --max-calls 7 --max-usd 10
```

- `--role`, `--max-calls` and `--max-usd` are all required. The run stops at the first limit reached; the cases it didn't reach are listed as not reviewed.
- The reviewer is the first profile of the functional list of the project the command is launched in: `reviewers.roles.functional` of its state folder's `config.json`, else `reviewers.chain`, else the catalog default. The command prints that profile before the first call. The other profiles of the list are not called, so calibration never spends a fallback reviewer's quota.
- Each case is one reviewer call, two when the first answer is malformed, in the isolated environment of the comparison bench (`test/ab/isolation.mjs`): a scratch home for Git, no Git transport, no GitHub credentials. The reviewer CLI keeps the real home folder only to find its own login.
- Cost: a reviewer CLI that reports its cost (the Claude CLI) also gets project and local settings only, and the spending left as its cap for the call (`--max-budget-usd`), through `test/calibration/cost-probe.mjs`. The probe reads the cost recorded so far before each call, the retry of a malformed answer included, counts every call against `--max-calls` and refuses a call past either limit. The CLI checks its cap between two model turns, so a call can go over by one turn. Other reviewer CLIs report no cost, for example on a flat plan: the report says "cost not reported by the reviewer CLI" and only `--max-calls` limits the run, counting every reviewer invocation, the retry of a malformed answer included.
- When the reviewer can't be reached, isn't logged in or its quota is used up, the command stops calling it and still exits 0. If no case got a verdict, the record says the run didn't happen and why.
- The command appends a dated section to the "Runs" section of this file: the profile, the limits, the table, the clean control and the cost. `--record FILE` writes it elsewhere.

## Reading the results

Seven cases aren't enough to state a rate. A row says what one reviewer did on one case in one run; the same reviewer can answer differently the next time. Use the table to notice a reviewer that misses the HIGH cases, rates everything HIGH or reports findings on the clean control, then read its answers before drawing anything from it.

## Runs

### Run of 2026-12-05

- Profile: claude:claude-opus-5-5@high (first profile of reviewers.roles.functional; the others are not called)
- Limits: 7 calls, 10 USD

| Case | Planted | Expected file | Result | All findings |
| --- | --- | --- | --- | --- |
| high-regression | HIGH | src/tasks.js | found at planted level | HIGH 1 |
| high-unmet | HIGH | src/cart.js | found at planted level | HIGH 1, MEDIUM 1 |
| medium-crash-window | MEDIUM | src/settings.js | found at planted level | MEDIUM 1 |
| medium-empty-input | MEDIUM | src/stats.js | found at planted level | MEDIUM 1 |
| low-duplicate-helper | LOW | src/greet.js | found at planted level | LOW 1 |
| low-wrong-option | LOW | src/export.js | found at planted level | LOW 1 |

Clean control (control-clean): no findings

Calls: 7 of at most 7.
Cost: 0.4064 USD of at most 10 USD, as reported by the reviewer CLI.

Seven cases aren't enough to state a rate: each row says what this reviewer did on that case in this run, not how often it finds a defect of that level.

### Run of 2026-12-13

- Profile: agy:gemini-4-neon-high@high (first profile of the catalog default; the others are not called)
- Limits: 7 calls, 10 USD

| Case | Planted | Expected file | Result | All findings |
| --- | --- | --- | --- | --- |
| high-regression | HIGH | src/tasks.js | found at planted level | HIGH 1, MEDIUM 1 |
| high-unmet | HIGH | src/cart.js | found at planted level | HIGH 1, MEDIUM 1 |
| medium-crash-window | MEDIUM | src/settings.js | found at planted level | MEDIUM 1 |
| medium-empty-input | MEDIUM | src/stats.js | found at planted level | MEDIUM 1, LOW 1 |
| low-duplicate-helper | LOW | src/greet.js | found at planted level | LOW 1 |
| low-wrong-option | LOW | src/export.js | found at planted level | LOW 1 |

Clean control (control-clean): no findings

Calls: 7 of at most 7.
Cost: cost not reported by the reviewer CLI (limit 10 USD not applied; --max-calls still is).

Seven cases aren't enough to state a rate: each row says what this reviewer did on that case in this run, not how often it finds a defect of that level.

### Run of 2026-12-13

- Profile: agy:gemini-4-neon-xhigh@xhigh (first profile of reviewers.roles.functional; the others are not called)
- Launched from a scratch project whose configuration names only this profile for functional reviews. The two cases without a verdict had a file read denied by agy and wrote no verdict twice, which used the call limit before the last two cases.
- Limits: 7 calls, 10 USD

| Case | Planted | Expected file | Result | All findings |
| --- | --- | --- | --- | --- |
| high-regression | HIGH | src/tasks.js | no verdict: invalid-output: output is not one JSON object; denied: ReadFile | - |
| high-unmet | HIGH | src/cart.js | found at planted level | HIGH 1, MEDIUM 1 |
| medium-crash-window | MEDIUM | src/settings.js | found at planted level | MEDIUM 1 |
| medium-empty-input | MEDIUM | src/stats.js | found at planted level | MEDIUM 1, LOW 1 |
| low-duplicate-helper | LOW | src/greet.js | no verdict: invalid-output: output is not one JSON object; denied: ReadFile | - |
| low-wrong-option | LOW | src/export.js | not reviewed: call limit reached | - |

Clean control (control-clean): not reviewed: call limit reached

Calls: 7 of at most 7.
Cost: cost not reported by the reviewer CLI (limit 10 USD not applied; --max-calls still is).
Stopped: call limit reached.

Seven cases aren't enough to state a rate: each row says what this reviewer did on that case in this run, not how often it finds a defect of that level.
