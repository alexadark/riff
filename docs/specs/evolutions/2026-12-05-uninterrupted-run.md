# Evolution: the uninterrupted run (version 2)

Planned on 2026-12-05 from two source plans in French, kept on the owner's machine and not in the repository: `docs/plans/2026-11-28-run-sans-interruption.md` (the worksites) and `docs/plans/2026-12-05-revue-et-decisions.md` (measures, decisions and additions; it wins where the two differ). This file is the change analysis: what is true today, what changes, which phase carries it, and what existing users keep.

## Who is affected and what problem they have

The owner of a project plans carefully, launches a wave, and is then called back many times: for a permission, a missing access, a check that needs production, a review that failed. The agent that drives the wave follows a loop written in prose, so two runs from the same state don't take the same steps.

## Evidence

From the event logs of four projects, read on 2026-11-28:

| Measure | Figure |
| --- | --- |
| Phase stops (`phase_blocked`, `phase_parked`, `phase_awaiting_human`) | 42 |
| Waiting for a permission or a human gesture | 13 |
| Missing credentials or access | 12 |
| Check in production or at a third party | 11 |
| Failed validation or review | 5 |
| Destructive target not identified | 1 |

36 of the 42 stops came from outside and were predictable at planning time.

From 210 reviews on one project, 2026-11-27 to 2026-12-04 (scripts in `docs/plans/2026-12-05-mesures-reviews/`):

- Dossier: 63 reviews for 61 versions of the dossier, 27 failed. Each edit started a full review.
- Phases: 142 reviews; 29 of them repeated a passing review because the tree had changed (median diff 69 lines).
- One reviewer had a median of 11 to 14 minutes and 8 timeouts, each of which delayed the next reviewer in the list.
- On the only tree judged by two models, one passed it and the other found a HIGH.
- Receipts name a side model: the bridge takes the first key of the usage report (`riff/lib/review-bridge.mjs:136`). Checked with a real call.

Read in the code on 2026-12-05:

- The review gate accepts any file that declares itself produced by `riff review run`.
- The post-edit hook gives up when the lock is held, and the lock is held during a whole `wave validate --run`.
- The lock file is created empty and then filled; the lock makes two attempts without waiting.
- The turn-end hook only logs. It can't keep the agent going.
- `riff next` exits with "intentionally deferred".
- `riff/bin/riff.mjs` is 3,237 lines and runs its dispatcher at import, so nothing in it can be tested alone.
- Host names are written across that file (hook registration, doctor, links); only one host has generated worker agents.
- The dashboard server binds without a host name and its write routes don't check the origin.

Inference, not measured: the gain of background reviews is about two minutes per review with the current fast reviewer.

## From worksites to phases

The source plan has nine worksites; the review of 2026-12-05 reordered them and added review fixes. Order kept: put the repository in order, review and prompt fixes, measures, run contract and two acceptance levels, gates, pilot, texts, install and rename. One change agreed during the interview: the mechanical split of the CLI comes first (DEC-002), so that phases can run side by side.

| Source | Phase |
| --- | --- |
| Step 1 of the review: repository in order | Done on 2026-12-05 outside the roadmap (DEC-017): P-001 to P-003 recorded through retroactive gates, one branch merged through its gate, one archived as a tag, leftover worktrees removed |
| Worksite 9, split of the CLI | P-004 |
| Addition "model independence", host fixtures | P-005 |
| Owner request of 2026-12-05: automatic worktree cleanup | P-006 |
| Addition "one verdict per `done_when`", severity examples | P-007 |
| Additions "reviewer skipped after timeout", "budget per reviewer", "prompt fingerprint, real model, version"; decision 5 | P-008 |
| Addition "review of the diff only", "receipt kept when only planning documents moved" | P-009 |
| Addition "one dossier review per session, HIGH limited to the next ready phases" | P-010 |
| Question "calibration with planted bugs" | P-011 |
| Worksite 2, measures | P-012 |
| Worksite 4, run contract | P-013 |
| Worksite 5, two acceptance levels | P-014 |
| Addition "verify lines are commands, test seen failing first" | P-015 |
| Worksite 3, reliable gates; the "receipt valid for this tree" function of worksite 9 | P-016 |
| Worksite 6, state machine and next action | P-017 |
| Worksite 6, set aside and single report; addition "best attempt" | P-018 |
| Worksite 6, turn-end hook | P-019 |
| Worksite 6, routing table and generated agents; addition "generated brief" | P-020 |
| Worksite 6, resume after a cut | P-021 |
| Worksite 7, reviews off the critical path | P-022 |
| Worksite 8, texts | P-023 |
| Worksite 9, dashboard | P-024 |
| Worksite 1 as redefined by decisions 2 and 3: numbered neutral install, rename | P-025 |
| Target of the plan, proven as a whole; "each phase must pass on a second host" | P-026 |
| Corrections from the delivery review of the whole version (2026-12-06): work of a phase set aside; four seams of the pilot and the run state | P-027, P-028 |

