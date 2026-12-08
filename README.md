```text
██████╗ ██╗███████╗███████╗
██╔══██╗██║██╔════╝██╔════╝
██████╔╝██║█████╗  █████╗
██╔══██╗██║██╔══╝  ██╔══╝
██║  ██║██║██║     ██║
╚═╝  ╚═╝╚═╝╚═╝     ╚═╝
```

# RIFF

**Build like a band of six. Ship like one.**

RIFF turns an idea into working software, one checked step at a time, in **Claude Code** or **Codex**.

You describe what you want. Your coding agent plans it, builds it in steps you can try, has a model from another family review each step, and records where it stopped so the next session picks up from there. You follow the work without directing every move.

[Visual field manual](https://riff-docs.vercel.app) · [Installation](docs/installation.md) · [Everyday use](docs/usage.md) · [How it works](docs/how-it-works.md) · [Model advice](docs/model-advice.md) · [Technical reference](docs/technical-reference.md)

The field manual is online at [riff-docs.vercel.app](https://riff-docs.vercel.app). Its source is `riff-documentation.html` in this repository.

## What RIFF does

- **Plans the version you commit to.** For a production application, `start` writes a product brief with stories, journeys, data and access rules, architecture, wireframes, design references and acceptance criteria, then has it reviewed before any code is written.
- **Splits the work into phases you can try.** Each phase delivers something usable, with its priority and the phases it depends on.
- **Builds, checks and gets a second opinion.** The agent builds a phase and runs its checks. Then `riff review run` has a reviewer from another model family attack the change, read-only. A phase is complete only when the reviewed code is committed.
- **Keeps going on its own.** In the default `loop` mode, the agent asks `riff next` for the next action and continues through every ready phase. It stops only for things it can't do itself, such as a missing credential.
- **Checks the whole version at the end.** Once the phases are done, the agent exercises the connected journeys and gets an independent delivery review.
- **Remembers progress.** The state lives in the project, so you can stop, come back later, and resume in either host.
- **Shows where things stand.** A local dashboard displays the plan, finished work, reviews and anything blocked.

## How the work flows

```mermaid
flowchart TD
    You[You describe what you want] --> Brief[Version dossier and design]
    Brief --> Plan[Roadmap and independent planning review]
    Plan --> Pick[Choose the next ready phase]
    Pick --> Build[The agent builds it]
    Build --> Check[Checks, then review by another model]
    Check -->|Pass| Save[Commit the reviewed result]
    Check -->|Fail| Fix[Focused correction]
    Fix --> CheckAgain[Check again]
    CheckAgain -->|Pass| Save
    CheckAgain -->|Still fails| Stop[Keep the best attempt, or set the phase aside]
    Save -->|More ready work| Pick
    Save -->|All phases complete| Final[Whole-version checks and delivery review]
    Final -->|Pass| Done[Verified result]
    Final -->|Defect| Correction[Correction phase]
    Correction --> Plan
    Plan -.-> View[Dashboard]
    Save -.-> View
    Stop -.-> View
```

The brief is saved as `PROJECT.md` and the phases as `ROADMAP.yaml`, both in your project. Progress lives in `.riff-data/`, which stays out of Git. Pushing to GitHub and deploying follow the project's delivery policy (`riff delivery`): by default RIFF merges and pushes a verified change, and production deployment waits for your approval.

## Install

You need **Git**, **Node.js 20 or newer** (npm included), **Bun** for the dashboard and the setup check, and **Claude Code** or **Codex**, installed and signed in. The [installation guide](docs/installation.md) explains each one.

**1. Download and install RIFF once.** `riff install` copies this version into `~/.riff/versions/<version>/`. Your projects run that copy, never the folder you cloned, so editing or updating the clone changes no project until you switch it. Set `RIFF_HOME` to keep the copies elsewhere.

```sh
git clone https://github.com/alexadark/riff.git ~/riff
cd ~/riff
npm install
npm link
riff install
```

**2. For Claude Code, register the plugin once per computer**, at the version `riff install` printed. Skip this if you only use Codex.

```sh
claude plugin marketplace add ~/.riff/versions/0.5.0
```

**3. Connect your project.** It must already use Git; for a new folder, run `git init` first.

```sh
cd /path/to/your-project
riff init
riff doctor
```

`riff init` asks for your languages, how much explanation you want, and whether RIFF continues on its own (`loop`) or pauses between phases (`guided`). Press Enter to accept the suggestions. `riff doctor` checks the setup for both hosts.

**4. Open the project in your host.**

- **Claude Code:** start a new session in the project. Claude Code installs the RIFF plugin on the first session; the hooks are already in `.claude/settings.local.json`.
- **Codex:** start a fresh session so it finds the RIFF skills. Open `/hooks`, review and approve RIFF's checks, then record that approval in Terminal with `riff doctor --record-hooks-approved`. That command records what you approved; it can't approve anything for you. If `riff doctor` reports system-managed hooks instead, reload the Codex configuration and skip this step.

**5. Recommended: sign the Codex CLI in** with `codex login`, even if you build in Claude Code. The default reviewer runs through it. Without it, [declare another reviewer](docs/installation.md#independent-reviews) for the project; otherwise `riff review run` fails and names the reviewers it tried.

## Start using it

These go **in the conversation**, not in Terminal. Claude Code uses `/riff:...` and Codex uses `$riff:...`; the skills are the same.

**A new idea:**

```text
/riff:start I want a simple app where I can save and find my recipes.
```

**An application that already exists:**

```text
/riff:onboard Map the current application and establish its existing behavior as the baseline.
/riff:evolve Plan how to make finding a recipe easier.
```

`start`, `onboard` and `evolve` stop once the plan is ready and reviewed. To build it:

```text
/riff:wave
```

A wave works through the ready phases. Run the same command when you come back to continue.

| You want to… | Claude Code | Codex |
| --- | --- | --- |
| See progress and the next step | `/riff:status` | `$riff:status` |
| Open the dashboard | `/riff:status` and ask for the dashboard, or `riff dashboard` | `$riff:status`, or `riff dashboard` |
| Make a small, separate change | `/riff:quick Make the empty screen easier to understand.` | `$riff:quick ...` |
| Fix something that's broken | `/riff:debug The save button does nothing.` | `$riff:debug ...` |
| Add one already-clear outcome | `/riff:add-phase Let people share a recipe.` | `$riff:add-phase ...` |
| Rethink a change to an existing product | `/riff:evolve Let recipe owners invite teammates.` | `$riff:evolve ...` |
| Continue building | `/riff:wave` | `$riff:wave` |

The dashboard opens at `http://127.0.0.1:4000`.

## How a run goes

- **Run contract and preflight.** Planning writes `docs/specs/run-contract.json`: the accesses each phase needs (environment variables, signed-in CLIs, reachable URLs, local files), the permissions given in advance, and the gestures only you can make. `riff preflight` tests every access before launch. See [run contract](riff/references/run-contract.md).
- **One action at a time.** The agent asks `riff next --json` for the next action, does it, and asks again. `riff next` reads the state and writes nothing; the command it names does the writing. See [the pilot](riff/references/pilot.md).
- **Deferred checks.** A check that needs production, a third party or you goes to a queue instead of stopping the run. `riff deferred list` shows it. See [deferred checks](riff/references/deferred.md).
- **Review rounds.** Each review type gets two failed rounds. After that, RIFF keeps the attempt with the fewest blocking findings and lists them as one question for you, unless a CRITICAL finding or a HIGH security finding remains. Then the phase is set aside with the phases that depend on it, and the run goes on with the rest.
- **Security findings.** A security finding is corrected without stopping the wave. A point that needs an expert's judgment gets a cautious interim decision and is listed at the end.
- **Background reviews.** With `review_mode: background` in the run contract, the functional review of an ordinary phase runs while the next phase is built. See [background reviews](riff/references/background-reviews.md).
- **Interruptions.** Validations and reviews run as detached jobs, so a cut session leaves them running and the next one collects their result. One session drives a run at a time; `riff run status` shows it.
- **Final report.** `riff finish --check` writes a report per run in `.riff-data/final-reports/`, and `riff metrics` prints the run's figures. See [run metrics](docs/metrics.md).
- **Workers.** For building or fixing, `riff next` names the kind of work and a worker profile for your host. Writers work in separate Git worktrees, which RIFF removes once they're merged. See [model routing](riff/references/model-routing.md).

To check a reviewer before you trust it, [calibrate it](docs/calibration.md) against seven planted defects.

## Branches and pull requests

A coherent change, or the first version of a product, gets one branch and one pull request across all its waves. When you've authorized publication, RIFF opens a draft PR after the first validated phase and updates it as later phases complete. After the whole-version checks, it marks the PR ready for review. See the [Git delivery contract](riff/references/git-delivery.md).

## Model advice

RIFF can suggest which model and reasoning effort fit a phase. Ask in plain words:

```text
Before you start this phase, advise which model and reasoning effort fit it.
Don't begin the work or change models.
```

The model you picked in your host stays as it is. Under Claude Code, each Anthropic profile is installed as a subagent with its model and effort fixed, such as `riff:sonnet-5-5-medium`, and the coordinating agent uses them for delegated work. The default `local` mode means the current agent applies RIFF's profile catalog; it doesn't mean on-device inference. See [model advice](docs/model-advice.md).

## Update RIFF

In your RIFF clone, then in each project once no phase is active:

```sh
cd ~/riff && git pull --ff-only && npm install && riff install
cd /path/to/your-project && riff use 0.6.0 && riff doctor
```

Replace `0.6.0` with the version `riff install` printed. `riff doctor` lists the newer versions installed. Start a fresh session afterwards so the host loads the updated skills. See [Update RIFF](docs/installation.md#update-riff).

## Coming from RIFF v1

This repository used to hold RIFF v1, a Claude Code framework built around `profile.yaml`, its own agents and `/riff:next`. It has been replaced by this version. The v1 code is kept on the [`v1` branch](https://github.com/alexadark/riff/tree/v1) and the `v1-final` tag.

What changed:

- **Two hosts.** RIFF runs in Claude Code and in Codex, and one `riff init` sets up both.
- **Skills instead of slash commands and agents.** `start`, `onboard`, `evolve`, `wave`, `quick`, `debug`, `add-phase` and `status` cover the workflow. The coordinating agent in your host does the work and delegates when it's useful.
- **Reviews by another model family.** Every phase, dossier and final version is reviewed read-only by a model from another family, and the record names the reviewer that really ran.
- **Unattended runs.** `riff next` drives a whole run, with a run contract, a deferred queue and a final report.
- **Installed versions.** Projects run a numbered copy under `~/.riff/versions/`, not your clone.

A project set up with v1 keeps its `.riff` link and `.riff-state/` folder, and this version never touches them. Both can share `PROJECT.md` and `ROADMAP.yaml`, but only one should work on a given phase at a time. To move a project over, run `riff init` in it, then `/riff:onboard`. See [coexisting with RIFF v1](docs/technical-reference.md#coexisting-with-riff-v1).

## Read more

| Guide | What it answers |
| --- | --- |
| [Visual field manual](https://riff-docs.vercel.app) | The whole workflow on one page, with starter commands to copy. |
| [Installation](docs/installation.md) | What do I need? How do I connect a project, set up reviews, update RIFF or fix setup problems? |
| [Everyday use](docs/usage.md) | What do I type for a new project, an existing app, a fix or an interruption? |
| [How it works](docs/how-it-works.md) | Who does what, where the plan lives, how checks, reviews and progress connect. |
| [Model advice](docs/model-advice.md) | How to ask for advice, choose a mode, and read what was actually used. |
| [Technical reference](docs/technical-reference.md) | Files, commands, checks and internal rules. |
| [Run metrics](docs/metrics.md) | How long a run waited, which reviewers ran, how many phases passed the first time. |
| [Calibrate a reviewer](docs/calibration.md) | Does a reviewer find planted defects at the right level? |
