# Run contract

The run contract says, before a build starts, what the build needs and what it may do alone: the accesses each phase needs, the permissions given in advance, what to do when a review doesn't converge, and the gestures only a human can make. The planning skills write it at `docs/specs/run-contract.json`. The CLI reads it and never writes it. A project without the file behaves as before.

## Format

```json
{
  "version": 1,
  "accesses": [
    { "id": "A-001", "phases": ["P-003"], "kind": "env", "name": "PAYMENT_API_KEY", "purpose": "Create a test charge" },
    { "id": "A-002", "phases": ["P-005"], "kind": "command", "argv": ["gh", "auth", "status"], "purpose": "Open a pull request" },
    { "id": "A-003", "phases": ["P-006"], "kind": "url", "url": "https://staging.example.com/health", "expect_status": 200, "purpose": "Preview is reachable" },
    { "id": "A-004", "phases": ["P-002"], "kind": "file", "path": "config/service-account.json", "purpose": "Local credentials file" }
  ],
  "permissions": { "preview_deploy": true, "additive_database_change": true, "production_deploy": true },
  "on_review_limit": "best-attempt",
  "review_mode": "blocking",
  "sensitive_paths": ["src/billing"],
  "human_gestures": [
    { "id": "G-001", "when": "before-launch", "what": "Click the confirmation email of the provider", "phases": ["P-004"] },
    { "id": "G-002", "when": "end-of-run", "what": "Check the first real invoice", "phases": ["P-009"] }
  ]
}
```

| Field | Required | Default | Rule |
| --- | --- | --- | --- |
| `version` | yes | | `1` |
| `accesses` | no | `[]` | list of accesses |
| `accesses[].id` | yes | | `A-` and three digits, unique |
| `accesses[].phases` | yes | | phase IDs of `ROADMAP.yaml`, or `["*"]` for every phase |
| `accesses[].kind` | yes | | `env`, `command`, `url` or `file` |
| `name`, `argv`, `url`, `path` | the one of the kind | | `env`: a variable name; `command`: the program and its arguments as a list; `url`: an http or https URL; `file`: a path, relative to the project root or absolute |
| `expect_status` | no | `200` | `url` only |
| `purpose` | no | | one short phrase, shown next to the result |
| `permissions` | no | all `true` | only `preview_deploy`, `additive_database_change`, `production_deploy`, each `true` or `false` |
| `on_review_limit` | no | `best-attempt` | `best-attempt` or `park` |
| `review_mode` | no | `blocking` | `blocking` or `background` |
| `sensitive_paths` | no | `[]` | path prefixes that trigger a security review |
| `human_gestures[].when` | yes | | `before-launch` or `end-of-run` |
| `human_gestures[].what` | yes | | the gesture, in one sentence |
| `human_gestures[].id`, `.phases` | no | `["*"]` for phases | `G-` and three digits, unique |

Any other field is refused, so a misspelled key can't fall back to a default silently. An invalid file is refused with the field at fault by `riff preflight`, `riff doctor` and `wave activate`.

## How each access is tested

- `env`: the variable is set and not empty. Its value is never read into an output, a log or an event.
- `command`: the program runs without a shell, from the project root, with its output discarded and a time limit of 20 seconds. Exit 0 passes. Prefer a status command that proves the access without changing anything, such as `gh auth status`.
- `url`: one GET request, without following redirects, with a time limit of 10 seconds. Only the status is compared with `expect_status`. The body and headers are never read into output, and the URL is shown as its scheme and host only. A URL access never carries credentials: a URL with user info is refused, and a token doesn't belong in its path or query string either. An authenticated check is a `command` access whose program reads its credentials from the environment.
- `file`: the path exists.

A test proves the access from this machine at this moment. It doesn't prove that a token has the right scope or that a service will still answer during the build: name the narrowest check that would fail when the build would.

## When the accesses are tested

- `riff preflight` tests every access of a phase that isn't finished, prints one line per access with its identifier and result, lists the human gestures to make before launch, and exits non-zero when one is missing.
- The `wave activate` that opens a run is refused while any access of any unfinished phase is missing, with the same list. Nothing is activated and no run opens.
- An activation inside an open run tests the accesses of its own phase.

## Permissions

The three keys are granted by default. The owner withdraws one by setting it to `false` at planning time. A destructive operation, such as dropping data, deleting a production resource or rewriting history, has no key and can never be granted in advance; it keeps its existing confirmation.

When the file exists it is the only source for deployment permissions. `riff delivery` shows them with their source, derives the deploy level from `production_deploy`, ignores a stored `delivery.deploy` setting and refuses `--deploy`; merge and push keep their own settings. An invalid file grants nothing until it is fixed. The session-start context and `riff wave context` state the permissions.

## Policies read by later features

`on_review_limit`, `review_mode` and `sensitive_paths` are validated here and read through `readRunContract(root)` in `riff/lib/run-contract.mjs`, which returns the contract with its defaults, or `null` when the project has none.