P-001 to P-003 are completed and untouched. No existing phase was revised, replaced or removed.

### Open proposals of the improvement inbox

| Proposal | Phase |
| --- | --- |
| A declared external reviewer route | P-008 |
| Receipts name the wrong reviewer model (two entries) | P-008 |
| Planning edits force a new validation | P-009 |
| Dossier review convergence | P-010 |
| `blocking_edges` with a colon is stored as an object | P-015 |
| Order of commands for `--accept-risks` | P-018 |
| Reviews and validations survive a host restart | P-021 |
| Alert when another session holds the active phase | P-021 |
| Record a phase that was merged outside a wave | Not planned; stays in the inbox |
| A linked `node_modules` folder fails the fresh-clone eval test | Not planned; stays in the inbox |

Findings of the retroactive reviews: the two MEDIUM findings on project guardrails are in P-015 (lines 4 and 5 of its `done_when`). The MEDIUM on portable evals (no recorded real quick comparison) stays a residual risk of P-003. A LOW on the error ladder (a copied lesson block skips its proof, `riff/lib/lessons.mjs:151`) isn't planned; it fits the quick skill.

## What existing users keep

- A project without a run contract, without `verify_later`, without `reviewers.roles` behaves as before. Each phase has a regression line for it.
- Receipts and artifacts recorded before version 2 stay valid.
- `wave review`, `wave park`, `--accept-risks` and the round limit of two keep working. `riff next` is added; the wave subcommands stay.
- The format of `ROADMAP.yaml` and of the state file stays readable by this version; new keys are added lazily.
- What changes for them: the default reviewer list loses one entry (DEC-012); a review fallback written by hand is refused for new artifacts (P-016), replaced by declared routes; verify lines that are commands are run by RIFF and must have been seen failing (P-015), with an escape for suites that were already green; projects move to the numbered copy by one explicit command (P-025).

No data is changed in place by this version. `riff relink` rewrites links and names in projects, keeps a backup and never edits state content.

## Text contradictions to settle (P-023)

The inventory was read in the skills and references on 2026-12-05. P-023 leaves one statement for each, in one file.

| ID | Contradiction | Statement to keep |
| --- | --- | --- |
| C-01 | The default reviewer differs between the code, the evidence reference, the routing reference and the catalog notes. | The catalog file is the only place that names reviewers; texts say "the configured reviewer of the role". |
| C-02 | The wave skill says the functional review is recorded by `riff wave review` in one place and comes from `riff review run` in another. | `riff review run` produces the review; the record command it prints records it. |
| C-03 | "Never stop" in loop mode against parking at the round limit; no text says whether a parked phase stops the wave. | A stuck phase is set aside; the run stops only when nothing is ready (P-018). |
| C-04 | `awaiting_human` is a listed state with no trigger, and two skills forbid creating it. | It remains only as a legacy state that is read, never created. |
| C-05 | A security finding "does not park the phase by itself" against "destructive changes and high-confidence secrets block and park". | One rule in the security reference, with the two cases named. |
| C-06 | The operating contract says the start skill installs RIFF and also that plumbing changes only through onboard. | Start installs in a new project; onboard owns plumbing in an existing one. |
| C-07 | The review output schema requires `summary`; the artifact example in the evidence reference has none. | The example follows the schema. |
| C-08 | Browser evidence: "desktop and narrow widths" against "a headless render at narrow width is allowed". | One rule in the evidence reference. |
| C-09 | Read-only work is mapped to different profiles in two lines of the routing reference and in the catalog. | Roles in texts; the mapping in the catalog (P-020). |
| C-10 | One reviewer has two identities (two providers) between the catalog and the bridge. | Gone with DEC-012. |
| C-11 | The wave skill says `EXPLAIN-POST.simple.md`; start and evolve say `EXPLAIN.simple.md`. | `EXPLAIN.simple.md` before the work; the post file is optional and named once in the dashboard reference. |
| C-12 | Expert findings "never block delivery" against "pending HIGH or CRITICAL observations still block". | One rule that names the two categories. |
| C-13 | "RIFF never switches the primary model" against advice to raise the session's effort. | Advice is advice; RIFF doesn't switch. |
| C-14 | Retry budget: "one targeted correction and one repeat" against two failed rounds per type. | Two failed rounds per review type. |
| C-15 | CRITICAL is defined differently in the shared prompt and the security reference. | The definition with examples from P-007. |
| C-16 | One manifest says the plugin is for one host, the other for another; one skill exists for one host only. | Manifests are pointers (P-025); the host-only skill says so in its description. |

