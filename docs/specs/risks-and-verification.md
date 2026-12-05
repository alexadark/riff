# Risks and verification

## Risks

| ID | Risk | Where it is handled | Probe or evidence |
| --- | --- | --- | --- |
| R-001 | The split of the CLI changes behavior without anyone seeing it. | P-004 | Help text identical byte for byte, the whole existing suite, test count not lower. |
| R-002 | A gate change locks out a legitimate case (old receipts, a reviewer the bridge can't reach). | P-016 | Receipts recorded before the phase stay valid; declared routes replace the fallback (P-008 lands first). |
| R-003 | The turn-end hook holds an agent that is going in circles. | P-019 | Three refusals with no new event let the turn end and record `run_stalled`. |
| R-004 | Best attempt lets a defect through and later phases build on it. | P-018, DEC-018 | Never for a CRITICAL or a security HIGH; each accepted finding is a residual risk and a question in the final report. |
| R-005 | Background reviews deliver a tree without its review. | P-022 | `finish --check` refuses while a receipt is pending; security reviews of sensitive phases stay blocking. |
| R-006 | A permission given in advance covers more than the owner meant. | P-013, DEC-003 | Three named keys only, unknown key refused, nothing destructive; the start skill states them and the session context repeats them. |
| R-007 | A credential value leaks through preflight. | P-013 | Presence test only, command output discarded; a test plants a value and searches every output and event for it. |
| R-008 | The stand-in hosts prove the stand-ins. | P-005, P-026 | One real run on a second host, recorded in the support matrix with what stays unverified. |
| R-009 | Paid checks cost more than announced. | P-011, P-026 | Hard limits in the command (`--max-calls`, `--max-usd`), announced to the owner before the run. |
| R-010 | Moving projects to the numbered copy breaks one. | P-025 | Dry run first, backup, refusal while a phase is active, tests on three layouts; the machine-level renames are run by the owner. |
| R-011 | This version is built with the old rules, so the build itself stops for the reasons the version removes. | Build instructions | Accepted (DEC-010). The proof of the target is P-026 and the next real project. |
| R-012 | Shortened skills lose a rule that no code enforces. | P-023 | Each removed rule is named with the test or command that enforces it. |
| R-013 | A delta review misses a defect visible only in the whole. | P-009 | Size limit, full review above it; the delivery review still reads the whole version. |
| R-014 | Seven planted cases are read as a rate. | P-011 | The report says so in its own text. |

No probe was run during planning: every risk above is bounded by a test inside its phase.

## Verification strategy

- Each phase has `verify` lines that are commands. `npm test` runs every test file, so a phase's own test also guards the phases that come after.
- Tests never call a model. Reviewers and hosts are replaced by stand-in binaries selected through environment variables, as the existing suite already does.
- A phase is validated by `riff wave validate --run` on its staged tree, then reviewed by a model of another family than the builder. Sensitive phases (P-013, P-016, P-022, P-024) also get a security review.
- The whole version gets one delivery review before `riff finish --check`.

### Paid checks

Two commands in the roadmap call real models. Both need an explicit spending limit and are announced before they run.

| Phase | Command | Limit |
| --- | --- | --- |
| P-011 | `node test/calibration/run.mjs --role functional --max-calls 7 --max-usd 10` | 7 calls, 10 USD |
| P-026 | `node test/e2e/real-run.mjs --other-host --max-usd 10` | 10 USD |

Under the rules in force during the build, a `verify` line that can't be run for lack of access or budget stops its phase with the kind `credentials-or-access`. P-011 is depended on only by P-026, and nothing depends on P-026, so such a stop holds no other phase back.

### Evidence boundaries

- Executed evidence: test runs, validation receipts, `riff metrics` output on fixture logs and on this repository.
- Attestation: review artifacts. They say what a reviewer read and concluded, not that the code is correct.
- Unverified by this version: a real run of more than ten phases on a product. The twelve-phase fixture proves the mechanism; the target of zero questions is measured on the next real project with `riff metrics`.
- Mermaid syntax of the two diagrams wasn't checked by a renderer: none is installed in this repository.

## Cross-cutting requirements

| Area | Requirement | Verified by |
| --- | --- | --- |
| Security | No credential value in any output, event or artifact. | P-013 test with a planted value |
| Security | A gate accepts only an artifact whose hash RIFF recorded. | P-016 tests: hand-written, edited, other candidate |
| Security | The dashboard binds to loopback and checks the origin of writes. | P-024, one test per route |
| Privacy | RIFF stores no personal data. Metrics read local logs and send nothing. | P-012: no network call |
| Performance | Hooks answer within their existing time limits; the post-edit hook waits for the lock inside that limit. | P-016, P-019 |
| Performance | Validation of this repository takes about 66 seconds; the project sets `validation.runTimeoutSeconds` to 300. | Configuration, checked at each validation |
| Observability | Every decision RIFF takes alone is an event; `riff metrics` reads them. | P-012, P-018 |
| Recovery | Every command can be run again after a cut; a detached job is picked up. | P-021 kill-point table |
| Compatibility | A project without the new files behaves as before; old receipts stay valid. | Regression lines in P-007, P-008, P-013, P-014, P-016, P-022 |
| Accessibility | Not applicable: no screen changes in this version. | |
