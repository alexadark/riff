# Everyday use

[Back to the README](../README.md) · [Installation](installation.md) · [How it works](how-it-works.md)

Type the examples in the Claude Code conversation. Terminal commands are labeled separately. If you build in Codex instead, read [use Codex as the host](#use-codex-as-the-host) at the end of this page.

## Start with an idea

Describe the people, the task, and the result you want. You don't need to decide how to build it first.

```text
/riff:start I want a recipe app for myself. I need to save a recipe,
find it later, and see the ingredients when I cook.
```

For a production application, RIFF prepares the committed version in depth. `PROJECT.md` indexes the product dossier: stories and acceptance criteria, journeys, ASCII wireframes, detailed data model and rights, architecture and integrations, Mermaid source files, decisions grounded in project taste and stack, risk probes and the verification strategy. `ROADMAP.yaml` links small useful phases to the stories they deliver. Future versions remain less detailed. Scratch exploration and small independent changes stay lightweight.

You can provide a stack, a template repository and design references. RIFF uses those sources and existing conventions to make technical decisions. If another model will produce the design, RIFF prepares a handoff from the wireframes, then integrates the actual reference and tokens before implementation. It can create the design itself when you authorize that role. No implementation phase begins while a required external design is missing. Nonvisual applications explain why the visual sections don't apply.

An independent reviewer checks the finished dossier and RIFF corrects defects before calling it ready. Its manifest, `docs/specs/readiness.json`, binds the declared files to that review. The agent handles the mechanical checks. Existing applications aren't enrolled just by refreshing RIFF.

In default loop mode, RIFF makes conservative choices and records its assumptions. In guided mode, it asks about the current product decisions. Starting a project prepares the plan; it doesn't launch implementation.

### What the build will need

Before the dossier review, `start` writes the run contract, `docs/specs/run-contract.json`. It lists what the build needs from outside the repository (an environment variable, a logged-in CLI, a reachable URL, a local file) and which phases need each one. It also records the permissions you give in advance, what happens when a review doesn't converge, which paths need a security review, and the gestures only you can make, such as confirming an email or checking a result in production. `start` asks these questions once, in the same message as the summary. Preview deployment, additive database changes and production deployment are granted unless you withdraw them; a destructive operation is never granted in advance.

`start` then runs `riff preflight`, which tests each access and lists the gestures due before launch. Provide what it reports missing: the run doesn't open while an access is missing. You can run it yourself in Terminal:

```sh
riff preflight
```

The format and the checks are in the [run contract reference](../riff/references/run-contract.md).

Read the plan, correct anything that doesn't match your intent, then start:

```text
/riff:wave
```

## Start with an existing app

If the application isn't connected to RIFF yet, connect it in Terminal first:

```sh
riff init
```

Then, in the conversation:

```text
/riff:onboard Map this recipe app and establish the existing product baseline.
/riff:evolve I want to invite teammates while preserving individual accounts.
/riff:wave
```

`riff init` links the project to the RIFF version installed on your computer (see [installation](installation.md#download-and-install-riff-once)). It also exposes newly registered skills, as `riff resync` does. A running session keeps the instructions it loaded earlier, so open a fresh session before using a newly exposed skill.

`onboard` maps the current system without changing product or code. When the map will be reused, it saves it as `.riff-data/MAP.md` and records the inspected revision. It then checks the affected areas for drift and establishes a baseline of existing behavior. That baseline isn't a retrospective list of delivery phases. RIFF uses any existing project brief and roadmap instead of replacing them just to change their format. If the project is already onboarded, start at `/riff:evolve`.

Onboarding also records the project's own lint, type and test commands in `guardrails.json` (`riff guardrails record`; give your own list with `--file` and it wins). From then on every validation runs them, whatever command the agent picks. A check that was already red keeps its current findings as a baseline: only a new finding fails, and the old ones stay listed until fixed.

## Evolve an existing product

Use `/riff:evolve` when a requested change needs product questioning or can affect several interacting phases, specifications, or user boundaries. Use `/riff:add-phase` when the outcome is already clear and one bounded vertical phase is enough. Evolve can accept one request or several related requests from a meeting or collaborator; suggestions are input to evaluate, not automatic product commitments.

Evolve checks that the project is installed and onboarded. It doesn't install RIFF, run `onboard`, or manufacture missing project context. For an application without RIFF, follow the init, onboard, evolve, wave path above. A bounded evolve on a legacy onboarded project doesn't silently enroll it in the complete discovery contract. A request to plan a complete version follows full discovery and its independent review. An enrolled project whose dossier changes needs a fresh discovery review and check before further activation.

The planning pass:

1. Challenges the need, users, desired observable outcome, scope and exclusions.
2. Reuses the onboarding map and checks current code, data, permissions, tenancy, integrations and operational behavior for drift.
3. Explains the current-to-target impact, including what existing users must retain and what must change.
4. Updates only affected specifications and future roadmap phases, with stable story and criterion IDs and real dependencies. Completed phase IDs, historical outcomes, receipts and active phase contracts remain intact. Dependencies are repointed before the roadmap is synchronized.
5. Stops at a planning-ready handoff. Evolve never activates a wave; use `/riff:wave` separately.

If a pending phase must be replaced, remove only a never-started, unreferenced `ready` phase and document the old-to-new mapping. Work deferred beyond the version belongs in the existing exclusions with a reason. Don't invent a lifecycle status or use a fake low-priority phase to represent deferral. An active phase is never silently retargeted; evolve records the conflict and keeps dependent planning from activating until the supported handoff is established.

### Worked example: team invitations

Suppose the application currently gives each person an individual account. A useful evolve request makes the product question and the preservation rules concrete:

```text
/riff:evolve
We have individual accounts today. I want account owners to invite teammates
to a shared workspace, revoke an invitation, and remove a member later.
Keep each person's existing account and personal data. Only an owner or
authorized admin may invite or revoke; members may see shared workspace
projects but must not gain access to another workspace. Please challenge
whether this is the smallest useful outcome, inspect the current auth,
workspace and project boundaries, and update only the affected roadmap and
specifications. Leave completed and active phase contracts intact and stop
with a planning-ready result. Do not start implementation.
```

The resulting plan should make the new behavior observable: an invitation has a lifecycle, authorized users can manage it, an accepted member can reach the shared workspace, personal data remains private, and revoked or cross-workspace access is denied. It should also show the affected data, permissions, screens, recovery behavior and dependencies. `/riff:wave` is the next request only after that revised plan is ready.

Related requests can be evaluated together when they share the same boundary:

```text
/riff:evolve
Please evaluate these related requests from the team meeting: workspace
invitations, member removal, and a member activity history. Identify the
shared outcome and conflicts, preserve current individual-account behavior,
and revise only the future phases and contracts that are actually affected.
```

Use `/riff:start` for a new product, and `/riff:add-phase` when an already-understood outcome fits one bounded phase. An exploratory suggestion can remain a discussion with options and consequences, without changing project artifacts. Requests to create an unsupported roadmap status or to silently enroll an old project also belong outside this skill's contract.

## Let it work, then see what changed

A wave chooses work whose prerequisites are complete. The agent builds it, checks it, gets an independent review, and saves a local Git commit before recording completion.

There is one active phase at a time. Substantial independent work inside it may run in parallel: the main agent hands packages to RIFF's Claude Code subagents, such as `riff:opus-5-5-medium` for a whole phase or `riff:haiku-5-5-medium` for read-only searches, and writers get separate worktrees. The agent checks the integrated result, preserves existing behavior and reuses suitable components. It handles dashboard observations at each phase and performs whole-version verification after the last phase. You don't need to act as the tester or approve every phase in loop mode.

Under the hood, the agent asks `riff next --json` for the one next action of the run, does it, and asks again until the run ends. `riff next` reads the saved state and writes nothing; you can run `riff next` in Terminal to see what comes next. The actions are listed in [the pilot reference](../riff/references/pilot.md).

Worktrees used for parallel work are removed with their branches once their work is merged and nothing is left uncommitted. Unmerged or uncommitted work stays. `riff worktree sweep --dry-run` shows what would be removed, and `riff doctor` lists leftover worktrees with the reason each stays ([worktree sweep](../riff/references/worktrees.md)).

- **Loop**, the default: continue to the next ready step automatically.
- **Guided**: pause between steps so you can direct what happens next.

To change this preference, run `riff init --configure` in your project's Terminal.

### How the reviews happen

Reviews run through the Codex CLI by default, so a model from another family checks Claude's work. Sign it in once with `codex login`; without it, [declare another reviewer](installation.md#independent-reviews) for the project.

Each review comes from `riff review run`, which asks the configured reviewer of the review type to attack the work read-only. The defaults are in the [catalog](../riff/references/model-profiles.json), and a project changes them in its configuration ([reviewers](../riff/references/reviewers.md)). If a reviewer can't run and the project lists another one, RIFF moves to it; a negative review never triggers that move. The agent corrects what the reviewer finds and records the result itself, without asking you. The dashboard shows which reviewer ran, labels a reviewer from the same model family as the builder, and notes any fallback.

A review gets two failed rounds per type by default. At that limit, with a run contract, RIFF keeps the best attempt: the candidate with the fewest blocking findings is completed, its open findings are recorded as residual risks, and the final report asks you one question about it. A remaining CRITICAL finding, or a HIGH finding of a security review, is never accepted this way. In that case, with `on_review_limit: park`, or without a run contract, the phase is set aside with the phases that depend on it, and the run continues with the other ready phases.

With `review_mode: background` in the run contract, the functional review of an ordinary phase runs in the background while the next phase is built. A failed background review adds a correction phase to the roadmap. Security reviews, the last open phase and correction phases are always reviewed before the commit. See [background reviews](../riff/references/background-reviews.md).

A security finding never stops the wave. The agent corrects it and gets a new review. A point that needs a security expert's judgment rather than a code fix gets the most cautious interim decision that keeps the app working, written in its note, and `riff finish --check` lists it at the end.

To check a reviewer before trusting it with real phases, [calibrate it](calibration.md): seven cases, six planted defects and one clean control, show whether it finds them at the right level.

## Follow progress

For a short update:

```text
/riff:status
```

For the visual progress board, ask the same skill for the dashboard:

```text
/riff:status open the dashboard
```

The dashboard shows progress; it doesn't run the work. You can also open it from Terminal with `riff dashboard`.

## Ask for model advice

Model advice is optional, off by default, and never changes the active model. A wave doesn't request it unless you ask or the project turns it on. Ask in ordinary language through the RIFF workflow you're already using:

```text
/riff:wave Before continuing this phase, advise which model and reasoning effort
fit the work. Report the advice separately, do not change models, and continue
when the normal RIFF gates allow it.
```

In `local` mode the current agent applies RIFF's profile catalog; it doesn't mean on-device inference. A project can explicitly opt into Jev advice through OpenRouter; only a curated decision summary is eligible to be sent, never an automatic repository scan. RIFF reuses matching advice at the same phase and policy version, so ordinary file changes don't cause another request. Advice can also cover a wave's planned subagents in one role plan. For one wave, say: "Use Jev for this wave's model allocation, including its planned subagents, and continue."

In Claude Code, the catalog's profiles map to the RIFF subagents: Haiku for read-only fan-out, Opus Low for bounded, well-specified changes, Opus Medium as the default for a whole phase, and Opus High for a hard diagnosis or an architectural trade-off. Sonnet covers bounded changes when Opus capacity is short. High and XHigh need a concrete reasoning difficulty. A recommendation isn't proof of which model is running, and returned probabilities aren't success rates.

See [optional model advice](model-advice.md) for privacy controls, modes, failure behavior, and the advanced CLI.

## Return after a break

Open the same project in Claude Code:

```text
/riff:status
```

Then:

```text
/riff:wave
```

RIFF uses the saved progress to resume active work or select the next ready step. A recorded access or verification blocker must be resolved first. You don't need to rewrite the plan or mark progress yourself.

Validations and reviews run in detached jobs. If the session is cut while one runs, the job keeps going, and the next session picks up its result instead of starting it again. In Terminal, `riff review status` and `riff wave validate PHASE --status` report such a job or print its result. One session drives a run at a time: while the driving session is alive and was active in the last 15 minutes, `riff next` stops in any other session and names it. `riff run status` shows the open run, and `riff run close` closes it.

Each phase keeps a checkpoint with decisions, evidence pointers and the next action. Claude Code keeps its own compaction; RIFF sets the project's compaction window to 300,000 tokens unless you already set a lower one, and injects the active phase context again after a compaction or `/clear`. RIFF doesn't create a new session per phase or run an external relaunch loop. If the session stops, return with `/riff:wave`. A checkpoint is checked against current files before its evidence is reused.

## Make a small change

```text
/riff:quick Make the empty recipe list explain how to add the first recipe.
```

Use this for a small, separate change that doesn't need a new roadmap step. RIFF checks and reviews the change and creates a local commit. If the request turns into larger product work, it belongs in the roadmap.

## Fix a problem

```text
/riff:debug I click Save after entering a recipe, but the recipe never
appears in the list. I expected it to appear immediately.
```

Say what you did, what happened, and what you expected. RIFF investigates the observed failure and aims for a focused fix. The same skill handles a live production incident.

## Add a larger improvement

```text
/riff:add-phase Let me share a recipe with a friend using a link.
```

This adds a justified step to the plan. Use `/riff:wave` when you want RIFF to build it.

## Understand a pause

In loop mode, ordinary product choices don't require a handoff. A real blocker can still stop a phase: missing access, a check that depends on an unavailable outside service, an unclear target for an authorized destructive action, or a failed check that couldn't be corrected. The phase is then set aside with the phases that depend on it, and the run goes on with the other ready phases; it ends when nothing is ready. A security review finding never stops the wave, as [described above](#how-the-reviews-happen).

RIFF records the reason rather than declaring the step complete. Check `/riff:status` for the next action.

Pushing, merging and deploying follow the project's delivery policy, which `riff delivery` prints. By default a verified, reviewed change may be merged into its target branch and pushed, while a separate production deployment waits for your approval; a run contract's `production_deploy` permission replaces that deployment setting. Your own instruction for a change, such as "local only" or "no deploy", always wins. See [Git delivery](../riff/references/git-delivery.md#merge-and-deployment-policy).

A check that needs production, a third party or a gesture from you doesn't stop the run. A phase declares it under `verify_later` in the roadmap, and it goes to the deferred queue when the phase completes. Only the phases it names in `blocks` wait for it. When you have the evidence, close the entry in Terminal:

```sh
riff deferred list
riff deferred resolve V-0001 --evidence FILE --status pass
```

The run can't finish while an entry is open or failed ([deferred checks](../riff/references/deferred.md)).

## Read the final report

When every phase is finished or set aside, `riff finish --check` writes the run's final report under `.riff-data/final-reports/` and prints its path. It has one line per phase (completed, accepted as best attempt with its question, accepted by you, or set aside with its cause), then the deferred queue, the gestures due at the end of the run, and the run's figures. The agent gives you this report with a short summary.

`riff metrics` prints those figures at any time from the project's event log: stops that needed a human and how long they waited, reviews by reviewer and type, repeated reviews, and phases completed the first time. It calls no model and writes nothing. See [run metrics](metrics.md).

## Keep design and engineering conventions

Production discovery records the project's conventions in `taste.md` and relevant `taste/` topics. An existing `taste.md` is merged conservatively, not replaced. RIFF reads only what the current work needs and saves proven lessons without a separate approval queue. An error seen twice gets a check that stops it (architecture, types, lint or CI, then a test); RIFF keeps it as a plain lesson only with the reason no check can.

For frontend work, RIFF applies the relevant design skills to layout, typography, colors, components, accessibility and copy, then checks the rendered screen and interactions in the browser. A passing build isn't visual acceptance. New screens get a coherent direction based on the product goal; an existing approved design remains authoritative.

NowStack has a dedicated reference, selected only when the project confirms that stack. The actual installed versions and project rules govern implementation.

```text
/riff:learn-stack NowStack: establish the conventions for this project's
forms, Convex authorization and frontend components.
```

`learn-stack` researches the relevant sources and saves version-aware conventions under `references/taste/stacks/`, indexed in `references/taste/stacks/INDEX.md` and linked from `taste.md`. Existing rules are merged conservatively. It doesn't require a source-shortlist approval, change dependencies or deploy anything.

## Move a project to a new version of RIFF

Each project runs one installed version of RIFF, so installing a new RIFF changes nothing until you switch a project. In the project's Terminal, once no phase is active:

```sh
riff doctor
riff use VERSION
```

`riff doctor` prints the version the project uses and the newer versions installed. `riff use` switches to the version you name and records it; it's refused while a phase is active. A project connected before installed versions existed moves with `riff relink --dry-run`, then `riff relink --apply`. See [Update RIFF](installation.md#update-riff).

## Find the less frequent tools

| Need | Skill |
| --- | --- |
| Research and save reusable stack conventions | `/riff:learn-stack` |
| Publish planned outcomes as GitHub issues | `/riff:issue` |
| Investigate an active application incident | `/riff:debug` |
| Turn a prototype into a production project | `/riff:start` |

The former `map`, `incident` and `promote` skills are now part of `onboard`, `debug` and `start`. Some operations need additional installed tools or service access. The [technical reference](technical-reference.md) links to each workflow's actual rules.

## Use Codex as the host

Everything above also works with Codex as the building agent; `riff init` sets the project up for both hosts. The differences:

- Call the skills with `$` instead of `/`: `$riff:start`, `$riff:wave` and so on. If the names don't appear, pick the RIFF entries in the skill picker; they're linked under `.agents/skills/riff-*`.
- Codex runs RIFF's hooks only after you approve them, unless a system policy manages them: start a fresh Codex session, open `/hooks`, review and approve RIFF's checks, then record that in Terminal with `riff doctor --record-hooks-approved`. That command records what you approved; it can't approve anything for you.
- Subagents come from `.codex/agents/riff`, with the catalog's Codex profiles: Luna for read-only work and bounded changes, Astra Medium for a whole phase, Astra High for a hard diagnosis.
- `$riff:deep-audit` requests an exhaustive security audit through Codex's deep security scan. It exists only in Codex.
- RIFF doesn't change Codex's compaction setting. It still injects the active phase context again at session start, after a compaction or a clear.
- The default reviewer also runs through Codex, so RIFF labels those reviews as coming from the builder's family. To keep a second opinion from another family, [declare another reviewer](installation.md#independent-reviews).

The [installation guide](installation.md#use-codex-as-the-host) has the setup details.
