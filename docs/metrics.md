# Run metrics

`riff metrics` reads a project's event log (`events.ndjson` in its state folder) and the review artifacts under `reviews/`, and prints figures for each run. It calls no model and no network, takes no lock, records no event and writes no file, so it can run at any time, even during a wave.

```
riff metrics [--project-root PATH]... [--since DATE] [--until DATE] [--json]
```

- Without `--project-root` it reads the project of the current Git checkout. The option can repeat: each project gets its own block, followed by a total.
- `--since` and `--until` take a date (`2026-11-28`, the whole day in UTC) or an ISO time. Events outside the period are left out before the runs are grouped.
- `--json` prints the shape of data contract D-009 in `docs/specs/data-contracts.md`, with three additions: `period` (the bounds given), `log_found` per project, and `review_waiting_seconds` per run when background reviews were used.

## How runs are found

A run is the span between a `run_started` event and the `run_finished` event with the same id. A run with no `run_finished` yet is shown as still open. A run that started before `--since` keeps its events up to its `run_finished`.

Events outside any run, such as dossier reviews and quick reviews (data contract D-003), are gathered in one more entry with no id, labelled "Outside any run".

A log written before runs were recorded has no run events. The whole selected period then counts as one run: `bounded_by` is `period` in JSON, and the text says "no run events in the selected period: it counts as one run". Figures from such a log and from a log with runs are computed by the same rules; only the grouping differs.

## Unknown is not zero

A figure the log can't give is `null` in JSON and `unknown` in text. It is never shown as 0. The cases today:

- Waiting time, when a stop is still waiting at the end of the selected period.
- Review figures of a run, when it holds a review result (`functional_review` and the like) that has no `review_run` with the same phase, type and candidate and comes before the first `review_run` of the log: it predates review runs being logged. Other runs of the same log keep their figures.
- The median and longest duration of a reviewer and type, when one of its reviews has no readable artifact.
- The final report, for a run that is still open and for a period counted as one run.
- Every figure of the total, when one of the projects has no event log; any figure of the total that is unknown in one run.

Lines that aren't JSON and event names the command doesn't know are skipped.

## Figures

**Stops that needed a human, by cause.** Each `phase_parked`, `phase_blocked` and `phase_awaiting_human` event is one stop; their sum is the number of questions the run asked. The cause comes from the `kind` the stop was recorded with:

| Cause | `kind` values |
| --- | --- |
| human gesture or permission | `human-gesture`, `permission`, `human-gesture-or-permission` |
| missing credentials or access | `credentials-or-access`, `credentials`, `access` |
| production or third-party check | `third-party-verification`, `production-verification`, `production-or-third-party`, `third-party`, `production` |
| failed validation or review | `validation-failure`, `review-failure`, `validation-or-review` |
| destructive target not identified | `destructive-target` |
| other | any other value, or none |

**Waiting time.** From a stop to the next activity: an event written by a RIFF command that moves the build again (activation or resume, validation, review, checkpoint, decision, completion, a new run). Hook events don't count, since they fire whether or not anyone answered. A stop that comes while the build is already waiting doesn't restart the clock, so two stops in a row aren't counted twice. The wait belongs to the run of the stop.

**Waiting on reviews.** Shown only for runs that used background reviews (`review_mode: background`), as `review_waiting_seconds` (an addition to D-009): `blocking` is the union of the blocking review spans (artifact `runAt` to `review_run`) plus timeouts, unknown when a review was unavailable; `background` is the sum of `waited_ms` of the `review_wait` events that `riff finish --wait-reviews` writes. A run that never waited on a background review reports zero.

**Reviews by reviewer and type.** One line per reviewer (`<via>:<model>`, without the effort) and review type: the number of reviews, the median and longest duration, and how many failed. A duration runs from the `runAt` of the review artifact to the `review_run` event. A failed review is a `review_run` with status `fail`, a `review_unavailable` (no reviewer answered) or a `review_timeout`; the last two have no reviewer and appear as "unknown reviewer". A timeout lasts its limit; an unavailable review has no known duration.

**Reviews repeated after a pass.** A review of the same type and phase that runs again after one of them passed, earlier in the selected period. The dossier review counts too, as one phase-less target.

**Dossier reviews per dossier version.** Reviews of type `discovery` (or `dossier`) and the number of distinct dossier versions (candidates) they judged.

**Phases completed, and those completed without a failed validation or review.** A phase counts once per run in which it completed. It is completed "the first time" when no failed validation and no failed review of that phase appear earlier in the selected period.

**Final report.** Yes when the run has a `final_report` event, no when the run finished without one, unknown otherwise. The total counts the runs without a final report.

## Baseline to compare with

These figures were measured before this command existed, from the evidence of `docs/specs/evolutions/2026-12-05-uninterrupted-run.md`. A run measured with `riff metrics` can be set against them.

Stops, from the event logs of four projects, read on 2026-11-28:

| Figure | Value |
| --- | --- |
| Stops (`phase_blocked`, `phase_parked`, `phase_awaiting_human`) | 42 |
| human gesture or permission | 13 |
| missing credentials or access | 12 |
| production or third-party check | 11 |
| failed validation or review | 5 |
| destructive target not identified | 1 |

36 of the 42 stops came from outside and were predictable at planning time.

Reviews, from 210 reviews on one project between 2026-11-27 and 2026-12-04, measured on 2026-12-05 with the scripts in `docs/plans/2026-12-05-mesures-reviews/`:

| Figure | Value |
| --- | --- |
| Dossier reviews | 63, for 61 dossier versions, 27 failed |
| Phase reviews | 142 |
| Phase reviews repeated after a pass because the tree had changed | 29 (median diff 69 lines) |
| Slowest reviewer | median of 11 to 14 minutes, 8 timeouts |
