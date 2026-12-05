# RIFF Dashboard

The RIFF dashboard is a local, independent, read-only application shared by RIFF projects and those of the original RIFF framework.
It keeps the original multi-project design, project selector, kanban, phase details, plan previews, UX runs, and live refresh.

It doesn't call Claude, Codex, OpenAI, Anthropic, or any other model SDK or agent CLI.
RIFF workflows produce the plain-language explanations before and after a phase; the dashboard only reads them.

## Run

From any initialized RIFF project:

```bash
riff-codex dashboard
```

The command registers the current project in `~/.config/riff-dashboard/registry.json`, installs the dashboard's small Bun dependencies once, and reuses an existing dashboard only when it comes from the same RIFF build. It restarts stale same-build processes after dashboard source changes and selects the next available port instead of attaching to a different RIFF installation already using port 4000.

The dashboard also reads the legacy RIFF project list from the old framework profile without modifying it.
Projects added or removed in the UI are stored only in the shared dashboard registry.

For dashboard development:

```bash
cd riff/dashboard
bun install
bun run start
```

The tests start the real server with Bun: `node --test test/dashboard.test.mjs` from the repository root (or `bun run test` here). Without Bun they're skipped with a message.

## Who can reach it

The server listens on `127.0.0.1` only. It ignores `HOST` and `HOSTNAME`, so another machine on the network can't connect.

It answers only requests whose `Host` header names one of these:

- `127.0.0.1` (the address `riff dashboard` opens)
- `localhost`

Any other name is refused with HTTP 403, even one that resolves to `127.0.0.1`, such as an alias in `/etc/hosts`, a custom local domain or a tunnel that forwards the original name. Open the dashboard as `http://127.0.0.1:<port>` or `http://localhost:<port>`. A setup that needs another name has to forward with the `Host` header rewritten to one of these.

The write routes are adding a project, removing a project, picking a folder, reviewing an observation and deciding an improvement. Each accepts a request only when:

- its `Origin` header is the dashboard's own origin, `http://` followed by the `Host` it was sent to. A request with no `Origin`, or `Origin: null`, is refused: browsers send `Origin` on every cross-origin request and on same-origin `POST` and `DELETE`.
- its `Content-Type` is `application/json` and its body is a JSON object.

A refused write gets HTTP 403 (origin), 415 (content type) or 400 (body), with the reason in `error`, which the page shows in its usual error message.

## Project formats

Projects of the original RIFF framework are read from:

- `ROADMAP.yaml`
- `STATE.md`
- `.planning/phases/**/EXPLAIN*.md`
- `.uxtest/runs/**`

RIFF projects are read from (since the rename, `.riff-codex-state` is a link to `.riff-data`):

- `ROADMAP.yaml`
- `.riff-codex-state/state.json`
- `.riff-codex-state/events.ndjson`
- `.riff-codex-state/dashboard/phases/<id>-<slug>/EXPLAIN.simple.md`
- `.riff-codex-state/dashboard/phases/<id>-<slug>/EXPLAIN-POST.simple.md`

The roadmap is read by the same code as the CLI (`riff/lib/roadmap.mjs`, through `dashboardRoadmap` in `riff/lib/dashboard.mjs`), so the dashboard and `riff status` show the same phases. A roadmap the CLI can't read shows no phases, and the server log gives the reason.

The RIFF state view includes the active wave, next ready phase, last commit and validation, functional and security reviews, security findings in plain language, required human action, recent events, and recorded model routing.
The phase board projects live RIFF states into the fixed columns `Todo`, `In progress`, `Done`, `Blocked`, and `Skipped`. It supports string identifiers such as `2-design` and only renders priorities explicitly declared in the roadmap.

## Producer contract

The `start` skill writes pre-phase explanations when discovery is confirmed.
The `wave` skill writes the post-phase explanation after completion.
The canonical contract is [`../references/dashboard.md`](../references/dashboard.md).

If an explanation isn't available yet, the roadmap outcome remains visible and the dashboard tells the user to run RIFF start or wave.
The compatibility generation endpoint returns HTTP 409 and never invokes a model.

## Requirements

- Bun 1.1 or newer
- A modern browser

No AI SDK, provider credentials, or agent CLI is required by the dashboard.
