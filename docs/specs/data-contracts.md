# Data contracts

RIFF stores no user data and has no database. Its data is files in the project: the roadmap, the dossier, the run contract, and the state folder. This file fixes the names and shapes that several phases share. Where it is silent, the phase that builds the feature decides and documents the detail in the reference file it owns.

Ownership: every file below belongs to the project and is written by the CLI, except `ROADMAP.yaml`, the dossier and the run contract, which the planning skills write. Retention: nothing is deleted by RIFF; events and artifacts are append-only. No file holds a credential value.

## D-001 Run contract: `docs/specs/run-contract.json`

Written by the start skill, read by the CLI. Absent file: the project behaves as before version 2.

```json
{
  "version": 1,
  "accesses": [
    { "id": "A-001", "phases": ["P-003"], "kind": "env", "name": "PAYMENT_API_KEY", "purpose": "Create a test charge" },
    { "id": "A-002", "phases": ["P-005"], "kind": "command", "argv": ["gh", "auth", "status"], "purpose": "Open a pull request" },
    { "id": "A-003", "phases": ["P-006"], "kind": "url", "url": "https://staging.example.com/health", "expect_status": 200, "purpose": "Preview is reachable" },
    { "id": "A-004", "phases": ["P-002"], "kind": "file", "path": "config/service-account.json", "purpose": "Local credentials file" }
  ],
  "permissions": {
    "preview_deploy": true,
    "additive_database_change": true,
    "production_deploy": true
  },
  "on_review_limit": "best-attempt",
  "review_mode": "blocking",
  "sensitive_paths": ["src/billing"],
  "human_gestures": [
    { "id": "G-001", "when": "before-launch", "what": "Click the confirmation email of the provider", "phases": ["P-004"] },
    { "id": "G-002", "when": "end-of-run", "what": "Check the first real invoice", "phases": ["P-009"] }
  ]
}
```

| Field | Type | Required | Default | Rule |
| --- | --- | --- | --- | --- |
| `version` | integer | yes | | `1` |
| `accesses[].id` | string | yes | | unique, `A-###` |
| `accesses[].phases` | string list | yes | | existing phase IDs; `["*"]` means every phase |
| `accesses[].kind` | `env`, `command`, `url`, `file` | yes | | |
| `name` / `argv` / `url` / `path` | per kind | yes | | `argv` is run without a shell and its output is discarded; `env` is tested for presence only |
| `expect_status` | integer | no | 200 | for `url` |
| `permissions.*` | boolean | no | `true` | the three keys above are the only ones; an unknown key is refused; a destructive operation has no key |
| `on_review_limit` | `best-attempt`, `park` | no | `best-attempt` | |
| `review_mode` | `blocking`, `background` | no | `blocking` | read from P-022 on |
| `sensitive_paths` | string list | no | `[]` | path prefixes that trigger a security review |
| `human_gestures[].when` | `before-launch`, `end-of-run` | yes | | |

## D-002 Roadmap fields added

Unknown fields are already preserved by sync. Each new field is read by the module of its feature.

| Field | On | Shape | Read by |
| --- | --- | --- | --- |
| `stories` | phase | list of `S-###` | dossier only |
| `verify_later` | phase | list of `{ check, needs, blocks }`; `needs` is `production`, `third-party` or `human`; `blocks` is an optional list of phase IDs | P-014 |
| `generated` | phase | `true` on a correction phase created by RIFF | P-022 |
| `corrects` | phase | the ID of the reviewed phase | P-022 |

A `verify` line is a command when its first word resolves to an executable or to a script of the project; it is run without a shell, split into arguments with quotes honored (P-015).

## D-003 Run

State key `runs`, added lazily by `riff/lib/run.mjs`.

```json
{
  "current": {
    "id": "R-0003",
    "driver": { "session": "<host session id>", "pid": 4242, "host": "<host id>" },
    "heartbeat_at": "2026-12-06T10:00:00Z",
    "skipped_reviewers": { "<profile>": "skipped-after-timeout" },
    "review_counts": { "<profile>": 2 }
  },
  "last_id": 3
}
```

