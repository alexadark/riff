# Reviewers

`riff review run` hands each review to a reviewer profile. Which profile judges which review type is configuration, under `reviewers` in `.riff-data/config.json`. The code holds no model name.

## Choosing the profiles of a review type

The profiles of a type are, in this order of precedence:

1. `reviewers.roles[type]`, when it is a nonempty list;
2. `reviewers.chain`, the older single list, for every type without a role entry;
3. the default of the catalog file, `reviewers.roles[type]` in `riff/references/model-profiles.json`.

An empty list counts as no entry. A project that only has `reviewers.chain` keeps the same reviewers for every type as before. A reviewer removed from the catalog default (decision DEC-012) can still be declared by a project.

```json
{
  "reviewers": {
    "roles": {
      "security": [
        { "via": "<cli>", "model": "<model>", "effort": "high", "timeoutSeconds": 900 },
        { "via": "<other cli>", "model": "<model>" }
      ],
      "functional": [ { "via": "<cli>", "model": "<model>" } ]
    },
    "budget": { "<cli>:<model>": { "max": 6, "per": "since", "since": "2026-12-05" } },
    "effort": { "default": "medium", "security": "high" }
  }
}
```

A profile has a `via` (a reviewer CLI RIFF knows, or `command`), a `model`, and optionally `effort` and `timeoutSeconds`. Without them the type's `reviewers.effort` entry and `reviewers.timeoutSeconds` (default 1200) apply. Budgets, skips and counts are keyed `<via>:<model>`; a declared command is `command:<model label>`.

Profiles are tried in order. A profile is skipped, and the next one runs, when:

| Reason in the artifact | When |
| --- | --- |
| `unavailable` | the CLI is missing, not logged in, out of quota, the model is unknown, it timed out, or it gave malformed output twice. `detail` says which. |
| `skipped-after-timeout` | the profile timed out earlier in the open run. It stays skipped until the run closes. |
| `budget` | the profile has used its budget. |
| `same-family` | `reviewers.requireCrossFamily` is `true` and the profile's model comes from the builder's own family. |

When every profile of a type is skipped, the command fails and lists each profile with its reason. A negative review is a result, never a reason to try the next profile. By default a reviewer of the builder's family isn't skipped: the result and the event mark it with `sameFamily: true`. With `"requireCrossFamily": true` under `reviewers`, it is skipped instead, so a project can require an independent family. Families are compared by vendor (`anthropic`, `openai`, `google`, `deepseek` and so on), whatever name a CLI or provider prefix uses; when the builder's family can't be told, nothing is skipped for it and the artifact says `sameFamily: null`.

## The agy CLI

A profile with `"via": "agy"` runs the Antigravity CLI in print mode: `agy --sandbox --model <model> --output-format json --json-schema <schema> --print=<prompt>`, in the folder the review reads. The effort is part of the model name (a name ending in `-high` or `-xhigh`), so the reviewer ID carries that level and `effort` is not passed. Headless agy denies any tool it would have to ask for; RIFF also passes session settings that deny shell commands, file writes, MCP tools and URLs, so the reviewer can only read, list and search. A `.env` file isn't read: agy asks before reading it, so headless agy refuses (checked with a probe on 2026-12-13), and the settings deny it too. The verdict is the structured output agy checked against the schema, else the whole response when it is one JSON object; anything else is malformed output. `RIFF_REVIEW_AGY_BIN` names another binary.

## Runs

A run (state key `runs`) groups the work of one build. `riff wave activate` opens one when none is open; an activation while a run is open continues it. A passing `riff finish --check` or `riff run close` closes it. `riff run status` shows the open run, its review counts and its skipped profiles. Events `run_started` and `run_finished` mark both ends.

A review asked while no run is open (a quick review, a dossier review outside a build) skips nothing for an earlier timeout, and a budget counted per run doesn't apply to it.

## Budgets

`reviewers.budget["<via>:<model>"]` is `{ "max": N, "per": "run" }` or `{ "max": N, "per": "since", "since": "YYYY-MM-DD" }`.

- `per: run` counts the reviews of the profile in the open run: `review_counts` of the run, raised by one each time the profile returns a verdict, pass or fail. A reviewer that gave no verdict (timeout, quota, malformed output) doesn't count.
- `per: since` counts the review artifacts `riff review run` wrote under `.riff-data/reviews/` for this profile with a `runAt` at or after the date (midnight UTC). Artifacts written before reviewer identities were recorded count too: their profile is read from `reviewer.id`. Runs don't matter for this count.
- An invalid entry (no whole `max`, an unknown `per`, an unreadable date) is ignored; `riff doctor` warns about it.
- The check happens when the profile's turn comes. Reviews started at the same moment, such as `--type functional,security`, can each see the last free slot, so a budget can be passed by the number of reviews run in parallel.

`riff doctor` prints one line per budget: what is left in the open run, what is left since the date, or that no run is open.

## Declared reviewers

A profile with `"via": "command"` runs a program the project declares, which serves any reviewer CLI without code in RIFF (decision DEC-013):

```json
{ "via": "command", "argv": ["my-reviewer", "--json"], "family": "<family>", "model": "<label>", "cliVersion": "my-reviewer 1.2" }
```

- `argv` is required, a list of strings. RIFF starts `argv[0]` with the other items as arguments, without a shell, in the project root, with the same time limit as other profiles.
- The prompt goes to standard input, followed by the output schema. The environment also carries `RIFF_REVIEW_SCHEMA_FILE`, `RIFF_REVIEW_MODEL` and `RIFF_REVIEW_EFFORT`.
- The verdict is the last JSON object of standard output, in the schema of `riff/references/review-prompts/output.schema.json`. A nonzero exit is a failure of the reviewer; its output is matched for login, quota and model errors like a known CLI.
- `family` and `model` are required: they name the reviewer in the artifact. `cliVersion` is optional; RIFF never starts the program only to ask its version.
- The artifact marks it `reviewer.route: "declared"`. Known CLIs are `bridge`.

What RIFF guarantees for a declared command: no shell, so no expansion or injection through configuration values; the project root as working directory; the time limit; the host session variables removed from its environment; and nothing recorded unless its output passes the schema.

What RIFF doesn't guarantee: the program runs with your user's rights. RIFF doesn't sandbox it, can't stop it from writing files, reaching the network or reading secrets, and doesn't check the tree after it ran. Declare only a program you trust, and give it a read-only mode or sandbox of its own when it has one. The known CLIs are started read-only where the CLI allows it.

## Reviewer identity in the artifact

Each artifact written by `riff review run` records:

- `reviewer.model`: the model that produced the verdict. It is the requested model, checked against the usage the reviewer CLI reports. A CLI can list an auxiliary model first in its usage report; that side model is never reported as the reviewer. When the report doesn't list the requested model at all, the model with the most output tokens is named and `reviewer.id` uses it.
- `reviewer.requested_model`, `reviewer.cli_version`, `reviewer.route` (`bridge` or `declared`).
- `prompt_sha256`: the SHA-256 of the review prompt RIFF built, before a runner appends the output schema. Two reviewers of the same prompt have the same fingerprint.
- `riff_version`, and `skipped[]`: `{ profile, reason, detail }` for each profile skipped before this one.

Artifacts and receipts recorded before these fields existed stay valid: the gates read only the fields they always read.
