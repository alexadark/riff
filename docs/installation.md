# Install RIFF

[Back to the README](../README.md) · [Everyday use](usage.md)

RIFF is installed once on your computer, then connected to each project you want to use it in. Your projects keep their own plans and progress.

This guide follows **Claude Code**, where you talk to RIFF. RIFF can also run in Codex as the host: connecting a project sets it up for both, and [Use Codex as the host](#use-codex-as-the-host) covers what changes.

## Before you begin

You need:

- **Claude Code**, installed and signed in. This is where you talk to RIFF.
- **Git**, which keeps a history of changes to your project.
- **Node.js 20 or newer**, which runs RIFF's commands. Its installer includes **npm**.
- **Bun**, which runs the local dashboard. RIFF's installation check also requires it.
- **The Codex CLI signed in to ChatGPT** (`codex login`), recommended. The catalog's default reviewer runs through it, so a model from another family reviews Claude's work. Without it, [declare another reviewer](#independent-reviews) for the project.

To see which tools are already installed, run these in Terminal:

```sh
git --version
node --version
npm --version
bun --version
claude --version
codex --version
codex login status
```

A version number means the tool is available. If Terminal says a command cannot be found, install that tool before continuing.

## Download and install RIFF once

In Terminal:

```sh
git clone https://github.com/alexadark/riff.git ~/riff
cd ~/riff
npm install
npm link
riff install
```

`npm install` downloads what RIFF needs. `npm link` makes the `riff` command available on your computer. There is no published npm package to install instead.

`riff install` copies this version of RIFF into `~/.riff/versions/<version>/`, for example `~/.riff/versions/0.5.0/`. Projects run that numbered copy, never the downloaded folder, so editing or updating the folder changes no project until you switch it. Running `riff install` again changes nothing. It refuses to overwrite an installed version whose content differs: raise the version number instead. To keep the copies somewhere else, set the `RIFF_HOME` environment variable to that folder before running any `riff` command.

If you already downloaded this repository, use its existing folder and run the last three commands there. You don't need a second copy.

## Register the Claude Code plugin once

Claude Code finds the RIFF skills and subagents through a plugin. Register its marketplace once per computer, at the installed version:

```sh
claude plugin marketplace add ~/.riff/versions/0.5.0
```

Replace `0.5.0` with the version `riff install` printed. This only tells Claude Code where RIFF lives. Each project then turns the plugin on for itself when you connect it, and its local settings point the marketplace at the version the project uses.

## Connect a project

Open Terminal in your application's folder, or replace the example path below:

```sh
cd /path/to/your-project
riff init
```

For a completely new folder, create it and start its Git history first:

```sh
mkdir my-recipe-app
cd my-recipe-app
git init
riff init
```

RIFF asks about the project scope, conversation language, document language, explanation level, and autonomy. The default **loop** mode keeps moving through ready work. **Guided** pauses at planning decisions and between steps.

Initialization connects the tools. It doesn't write your product plan or build your application yet. It creates:

- `.riff-cli`, a link to the installed version of RIFF (`~/.riff/versions/<version>`), and `.riff-data/`, the project's RIFF state. Both stay out of Git. If that version isn't installed yet, `init` installs it first.
- Git hooks that check commits.
- `.claude/settings.local.json`: RIFF's automatic checks, the plugin switched on, and context compaction at 400,000 tokens. This file is specific to your computer and stays out of Git. RIFF never edits your project's `CLAUDE.md`.
- The Codex files, so the project is also ready for Codex as the host: see [Use Codex as the host](#use-codex-as-the-host).

Every hook command, skill link and plugin entry goes through `.riff-cli`. None of them holds a copy of a skill or any logic of its own.

## Check the installation

```sh
riff doctor
```

`doctor` prints the RIFF version the project uses and the newer versions installed on your computer. Read any `ERROR` or `WARN` line. A missing roadmap is normal before your first `start` or `onboard`. Later, `doctor` also checks the run contract, the reviewer budgets, and lists leftover linked worktrees with the reason each one stays (see [Worktrees](#worktrees)).

`doctor` checks the Claude Code hooks, the compaction setting, the plugin marketplace, and that `claude` is available. If it reports the marketplace missing, run the command from [Register the Claude Code plugin once](#register-the-claude-code-plugin-once). It also checks the Codex side; a Codex hook-approval warning matters only if you [build in Codex](#use-codex-as-the-host).

## Use RIFF in Claude Code

Open a new Claude Code session in the project. Its settings already enable the RIFF plugin from the marketplace you registered; if the `/riff:` skills don't appear, run `riff doctor`, then install `riff` with `/plugin`. You then have:

- the skills `/riff:start`, `/riff:wave`, `/riff:quick`, `/riff:status` and the others;
- subagents named after RIFF's model profiles, such as `riff:sonnet-5-5-medium`, each with its model and effort fixed. RIFF uses them when a wave delegates work;
- the RIFF context, injected automatically when a session starts, resumes, or restarts after `/clear` or a compaction.

Every skill is available except `deep-audit`, the exhaustive security audit, which routes to a scanner only Codex provides.

Try a first request. Use start for a new idea, or onboard for an existing app:

```text
/riff:start I want a simple app where I can save and find my recipes.
```

Read the project brief and roadmap it produces, then enter:

```text
/riff:wave
```

### Independent reviews

When a phase, a dossier or the final version is ready, RIFF runs `riff review run`. It asks the configured reviewer of the review type to attack the work read-only. The defaults are in the catalog, [`riff/references/model-profiles.json`](../riff/references/model-profiles.json); the catalog's default reviewer runs through the Codex CLI. RIFF moves to the next configured reviewer only when one can't run (missing CLI, not signed in, quota, timeout, a used budget). A negative review is never skipped. The agent corrects what the reviewer finds and records the result itself, without asking you.

Security findings are corrected during the wave and never stop it. A point that needs a security expert's judgment rather than a code fix gets the most cautious interim decision that keeps the app working, documented in its note. Delivery isn't blocked: `riff finish --check` lists these points so you can show them to an expert when one is available.

A review files its result under `.riff-data/reviews/`, and the dashboard shows which reviewer ran, with a label when it comes from the same model family as the builder.

`riff doctor` shows whether the reviewer CLIs are available. To choose other reviewers, add a `reviewers` object to `.riff-data/config.json`. Each review type takes a list of profiles, tried in order:

```json
"reviewers": {
  "roles": {
    "functional": [{ "via": "<cli>", "model": "<model>" }],
    "security": [{ "via": "<cli>", "model": "<model>", "effort": "high" }]
  }
}
```

A profile with `"via": "command"` runs a reviewer program you declare, for a CLI RIFF doesn't know. A review written by a native subagent of your host isn't accepted: declare a reviewer route instead. [Reviewers](../riff/references/reviewers.md) has every setting, budgets and declared commands included. To check how a reviewer judges before you rely on it, [calibrate it](calibration.md).

[Continue with the everyday guide](usage.md).

## Before the first build

Planning with `start` writes the run contract, `docs/specs/run-contract.json`: the accesses the build needs, the permissions you give in advance, and the gestures only you can make. Check those accesses from the project's Terminal:

```sh
riff preflight
```

It prints one line per access with its result and lists the gestures due before launch. It exits with an error while an access is missing, and the first activation of a run is refused until it passes. Provide what it names, then start the wave. See [run contract](../riff/references/run-contract.md).

During a wave the agent follows `riff next`, which names the one next action and writes nothing. You can run it yourself to see what comes next:

```sh
riff next
```

Checks that need production, a third party or you go to the deferred queue (`riff deferred list`, `riff deferred resolve ID --evidence FILE --status pass|fail`) instead of stopping the run ([deferred checks](../riff/references/deferred.md)). At the end, `riff finish --check` writes the final report under `.riff-data/final-reports/`, and `riff metrics` prints the figures of each run ([run metrics](metrics.md)).

## Worktrees

Parallel work happens in linked Git worktrees. Once a worktree's work is merged and nothing in it is uncommitted, RIFF removes it and its branch when a phase completes. Unmerged or uncommitted work is never removed. To see or run the sweep by hand:

```sh
riff worktree sweep --dry-run
riff worktree sweep
```

See [worktree sweep](../riff/references/worktrees.md).

## Change your preferences

In your project's Terminal:

```sh
riff init --configure
```

Choose the conversation language, document language, explanation level, scope, and autonomy again. Your existing product brief and roadmap are preserved.

Model advice has a separate per-project preference. It's off by default. To get advice from the current agent using RIFF's catalog:

```sh
riff model-advice configure --mode local
```

To allow Jev through OpenRouter for this project, explicitly permit curated decision summaries:

```sh
riff model-advice configure --mode jev --allow-jev-summary
```

Use `--mode off` to disable advice. Switching to `local` or `off` revokes the persistent Jev-summary permission. Credentials stay in the environment; RIFF doesn't store them in project state. Configuring advice doesn't switch the active model, call the provider immediately, resync another project, or activate the setting globally. See [optional model advice](model-advice.md) for the data boundary and one-off commands.

## Update RIFF

An update reaches a project only when you switch that project to the new version. A project in the middle of a phase keeps the RIFF it started with.

In the RIFF folder, check for your own edits first:

```sh
cd ~/riff
git status
```

If it reports a clean working tree, download the update and install the new version beside the old ones:

```sh
git pull --ff-only
npm install
riff install
```

Then, in each project, once no phase is active:

```sh
riff use 0.6.0
riff doctor
```

Replace `0.6.0` with the version `riff install` printed. `riff use` records the version in `.riff-data/config.json`, points `.riff-cli` at it and refreshes the installation files of the project. It preserves the project brief, roadmap and preferences, and it's refused while a phase is active. `riff doctor` lists the newer versions installed, so you can see which projects are behind.

Start a fresh Claude Code session to load updated skill instructions; a running conversation may keep earlier ones. Restart an already-running dashboard and reload its page when an update changes the dashboard server. Another machine needs its own update.

`riff resync` refreshes a project's links and hooks without changing its version.

### Projects connected before 0.5.0

Projects connected before installed versions existed link to the downloaded folder, and older ones still carry the pre-release name of RIFF in their framework link, state folder, skill links and hook identifiers. They keep working as they are, and `riff doctor` warns about each of these. Move them with `riff relink`, once no phase is active:

```sh
riff relink /path/to/project-one /path/to/project-two --dry-run
riff relink /path/to/project-one /path/to/project-two --apply
```

Without a path it works on the current project. `--dry-run` lists every link, hook identifier, skill link, worker agent link, marketplace path and folder name it would change, and changes nothing. `--apply` makes those changes after a backup under `~/.riff/backups/relink/`. It never edits the content of the project's state, running it twice changes nothing the second time, and it's refused while a phase is active. Projects of RIFF v1, with `.riff` and `.riff-state/`, are left untouched.

Once every project is relinked, print the steps left on your computer:

```sh
riff relink --machine --dry-run
```

It prints, as commands, how to rename the folder of RIFF v1, rename your RIFF folder, rename the hosted repository and update the remotes. RIFF runs none of them. Run them yourself when you're ready.

## Common setup problems

| What you see | What to do |
| --- | --- |
| `riff: command not found` | Run `npm link` in the RIFF folder, then reopen Terminal. |
| RIFF can't find a Git project | Enter your application's folder. For a new project, run `git init` there first. |
| `/riff:wave` is missing in Claude Code | Run `riff doctor`. Register the marketplace if it's missing, then open a new session in the project. |
| Bun is missing | Install Bun, then run `riff doctor` again. |
| `riff doctor` warns about `reviewer codex` | Install the Codex CLI or run `codex login`, or [declare another reviewer](#independent-reviews). Until then, a review that reaches no reviewer fails and names each one it tried. |
| `riff preflight` reports a missing access | Provide it (set the variable, sign the CLI in, start the service), then run `riff preflight` again. |
| `riff doctor` warns about a working checkout | The project still links to the downloaded folder. Run `riff relink --dry-run`, then `riff relink --apply` once no phase is active. |
| An installed version can't be found | Run `riff install` from a RIFF folder at that version, or switch the project with `riff use VERSION`. |

## Use Codex as the host
<a id="use-riff-in-codex"></a>

Everything above follows Claude Code. RIFF's core doesn't depend on one host, and `riff init` also prepares the project for Codex: `.codex/hooks.json`, the skill links under `.agents/skills/riff-*` and one folder link, `.codex/agents/riff`, to the worker agent files. If you build in Codex, here's what changes.

In Codex, a skill is a named instruction you choose, such as "start" or "wave." There are two ways Codex gets them:

- **Project installation:** `riff init` adds the RIFF skills to the project. Open the project in a fresh Codex session, then select the relevant RIFF entry in the skill picker. The entries are stored under `.agents/skills/riff-*`.
- **Native RIFF plugin:** enabling the local plugin of the installed copy, `~/.riff/versions/<version>/`, supplies the exact `$riff:start`, `$riff:wave` and other `$riff:...` names. Its definition is in `.codex-plugin/plugin.json` there (`riff/.codex-plugin/plugin.json` in this repository). `npm link` and `riff init` don't enable that plugin in Codex.

If `$riff:wave` isn't recognized, use the project skill picker after reopening the session.

### Approve the Codex hooks

Hooks are automatic checks that run at certain moments while the agent works. If `riff doctor` reports matching system-managed hooks, reload the Codex configuration or restart the app; no individual approval is needed. Otherwise, open `/hooks` in Codex, review the RIFF project hooks, and approve them. Only after approving them, run:

```sh
riff doctor --record-hooks-approved
```

The command records that you approved the current checks. It can't give that approval on your behalf.

### Reviews when Codex builds

The default reviewer runs through the Codex CLI too. When Codex builds, RIFF still runs the review and labels it as coming from the same family. To keep a second opinion from another family, [declare another reviewer](#independent-reviews), for example one that runs through the Claude CLI.

### System-managed hooks on macOS

For an explicitly configured personal machine, [system-managed hooks](managed-hooks.md) let the Codex desktop runtime trust the RIFF hook set by policy. Installing the system TOML requires macOS administrator authorization once. RIFF detects a matching installation and removes duplicate Codex project hooks during `init` or `resync`; ordinary project installation remains the fallback.

### Codex setup problems

| What you see | What to do |
| --- | --- |
| RIFF skills are missing in Codex | Open a fresh Codex session in the initialized project and check the skill picker. |
| `$riff:wave` isn't recognized | Use the project skill picker, or enable the native plugin. |
| Codex hook approval is pending | Review and approve in `/hooks`, then record the approval. |
