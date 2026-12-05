# Verify lines

The `verify` lines of a phase say how its result is checked. RIFF runs the ones that are commands itself, once before the work to see them fail and once after to see them pass, so a check that could never fail is noticed.

## Which lines are commands

A line is a command when its first word resolves to an executable on `PATH` or to an executable file of the project, such as `scripts/check.sh`. The name must match with its exact case, so a sentence that starts with `Open` or `Test` stays a sentence. The line is split into arguments the way a shell splits plain words: single and double quotes group words, a backslash escapes the next character. It is run without a shell, with stdin closed, from the project root. One pair of backticks around the whole line is ignored.

Everything else is handed to the agent and its reviewer as before, with the reason RIFF gives:

- prose, such as `A functional review by another agent.` (a line that ends with a word and a period reads as a sentence);
- a line with shell syntax outside quotes: `|`, `&`, `;`, `<`, `>`, `(`, `)`, `$`, a backtick, the globs `*` and `?`, or a leading `~`. Without a shell these would run differently from what the writer meant. Quote the argument when the tool expands it itself (`node --test 'test/*.test.mjs'`), or put the pipeline in a script of the project;
- a line whose first word isn't installed.

`riff doctor` counts, for the open phases, the lines left to the agent.

## Before the work

`riff wave validate PHASE --expect-red` runs every command line of the frozen contract (the `verify` list of the phase record in the state, frozen at activation, not the current roadmap text) and records which ones fail. Run it once the proving test is written and before the code that makes it pass. A line that exits non-zero is seen failing; a line that passes, times out or can't start is not. Running it again adds the lines that fail now and forgets none seen failing before.

The record lives in the phase record of the state, under `expectRed`: the time, the candidate tree, each command's status, exit code and summary, the lines seen failing (`red`) and the lines left to the agent. A phase without the key has never run its verify lines before the work.

## After the work

`riff wave validate PHASE --run --paths '[...]'`, without `--command`, runs every command line of the frozen contract, each with the validation time limit (`--timeout-seconds`, or `validation.runTimeoutSeconds`, default 60), then the project guardrails. Each line is reported apart in the output, in the receipt (`verify`, one entry per line, with `agent` for the lines left to the agent) and as its own step of the report. The validation passes only when every command line passes and every guardrail passes or shows only its known findings.

Before running anything, the validation refuses a command line that was never seen failing, unless:

- the line equals a project guardrail recorded at the phase's base commit (`npm test` and `npm run test` count as equal); a regression suite already guards the project and needs no red run;
- `--already-green REASON` says why the line could not fail before the work. The reason and the lines it covers are kept in the receipt (`alreadyGreen`) for the reviewer.

`--rerun` repeats such a run with the same paths and reason.

A line equal to a guardrail already red when recorded runs once, as that guardrail: its known findings are tolerated and only a new finding fails. The same holds for `--run --command` when the command equals such a guardrail.

## The explicit command

`riff wave validate PHASE --run --command '[argv]' --paths '[...]'` works as before: it runs the given command and the guardrails, and needs no red run. Use it for a phase activated before this rule, or when no verify line is a command.