- P-008 builds the run: `riff/lib/run.mjs`, the call in `wave activate` that opens a run when none is open, the call in `riff finish` that closes it, and the command `riff run status|close`. No other phase opens or closes a run.
- A run closes when `riff finish --check` passes, when `riff finish` writes the final report (from P-018 on), or when the owner runs `riff run close`. An activation while a run is open continues it. IDs count up and are never reused.
- A review asked while no run is open (a quick review, a dossier review) isn't in a run: nothing is skipped for an earlier timeout, and a budget counted per run doesn't apply to it; a budget counted since a date does.
- Events: `run_started` (id, driver) and `run_finished` (id, counts) from P-008; `run_stalled` (id, last action) from P-019. `riff metrics` groups by these.
- The driver fields and the heartbeat are filled from P-021 on; before it they are `null`. The turn-end hook keeps its refusal count under its own state key `stop_hook`, not in the run.
- The heartbeat is refreshed by RIFF commands and hooks of the driver session. A driver is alive when its process exists and its heartbeat is recent; the limit is a fixed value in the run module.

## D-004 Review configuration: `reviewers` in `.riff-data/config.json`

```json
{
  "reviewers": {
    "roles": {
      "functional": [ { "via": "<cli>", "model": "<model>", "effort": "high", "timeoutSeconds": 600 } ],
      "security":   [ { "via": "<cli>", "model": "<model>" }, { "via": "command", "argv": ["my-reviewer", "--json"], "family": "<family>", "model": "<label>" } ],
      "delivery":   [],
      "discovery":  []
    },
    "chain": [ { "via": "<cli>", "model": "<model>" } ],
    "budget": { "<via>:<model>": { "max": 6, "per": "run" } },
    "deltaMaxLines": 400
  }
}
```

- `roles[type]` wins over `chain`; a type without an entry uses `chain`; without both, the default of the catalog file.
- `budget[...].per` is `run` or `since` with a `since` date. A profile at its maximum is skipped with the reason `budget`.
- `via: command` is a declared route: the prompt goes to standard input, the verdict is read from standard output in the review output schema.

## D-005 Review artifact, fields added

Existing fields (`version`, `candidate`, `type`, `status`, `reviewer`, `findings`, `summary`, `evidence`) keep their meaning.

| Field | Added by | Meaning |
| --- | --- | --- |
| `criteria[]` | P-007 | `{ index, text, verdict, file, line, note }`, one per `done_when` line; `verdict` is `met`, `unmet` or `unverifiable` |
| `reviewer.model`, `reviewer.requested_model`, `reviewer.cli_version`, `reviewer.route` | P-008 | the model that judged, the one asked for, the reviewer CLI version, `bridge` or `declared` |
| `prompt_sha256`, `riff_version` | P-008 | fingerprint of the prompt and version of RIFF |
| `skipped[]` | P-008 | `{ profile, reason }` with reason `skipped-after-timeout`, `budget`, `unavailable` or `same-family` |
| `delta` | P-009 | `{ base_tree, tree, changed_lines }` when the review covered a diff only |
| `findings[].phase`, `findings[].original_severity` | P-010 | for dossier reviews: the phase a finding concerns, and its level before it was lowered |

The SHA-256 of each artifact written by `riff review run` is stored in the state under the lock (state key `review_artifacts`, P-016). A record command accepts a file only when its hash is there.

## D-006 Deferred queue

State key `deferred`, added lazily by `riff/lib/deferred.mjs`: a list of

```json
{ "id": "V-0001", "phase": "P-009", "check": "The first real invoice has the right tax", "needs": "production", "blocks": ["P-011"], "status": "open", "evidence": null }
```

`status` is `open`, `pass` or `fail`. Entries are never removed. Events: `deferred_opened`, `deferred_resolved`.

## D-007 `riff next`

Output with `--json`, exactly one object:

```json
{ "action": "build", "phase": "P-007", "role": "whole-phase", "profile": "<profile of the current host>", "brief": ".riff-data/briefs/P-007.md", "command": null, "reason": "P-007 is active and has no validated candidate" }
```

`command` is the argument list of the `riff` command to run when the action is a command. `role` is set for `build` and `fix` from P-017 on; `profile` and `brief` are `null` until P-020, which fills them through `riff/lib/routing.mjs`. `brief` is the path that `riff brief make PHASE` writes; `riff next` itself writes nothing.

Actions, in the order the table tests them. The first row whose condition holds wins. P-017 builds every row except those that name another phase; such a row returns `stop` with its reason until that phase is delivered.