Duplicated text to remove: the opening line that defines `riff`, the "without RIFF state" sentence, the "hook blocks" sentence, the references header, the "only a blocker kind stops the work" sentence, the autonomy sentence of the interviews, the delivery policy line, the model advice line, "never relaunch your own host", "never background a review" (which P-022 changes anyway), and the degraded mode line. Each appears in two to eight skills today.

## Build instructions for this version

These apply to the wave that builds version 2 in this repository. They aren't product rules, and model names appear here only (DEC-019).

1. Reviewers (DEC-011). Functional reviews and the dossier review: Opus 5.5 at high effort, already set in this repository's configuration. Security reviews of P-013, P-016, P-022 and P-024, and the delivery review: Sol. That is five planned for a maximum of six; the sixth is a reserve for one recheck. This paragraph is the announcement: the build doesn't pause before each one. Sol runs on a flat plan with a small quota. When it is unavailable, out of quota or over its budget, the review goes to the first reviewer and the build continues. No sensitive phase starts before P-008, so once P-008 is delivered the driver sets `reviewers.roles` in this repository's configuration (security and delivery: Sol, then Opus 5.5 high; functional and discovery: Opus 5.5 high) and `reviewers.budget` (six for Sol, counted since 2026-12-05). That is why the sensitive phases depend on P-008.
2. Workers: Opus 5.5 medium; high effort for P-016, P-017, P-018 and P-021. Reading: Haiku 5.5 medium.
3. Batches: P-004 runs alone (it owns everything). After it, the roadmap allows several phases at once; keep batches to four phases at most until P-009 is delivered, because every integration changes the tree and today that repeats a full review.
4. The build should run to its end without waiting for the owner (DEC-021). This repository runs RIFF from its own checkout, so each delivered phase changes the rules for the next ones: from P-018 on a stuck phase is set aside by code, and from P-019 on the turn-end hook keeps the agent going. Until then the driver follows these rules by hand:
   - A phase that can't advance is parked with its reason and the driver goes on with every other ready phase. It never waits for an answer.
   - At the review round limit, when no CRITICAL finding and no HIGH finding of a security review remains, the driver keeps the candidate with the fewest blocking findings, records each remaining finding with `riff wave risk`, and completes the phase with `--accept-risks --reason "owner standing instruction of 2026-12-05, DEC-004 and DEC-021"`. The owner gave that instruction in advance for this build. Each such phase is a question in the final report. With a CRITICAL or a security HIGH left, the phase is parked.
   - The two checks that call real models never stop a phase: see the risks file. The calibration of P-011 runs as soon as it is ready; the real run of P-026 on the second host comes last and stays in the deferred queue if the quota is gone.
   - P-026 runs the real run before `wave complete`. When it passes, the driver closes the entry that completion opens with `riff deferred resolve ID --evidence <log> --status pass` and writes the result in the support matrix. When it can't run, the entry stays open: the build still ends with every phase completed and the delivery review done, `riff finish --check` is refused on that one entry, and the final report lists it as the owner's step.
   - P-025's owner-machine steps aren't run by the wave; they are one command in the final report.
   - What still stops the build: a failed validation that the retry budget didn't fix on a phase everything depends on (P-004 first), and the usage limit of the main host. After a usage limit, launching the wave again resumes it.
5. `validation.runTimeoutSeconds` is 300 in this repository's configuration: `npm test` takes about 66 seconds.
6. The owner's personal assistant agents aren't used as workers or reviewers.
7. The delivery review of the whole version runs after P-026 is completed, as part of `riff finish`; it isn't a criterion of a phase.
8. A phase stages only files under its `owns` that it created or changed. Untracked files that were there before (handoffs, local plans) are never staged, including by P-025, which owns the whole tree.
9. A phase doesn't edit the dossier (`PROJECT.md`, `taste.md`, `docs/specs`, `docs/diagrams`): a change there makes the dossier review stale and stops the next activation. A needed change to the plan is a finding for the final report, or an evolve session.

## Operating notes for rare cases

- A phase finds that the layout of `docs/specs/architecture.md` doesn't fit: it follows the layout anyway when it can, records the mismatch as a decision with `riff wave decision`, and the texts phase or a later evolve settles it.
- A phase needs a file outside its `owns`: it doesn't edit it. It records a blocker with the file and the criterion; the roadmap is corrected through evolve (the file joins the `owns` list) and the phase is picked up again. A reviewer of a batch only sees the diff under `owns`, so an edit outside it would go unreviewed.
- The neutrality count of P-005 goes up because a later phase moved code: the phase lowers the count by moving the name into the catalog or a host file. Raising the baseline isn't allowed. A count that goes down needs no action: only P-023 rewrites the baseline. Until then a removed name could come back without failing the test. Each phase report includes the list the neutrality test prints of files whose baseline can be lowered, and the reviewer of P-023 checks that no file ends above the lowest count seen in those reports.
- Host stand-ins and the neutrality test come from P-005: the pilot phases and the texts phase depend on it for that reason.
