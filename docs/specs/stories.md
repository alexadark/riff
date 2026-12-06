# Stories, criteria and journeys

Acceptance criteria are the `done_when` lines of the phases in `ROADMAP.yaml`. A criterion ID is `AC-<phase number>-<line number>`: `AC-013-4` is the fourth `done_when` line of P-013. The roadmap is the only place where the text of a criterion lives, so it can't drift between two files. Each phase lists its stories in its `stories` field.

## Stories

| ID | Story | Phases | Criteria |
| --- | --- | --- | --- |
| S-001 | As the owner, I want a launched wave to reach its final report without asking me anything, so that I can leave while it builds. | P-013, P-014, P-017, P-018, P-019, P-026, P-027, P-028 | AC-013-4, AC-014-2, AC-014-3, AC-017-2, AC-017-7, AC-018-1, AC-018-2, AC-018-6, AC-019-1, AC-026-1, AC-027-1, AC-027-5, AC-028-1, AC-028-3 |
| S-002 | As the owner, I want to know before launch every access, permission and human gesture the build needs, so that nothing predictable stops it. | P-013, P-014 | AC-013-1, AC-013-2, AC-013-5, AC-013-7, AC-014-5 |
| S-003 | As the owner, I want a run that was cut (closed laptop, host crash, quota) to pick up at the exact step, so that no finished work is redone and no phase is driven twice. | P-021 | AC-021-1 to AC-021-5 |
| S-004 | As the owner, I want figures for each run (questions, stops by cause, waiting, review cost), so that I can tell whether a change to RIFF helped. | P-012, P-026 | AC-012-1 to AC-012-6, AC-026-1 |
| S-005 | As the owner, I want a passing review to mean that each acceptance line was checked by a reviewer RIFF really called, so that I can trust it without reading the code. | P-007, P-011, P-016 | AC-007-1 to AC-007-3, AC-011-4, AC-016-1, AC-016-2, AC-016-6 |
| S-006 | As the owner, I want reviews to cost time and budget in proportion to what changed, so that the run doesn't wait on them. | P-008, P-009, P-010, P-022, P-028 | AC-008-5, AC-008-6, AC-009-1 to AC-009-3, AC-010-1, AC-010-3, AC-022-2, AC-022-7, AC-028-2, AC-028-4 |
| S-007 | As the maintainer, I want each concern of RIFF in its own module and each verify line to be a command, so that several phases change RIFF at once and a check that can't fail is noticed. | P-004, P-015 | AC-004-1 to AC-004-6, AC-015-1, AC-015-2 |
| S-008 | As a user of another host or another model, I want RIFF to work the same, so that it doesn't depend on one vendor. | P-005, P-008, P-020, P-026 | AC-005-1 to AC-005-3, AC-008-2, AC-020-1, AC-020-2, AC-026-2 to AC-026-4 |
| S-009 | As the owner of projects in progress, I want them to use a numbered copy of RIFF under one name, so that editing the framework doesn't break them and moving them is one command. | P-025 | AC-025-1 to AC-025-8 |
| S-010 | As the owner, I want finished worktrees and merged branches removed without being asked, so that nothing piles up. | P-006 | AC-006-1 to AC-006-6 |
| S-011 | As an agent reading a skill, I want each rule stated once and no contradiction, so that I apply it the same way every time. | P-023 | AC-023-1 to AC-023-6 |
| S-012 | As the owner, I want the dashboard to answer only its own page on my machine, so that another site or another machine can't write to my projects. | P-024 | AC-024-1 to AC-024-4 |

Behaviors that every story keeps, checked by the regression lines of the phases: a project without the new files behaves as today (AC-013-1, AC-014-6, AC-008-1, AC-022-1), receipts recorded before this version stay valid (AC-007-5, AC-016-2), and the owner-only acceptance of residual risks keeps working (AC-018-4).

## Journeys

### J-001 Plan and launch (S-002, S-006)

1. The owner runs the start or evolve skill. The agent interviews them, writes the dossier and the roadmap.
2. The start skill builds the run contract: accesses per phase, permission questions asked once, the policy when a review doesn't converge, human gestures.
3. `riff preflight` tests every access. Missing ones are listed with their identifier; the owner provides them.
4. One dossier review runs at the end of the session. It blocks only on what the next ready phases need.
5. The owner invokes the wave skill.

Error and recovery: an invalid run contract is refused with the field at fault. A missing access refuses the first activation with the same list as preflight.

### J-002 A run without a question (S-001, S-005, S-006)

1. The agent calls `riff next`, does the returned action, and repeats.
2. For each phase: activation, verify lines seen failing, generated brief to a worker, validation, review, commit, completion, worktree sweep.
3. A check that needs production becomes a deferred entry; the next phase starts.
4. A phase that waits for a third party is set aside with its dependents; the other phases continue.
5. A review that fails twice: the best attempt is kept, one question goes to the final report.
6. When the turn ends while an action remains, the turn-end hook tells the agent to continue.
7. `riff finish` writes one final report.

Empty state: a roadmap with no ready phase gives `final-report` or `stop` with the reason. Error state: a state the table doesn't cover gives `stop`, never a guess.

### J-003 A cut and a resume (S-003)

1. The host dies during a validation or a review. The job goes on, detached.
2. A new session calls `riff next`. It finds the finished job, records its result, and continues at the next step.
3. If the first session is still alive, the second is told who drives the run and doesn't drive it.

### J-004 The end of a run (S-001, S-004)

1. The final report lists: phases completed, phases accepted as best attempt with their question, phases set aside with the cause and what is needed, the deferred queue, the human gestures, and the figures of the run.
2. The owner answers the questions, makes the gestures, resolves the deferred entries with their proof.
3. `riff finish --check` passes when the queue is empty and every delivered tree has its receipts.

### J-005 Move existing projects (S-009)

1. `riff install` puts the version in the neutral folder.
2. `riff relink --dry-run` lists what would change in each project; `--apply` does it and keeps a backup.
3. `riff relink --machine --dry-run` prints the steps on the owner's machine (rename folders and the hosted repository). The owner runs them.

A project in the middle of a phase is refused; a project of the original framework is left untouched.

## Privacy, permissions and audit

- The value of a credential is never printed, logged or written to an event (AC-013-3).
- A destructive operation can't be granted in advance (AC-013-5).
- Every decision RIFF takes alone during a run (set aside, best attempt, skipped reviewer, deferred check) is an event in `events.ndjson` and a line of the final report (AC-018-6, AC-008-5, AC-014-2).
