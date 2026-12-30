# Optional model advice

[Back to the README](../README.md) · [Everyday use](usage.md) · [Installation](installation.md)

RIFF can recommend a model profile and reasoning effort before work begins or when the decision context changes materially. It can also produce a role plan for the primary agent and the subagents already planned for a phase. The CLI never changes the model selected in Claude Code, starts a task, creates a worker, or proves which model is actually running. During authorized execution, the coordinating agent applies eligible subagent profiles by launching the matching subagent.

You don't need advice for ordinary delegation. When a wave delegates, `riff next` already names the worker profile of each role from the catalog: in Claude Code, `whole-phase` goes to the subagent `riff:opus-5-5-medium` and `bounded-change` to `riff:sonnet-5-6-medium` (see [model routing](../riff/references/model-routing.md)). Model advice is for when you want a second look at that choice.

## Ask in ordinary language

You don't need to prepare JSON or learn a new skill. Add an explicit advice request to the RIFF workflow you're using:

```text
/riff:start Before planning, advise which model and reasoning effort fit this
product. Show me the advice, but don't start implementation or change models.
I want a small app for planning weekly meals.
```

For an existing phase:

```text
/riff:wave Before continuing the current phase, check whether the saved model
advice still fits. Report any new advice separately and continue with the current
model when the phase is otherwise allowed to proceed.
```

You can also ask for advice without launching work:

```text
Using RIFF's model profiles, advise which model and effort fit the next phase.
Don't execute the phase and don't change the active model.
```

A request for advice alone stops before any work. The agent summarizes only the decision constraints that matter, requests or reuses advice, and explains the result. RIFF never scans the repository for this command and never sends repository files, the conversation, secrets, or configuration files automatically.

## Understand the profiles

The versioned [profile catalog](../riff/references/model-profiles.json) is the source of available profile definitions. The [model-routing contract](../riff/references/model-routing.md) explains how agents use it without duplicating a fixed table. It holds:

- Anthropic profiles: Opus 5.5 at low, medium, high and xhigh effort, Sonnet 5.6 at low, medium and high, and Haiku 5.5 at medium and high. In Claude Code each one is a subagent named after it, such as `riff:sonnet-5-6-medium`, with its model and effort fixed. The Haiku ones are read-only.
- OpenAI profiles: Luna for bounded units, Astra for dependent autonomous chains and ambiguous diagnosis, and Sol, which a project can still declare as a reviewer.
- Google profiles: Gemini 4 Neon at low, medium, high and xhigh, and Gemini 4 Hydrogen at medium and high, run through the agy CLI and read-only. Neon High is the default reviewer for every review type; XHigh is an option a project can declare.
- DeepSeek profiles, which are conditional: they run on Ollama Cloud, not locally, and require explicit availability, data permission, and a stated quota or validated-quality benefit.

Use High or XHigh only when a concrete reasoning difficulty justifies it. A long task, large phase, or redesign doesn't justify higher effort by itself.

The catalog is a decision policy, not a performance leaderboard. Any probabilities returned by Jev describe its decision distribution for the supplied summary. They aren't success rates, reliability measurements, or promises of savings.

## One consultation for a phase's roles

A wave doesn't request advice on its own, and it never waits on advice. To get one role plan for the primary agent and the subagents already planned for a phase, ask for it:

```text
/riff:wave Use Jev to advise the model and effort for the primary agent and the
useful subagents already planned for this phase. Apply available profiles to
authorized subagents, keep my primary model unchanged, and continue the wave.
```

The sequence is: settle work packages, obtain or reuse model advice, check native capabilities, dispatch authorized roles, verify the integrated outcome. Advice decides only model and effort, not which work is authorized or how many agents should exist. A solo wave has only a primary role; independent reviewers can be included when actually planned.

All roles needing new Jev advice share one HTTP request with a question per role. Unchanged roles reuse their decisions. For example, if the documentation brief changes, only that role is reevaluated; update other briefs only if their dependencies also changed. A new shared task or phase reevaluates all roles. No per-message consultation, extra hook or background scheduler is involved.

The result distinguishes the recommended profile, the proposed launch model and effort, and the effective model (unknown without evidence). A subagent is marked ready to launch only when delegation is authorized, the host can select its model, and the profile's availability was verified. If any is missing, the plan says which; it never claims a model switch. Explicit user assignments take precedence. The main model stays as you selected it. On recovery, a saved launch profile doesn't mean an existing worker should be launched again.

The agent uses `model-advice plan --input -`; you don't prepare JSON. Advanced users can read the [role-plan input contract](../riff/references/model-advice-input.md#wave-role-plan). Plans are stored separately from primary-only advice and appear as `plan` in `model-advice show`. A role with `dataPolicy: "local-only"` prevents the whole Jev plan call; use local advice instead. Provider failures stay visible and may use supplied local fallbacks. They aren't retried automatically. One batch cost is counted once, not once per role.

## Choose a mode

Model-advice preferences belong to one initialized RIFF project. A project that never configured them is `off`.

| Mode | Behavior |
| --- | --- |
| `off` | Advice commands record that advice is disabled and call nothing. |
| `local` | The current agent applies the catalog and supplies its recommendation to RIFF. This isn't on-device inference. |
| `jev` | RIFF may send the curated decision summary to Jev through OpenRouter. Persistent use requires explicit summary consent. |

Configure a project in its Terminal:

```sh
riff model-advice configure --mode local
riff model-advice configure --mode jev --allow-jev-summary
riff model-advice configure --mode off
```

The mode is the default for advice requests; it doesn't make a wave ask for advice. Switching to `local` or `off` revokes the persistent Jev-summary permission. A one-off Jev request also needs `--allow-jev-summary` unless that project already has the persistent opt-in.

