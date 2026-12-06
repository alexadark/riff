# Background reviews

Load this file when the run contract sets `review_mode: background`, when `riff next` answers `review-detached`, or when a phase shows a pending review or a correction phase.

## The two modes

`review_mode` in `docs/specs/run-contract.json` is `blocking` or `background`. Without the key the mode is `blocking`, and every review runs and is waited for before the commit, as it always did.

With `background`, the functional review of a phase whose validation passed starts detached. The phase is committed and completed with its review pending, and `riff next` moves to the next ready phase while the review runs.

## What stays blocking

Background applies only to the functional review of an ordinary phase. These are always reviewed blocking, in both modes:

- the security review of a sensitive phase, and the functional review that runs with it;
- a batch that mixes a phase that may run in the background with one that may not;
- the last open phase of the roadmap, since nothing else could be built while its review runs;
- a generated correction phase, so a correction never produces another correction.

Phases set aside don't count as open.

## The steps

1. The pilot answers `review-detached` with `riff review run --type functional --phase P --detach`. The command returns once each review has resolved its candidate, which is the staged tree, and made its snapshot (see below).
2. The pilot answers `commit`. The pre-commit hook lets the commit through and records the pending review in its event.
3. `riff wave complete P` marks the phase completed with `reviewPending` (the review types and the tree), and the next phase is activated.
4. When the review job ends and no phase is active, the pilot answers `record` with `riff wave complete P --review FILE`. The file must be the artifact `riff review run` recorded, for the tree in the pending mark. Only a result the phase still waits for is offered: the phase has a pending review of that type, and its pending tree is the tree the job reviewed. A result made for an earlier candidate, or for a review recorded since, is passed over on every call and never holds the run back.
5. With nothing else ready and a background review still running, the pilot answers `wait` with `riff finish --wait-reviews`. It waits without holding the lock and writes a `review_wait` event with the time it waited.

## The snapshot a detached review reads

The build commits and starts the next phase in the same checkout while a detached review runs. So the reviewer doesn't read the checkout: it reads a snapshot of its candidate, made before the command returns. The snapshot is a detached Git worktree in the system temporary folder, named `riff-review-snapshot-<process>-…`. Its HEAD is the checkout's HEAD and its index and files are the candidate tree, so Git commands answer there as in the checkout. It has its own link to the RIFF folder the project links to. The prompt, the artifact, the pending record and every state write stay in the project.

The snapshot is removed when the review ends, whatever its result. A snapshot whose review process is gone is removed by the next review that makes one, or by `riff worktree sweep`. While its review runs, the sweep, `riff doctor` and the pilot leave it alone. When the snapshot can't be made, the review doesn't run and the job ends with the reason, like a review whose reviewers couldn't run. A review the caller waits for, the delivery review and the dossier review read the checkout.

## Verdicts

A passing review writes the receipt of the committed tree, marked `background: true` with its commit, and clears the pending mark.

A failing review keeps its failed receipt and appends a correction phase to `ROADMAP.yaml`:

- a new stable ID: the next number with the same prefix and width (`p08` gives `p13` in a twelve-phase roadmap), or `ID-fix` when the IDs have no number;
- `depends_on` the reviewed phase, the same `owns` and `verify` lines;
- the blocking findings as `done_when`, or the unmet criteria, or the review summary when the review named neither;
- `generated: true` and `corrects: ID`;
- an outcome that names the tree the review read.

The phase is appended after the last one, and the existing text keeps its bytes, comments and quoting included. When the file has no block list of phases, RIFF rewrites it with the YAML library and says so in the `correction_phase_added` event (`written: rewritten`): comments may then be lost. RIFF stages the whole file when its only differences from HEAD are correction phases RIFF generated, so two reviews that fail between phases leave both corrections staged. An edit RIFF didn't make, a comment included, is never staged: with one present, the roadmap stays as it is for the owner. The pilot synchronizes the roadmap, answers `commit` for the staged roadmap before it activates any phase, and the correction phase is built like any phase.

A review job that ended without a verdict, with no job left to record, stops the pilot: a completed phase can't be reviewed again. `riff review status --phase ID` shows why it ended. The owner decides, and can add a correction phase with `generated: true` and `corrects: ID` (add-phase skill), whose completion covers the tree. Both fields are needed: the gates count only a phase that carries them.

## The dossier review

A generated correction phase doesn't make a passing dossier review stale. When RIFF appends one to a dossier whose snapshot was current, it moves the snapshot to the new digest and keeps an alias to the reviewed one (`state.discovery.generated`). Any other roadmap edit changes the digest again and the dossier needs a new review. A new passing dossier review drops the alias.

## Finishing

`riff finish --check` refuses while a committed tree has a pending review, or a failed background review whose correction phase isn't completed. Once the correction phase is completed, the failed tree counts as corrected. The final report lists correction phases like any phase, and names the correction on the line of the phase it corrects.

## Metrics

`riff metrics` reports `review_waiting_seconds` for runs that used background reviews: `blocking` is the time spent in blocking reviews, `background` is the time `riff finish --wait-reviews` waited. A run that never waited on a background review reports zero. Runs without background reviews don't show the figure.
