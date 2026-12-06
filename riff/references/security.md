# RIFF security boundary

Load this file only for a sensitive phase, promotion, incident, or explicit security review.

Sensitive boundaries include authentication, authorization, tenant isolation, user data, secrets, payments, migrations, public APIs, callbacks, and webhooks.

Review only the changed boundary and its concrete risk. Every finding must say, in plain language:

- what could happen;
- who or what data is affected;
- the recommended correction;
- why RIFF continues or stops.

Severity levels, CRITICAL included, are defined once, with examples, in the shared review prompt (`review-prompts/shared.md`); the security prompt adds security examples and needs a reachable exposure for HIGH or CRITICAL.

## What a finding does to the phase

The two cases differ:

- A review finding, whatever its severity, doesn't park the phase by itself. Record the failed review, correct the code, stage the new candidate and review again, because the old receipt is invalid. That repeat is a recheck of the earlier findings, not a fresh audit, and the normal review round limit applies; what happens at the limit is in [review rounds](evidence.md#review-rounds-decisions-and-convergence). When a later review passes, mark the earlier finding `resolved` with `riff observations review`, naming the correction.
- A hook finding of HIGH or CRITICAL severity, a destructive migration or a high-confidence secret in an edited file, blocks the edit and parks the active phase with `validation-failure`. Remove the cause. Heuristic authentication, IDOR, input-validation, orphan-file and TODO checks only warn and create structured events for the fresh review.

## Deferring to a security expert

Defer a finding with `--status expert_review` only when no code change can settle it and it needs a human security expert's judgment: a threat model, a compliance or legal requirement, a cryptographic or infrastructure choice, a third-party configuration outside the repository. A plain code defect is always corrected, never deferred. If the same finding survives the round limit and needs expert judgment, defer it with its history instead of looping. Before deferring, apply the most conservative interim measure that keeps the MVP working (deny by default, narrower access, a safe default setting) and write in the note what you decided, why, and what the expert should check. Later reviewers are told about deferred findings. Whether they block is in the [operating contract](operating-contract.md#observations-at-completion). An expert's later decision is recorded as `resolved` or `false_positive`.

## Promotion

Promotion requires valid candidate-bound functional and, when sensitive, security receipts. Never bypass project permissions, repository rules, or external approval requirements.