| ID | Condition read from state, roadmap, run contract and Git | Action |
| --- | --- | --- |
| T-01 | State, roadmap or run contract can't be read or is invalid | `stop` |
| T-02 | Another live driver holds the run (P-021) | `stop` |
| T-03 | A detached validation or review of this run is still running and nothing else is ready (P-021) | `wait` |
| T-04 | A detached job finished and its result isn't recorded (P-021) | `record` (the record command) |
| T-05 | The roadmap changed since the last sync | `sync` |
| T-06 | The project is enrolled and `discovery check` fails | `stop` |
| T-07 | No run is open, a phase is ready, and an access of an unfinished phase is missing | `preflight` |
| T-08 | An active phase has no driver or a dead one | `resume` |
| T-09 | No active phase, at least one ready phase | `activate` (one phase, or the batch that selection returns) |
| T-10 | Active phase, verify commands never run before the work | `expect-red` |
| T-11 | Active phase, no candidate, or a failed validation or review with budget left | `build` or `fix` |
| T-12 | Candidate staged and not validated | `validate` |
| T-13 | Candidate validated, a required review missing for its tree | `review` (type and mode from the review table) |
| T-14 | Review round limit reached, policy `best-attempt`, nothing CRITICAL and no HIGH from a security review (P-018) | `accept-best-attempt` |
| T-15 | Review round limit reached otherwise, or a recorded blocker kind | `set-aside`: in P-017 the existing park command, after which the run ends when nothing else is ready; from P-018 on, the phase and its dependents are set aside and the run goes on |
| T-16 | Validation and required reviews valid for the tree, not committed | `commit` |
| T-17 | Committed, it is the last open phase, and its improvement pass isn't recorded | `improve` |
| T-18 | Committed, not completed | `complete` |
| T-19 | A batch worktree is completed and not integrated | `integrate` |
| T-20 | Nothing ready, nothing active, run open, every phase finished or set aside, delivery review missing | `delivery-review` |
| T-21 | Nothing ready, nothing active, run open, every phase finished or set aside | `final-report` |
| T-24 | Nothing ready, nothing active, run open, and every phase that is neither finished nor set aside is held back by an open or failed deferred entry, directly or through a dependency (P-028) | `stop` that names each entry, what it needs, the phases it holds back, the phases set aside and the resolve command |
| T-22 | No run open and nothing ready | `stop` |
| T-23 | Anything else | `stop` with the facts read |

With background reviews (P-022), T-13 becomes non-blocking for types other than the security review of a sensitive phase: the action is `review-detached` once, then the table moves on to T-16.

Review table (P-020): the type is `security` when the phase is sensitive or the candidate touches a path of `sensitive_paths`, and `functional` always; the mode is `delta` when a passing review of the same phase and type exists and the diff is at most `deltaMaxLines`, else `full`.

## D-008 Worker report

A worker hands back a JSON file that `riff brief check FILE` validates:

```json
{ "phase": "P-007", "branch": "feat/p-007", "commits": ["<sha>"], "checks": [ { "command": "node --test test/review-prompt.test.mjs", "exit": 0 } ], "missing_facts": ["The schema doesn't say whether notes may be empty"] }
```

`missing_facts` are stored with the phase and listed in the final report.

## D-009 `riff metrics --json`

```json
{
  "projects": [ {
    "root": "<path>",
    "runs": [ {
      "id": "R-0003",
      "bounded_by": "events",
      "stops": { "human_gesture_or_permission": 0, "credentials_or_access": 0, "production_or_third_party": 0, "validation_or_review": 0, "destructive_target": 0, "other": 0 },
      "waiting_seconds": 0,
      "reviews": [ { "reviewer": "<via>:<model>", "type": "functional", "count": 4, "median_seconds": 110, "max_seconds": 240, "failed": 1 } ],
      "reviews_repeated_after_pass": 0,
      "dossier_reviews": 1,
      "dossier_versions": 1,
      "phases_first_time": 9,
      "phases_completed": 12,
      "final_report": true
    } ]
  } ],
  "total": {}
}
```

`bounded_by` is `events` or `period`. A figure the log can't give is `null` in JSON and `unknown` in text. "Questions" in the dossier means the sum of `stops`.

## D-010 Installed versions

`<riff home>/versions/<version>/` holds a copy of the `riff/` folder; the home is `~/.riff` unless the environment says otherwise. A project's `.riff-cli` points at one version, and the chosen version is stored in the project configuration (`riff.version`). A version folder is never modified after it is written.