Jev reads `OPENROUTER_API_KEY` from the agent's environment. Supply it through your existing secret configuration, never in a prompt, input JSON, command flag or committed file. RIFF doesn't write the credential to project state. A missing credential, timeout, provider error, or invalid response is reported explicitly, with no paid automatic retry and no silent provider change. If the input includes a valid current-agent recommendation, RIFF can return it as a fallback labeled `local`; otherwise the result says that local advice is still needed. RIFF never fabricates a Jev result.

## Advice, reuse, and the model actually used

RIFF stores the project's preference and last advice in its local state. It reuses an earlier result, including a provider failure or a result that still needs local advice, when the decision summaries, constraints, phase, catalog version and mode are unchanged. This prevents automatic paid retries. Ordinary file edits don't invalidate the result. Changed decision facts cause reevaluation; to deliberately refresh unchanged facts, such as after restoring credentials, supply a reason:

```sh
riff model-advice recommend --input advice.json --reason "Credentials restored"
```

This reason doesn't reset a wave's correction or retry budget. If an earlier result needs a current-agent recommendation, add a valid `localAdvice` and use `--mode local`; RIFF can record that advice without a network call. In loop mode, a new recommendation creates no pause. The agent can continue with the current model when all ordinary RIFF gates allow it and report the recommendation separately.

Advice and actual execution are distinct:

- `profile`, `model`, and `effort` describe the recommendation.
- `effectiveModel` describes the model actually used only when backed by runtime evidence or an explicit user declaration.
- `effectiveModel: null` means the actual model is unknown.

Never infer the active model from the recommendation or from another RIFF state field.

## Advanced CLI

The CLI is primarily for RIFF agents and integrations. `recommend` and `plan` require an initialized RIFF project and read a curated JSON object of at most 16 KiB from a project-relative file or standard input. File input may not escape the project through an absolute path or `..`. They don't scan the repository.

The complete [input and output contract](../riff/references/model-advice-input.md) also ships inside the plugin, so installed skills don't depend on this repository-level guide.

```sh
riff model-advice recommend --input advice.json
riff model-advice recommend --input - --mode local
riff model-advice recommend --input advice.json --mode jev --allow-jev-summary
riff model-advice show
```

`show` prints `{ "preference": ..., "advice": ..., "plan": ... }` for the project preference, last primary-only advice and last role plan. Command-line mode overrides are one-off. Unknown options are rejected.

The smallest useful input contains the six required decision summaries and a recommendation made by the current agent:

```json
{
  "task": "Add a weekly summary email to an existing meal-planning app.",
  "reasoningDifficulty": "The data model exists; scheduling and time zones are the main risks.",
  "dependencies": "One background job and one email template depend on the existing meal plan query.",
  "autonomy": "Work is bounded and no deployment is part of this task.",
  "verification": "Unit tests for the summary, plus a rendered check of the email.",
  "lateErrorCost": "A wrong time zone would send emails at the wrong hour to real users.",
  "localAdvice": {
    "profile": "opus_5_5_medium",
    "reason": "Connected changes across a job, a query and a template, with a time zone risk.",
    "reconsiderWhen": "The email provider integration turns out to need new infrastructure."
  }
}
```

Each required summary is a nonempty string of at most 1,200 characters. Optional fields are:

- `phase`, naming an existing RIFF phase when present.
- `unknowns`, with up to ten short strings.
- `constraints`, for provider, data, availability, and allowed-profile limits. Without `providers`, both `anthropic` and `openai` profiles are eligible.
- `localAdvice`, the current agent's recommendation. The CLI validates and records it; it doesn't generate it heuristically.
- `effectiveModel`, only with runtime or user-declared evidence.

Example constraints:

```json
{
  "providers": ["anthropic"],
  "dataPolicy": "cloud-allowed",
  "allowedProfiles": ["opus_5_5_low", "opus_5_5_medium", "sonnet_5_6_medium"],
  "availableProfiles": ["opus_5_5_low", "opus_5_5_medium"]
}
```

Omitting `availableProfiles` means availability is unknown, not that every profile is available. `dataPolicy: "local-only"` leaves no eligible catalog profile and rules out Jev for that data: every profile runs in the cloud. DeepSeek is admissible only when `providers` includes `ollama` and its constraint supplies all three fields:

```json
{
  "providers": ["ollama"],
  "deepseek": {
    "available": true,
    "dataAllowed": true,
    "benefit": "preserve-quota"
  }
}
```

`benefit` is `preserve-quota` or `validated`.

Print the catalog from any folder, without an initialized project:

```sh
riff model-advice catalog
```

The command prints the canonical JSON from `riff/references/model-profiles.json`. Consumers should use that output instead of maintaining a second fixed model table.

## What a result means

The JSON result reports `status`, `origin`, `requestedMode`, provider status, availability, policy version, fingerprint, reuse status, and the selected profile, model, and effort when there is one. It also carries `effectiveModel`, which stays `null` when actual execution is unknown. A real Jev response includes its returned identity, probabilities, and declared usage or cost metadata when available.

The current agent interprets a Jev choice separately. It must not attach a contradictory local reason to Jev's selection. Provider failures and policy incompatibilities stay visible instead of being rewritten as successful advice.

Model advice adds no hooks, workers, schedulers, resyncs or global setting. Configuring it in one project changes no other project.

## If Codex is your host

Everything above applies, with `$riff:start` and `$riff:wave` in place of the slash commands. The worker profiles of [Codex as the host](technical-reference.md#use-codex-as-the-host) are the OpenAI ones, launched as the Codex agents under `.codex/agents/riff`, and the advice never changes the model selected in Codex either. Don't route OpenAI execution through OpenRouter.
