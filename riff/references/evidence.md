# Candidate evidence and verification reports

Stage the complete candidate before verification; `git write-tree` is its identity. Keep transient evidence inside `.riff-data/`; never commit credentials, private screenshots or raw sensitive responses.

## Discovery evidence

For a project with `docs/specs/readiness.json`, the dossier is reviewed once it is written, as [discovery](discovery.md#independent-review-and-checks) says; `review run --type discovery` takes the snapshot itself. Its digest covers the manifest, `PROJECT.md`, `ROADMAP.yaml`, `taste.md` and every declared artifact. The reviewer reads those files and judges story and phase coverage, data and permission contracts, architecture, wireframes and design, risks, verification criteria and contradictions. The artifact uses the review shape below with `type: "discovery"` and `candidate` set to the digest. Record it with the command `review run` prints, then run `discovery check`. Changed dossier bytes invalidate the review; missing sections, blocking assumptions or an absent promised design can't pass.

## Frozen criteria and decision records

`done_when` and `verify` are frozen when the phase is activated: `wave sync` keeps the activated wording (it only fills them in for a phase that had none) and reviewers judge against it. Editing the roadmap text mid-phase does not change the contract and a reviewer will flag it as a contract change. When the implementation legitimately departs from a criterion's wording (for example Web Audio instead of MediaRecorder to enforce an exact five-second cap), keep the criterion and record why with `riff wave decision <phase> --type contract --note "what changed, why, and how the original intent is still met"`. `review run` passes every decision of the phase to the reviewer. A new or wider outcome is not a decision: add a phase.

## Executed validation

```sh
node .riff-cli/bin/riff.mjs wave validate phase-1 --run --command '["npm","test"]' --paths '["src","test","package.json"]'
```

The CLI executes the argv without a shell and stops it after 60 seconds by default. Choose a bounded check; when the phase's check legitimately needs longer (a full suite, an e2e run), pass `--timeout-seconds N`, or set `validation.runTimeoutSeconds` in `.riff-data/config.json` for the project. A timeout is recorded as a failed validation that says so. Paths must cover exactly the authorized files or directories changed since activation. Tracked unstaged changes are rejected, with the list of files: stage the ones that belong to the phase and restore the others (a formatter run on a whole folder is the usual cause). After a correction, `wave validate phase-1 --rerun` restages the same paths and repeats the last command and manifest. A command that changes the candidate fails validation. Legacy `--status` declarations remain recordable but cannot satisfy completion. Every executed validation produces `.uxtest/runs/<run-id>/report.html`, `run.json` and `UX-REPORT.md`. The HTML is standalone and includes command output; review output for sensitive content before sharing.

## Regression checks and lessons

A bug fix's regression check must fail on the code before the fix. `riff lesson prove --file FILE --check ARGV --shows TEXT [--before REF]` runs it there and on the staged candidate, in two exported trees set up the same way (they borrow the project's `node_modules`, `.venv` and `vendor`; there is no Git repository inside). It is refused when the check passes before the fix, fails without showing `TEXT` or only because a file or import the fix added is missing, doesn't run, fails on the candidate, or still shows `TEXT` there. `--cannot REASON` records why it can't be shown. In an active phase (or with `--phase ID`) the result is kept with the phase and given to its reviewers; otherwise quote it in the report. Choose `TEXT` from the failure the user saw.

## Project guardrails

`guardrails.json`, committed at the project root, lists the project's own lint, type and test commands. `riff guardrails record` writes it once: it detects the commands the project already has (package scripts named `lint`, `typecheck`, `test` and the like, Makefile targets, single plain `run:` steps of `.github/workflows`), never adds a tool the project lacks, and runs each once. With `--file FILE` the user's list (`{ "guardrails": [{ "name", "command": [argv], "timeoutSeconds"? }] }`) replaces detection, and a later `record` without a file keeps it. A command already red when recorded keeps its findings as a `baseline`; one that is missing, times out or waits for input is left out with its reason.

`wave validate --run` then runs every recorded guardrail after the phase's command, whatever that command is, and records each result apart in the receipt (`guardrails`) and the report: `pass`, `known` (red, but only with findings recorded in its baseline, which stay listed until fixed), `fail` (with its new findings), `missing`, `timeout` or `interactive`. Anything but `pass` and `known` fails the validation. Guardrails run with stdin closed and `CI=1`, each with its `timeoutSeconds` or the validation timeout. The base commit's list wins: a phase can add a guardrail but can't drop or loosen one before it is committed. A finding is an output line that names an error, a failure or a file position, compared without its numbers, timestamps or checkout path and counted, so a moved line stays the same finding and a third identical error is a new one; wrapper and tally lines (npm errors, problem counts) are ignored. A red run that shows none of its recorded findings fails another way and fails. When a guardrail runs a package script that the phase changed, the receipt says so for the reviewer. A timeout stops the command's whole process group. `riff guardrails run` applies the same rule outside a phase, for CI. A project without `guardrails.json` validates as before, and `riff doctor` says so.

`wave validate --run` and the pre-commit hook also run the check of every lesson the candidate adds or changes, with the same limits and timeout (two runs per changed lesson, which a commit waits for), before the phase's own command, and lists them in the receipt (`lessons`). See [learning](learning.md#an-error-seen-twice-gets-a-check).

## Browser evidence

For changed user journeys, run the actual flow with the installed browser capability, at a desktop width and a narrow width, and save real screenshots locally. Cover the affected acceptance criteria and useful error states, without rerunning unrelated journeys. If the browser can't resize to a narrow width on this host, render the same bundle headless at that width and say so in the step's `observed` text.

Use the strongest evidence available, in this order: the real browser with screenshots; then the DOM, an HTTP response or JSON CLI output; then logs. When a stronger level is impossible (locked screen, no browser, no access), use the next one and name the level and the reason in the report; never present it as a browser check.

Write a JSON manifest such as:

```json
{
  "version": 1,
  "candidate": "<git write-tree>",
  "title": "Checkout verification",
  "steps": [{
    "name": "Completed checkout",
    "kind": "browser",
    "status": "pass",
    "expected": "Order confirmation appears",
    "observed": "Confirmation and order number displayed",
    "url": "http://localhost:3000/confirmation",
    "viewport": "390 x 844",
    "screenshot": ".riff-data/verification/confirmation.png"
  }]
}
```

Each step is `pass`, `fail` or `unverified`; never fabricate a screenshot or pass an unavailable journey. Attach it with `wave validate ... --verification FILE`. A phase with `verification_required: true` (or `verification.required`, or HITL mode) or `smoke_test: true` can't complete without passing verification; a smoke test exercises the essential outcome, not just opening a page. Record the target URL and whether integrations were real or sandbox. Reuse an observed check that already covers the same candidate. Nonvisual phases need no screenshots. Outside a phase, `riff report --evidence FILE` bundles observations into an HTML report without granting a receipt.

### Journeys with several signed-in users

A journey where one user acts and another confirms (owner and client, admin and member) needs two real identities in the same verification run. Do not write the second user's action straight into the database: the step would prove nothing about the interface. When the app uses a local auth stub, make the stub return the user named in the request token instead of one fixed synthetic user, then sign each browser context in with its own token:

```ts
// Local and test environments only: never reachable in production builds.
const TEST_USERS = {
  owner: { id: "00000000-0000-4000-8000-000000000001", email: "owner@example.test", role: "owner" },
  client: { id: "00000000-0000-4000-8000-000000000002", email: "client@example.test", role: "member" },
} as const;

export function stubUserFromRequest(request: Request) {
  if (process.env.NODE_ENV === "production" || process.env.AUTH_STUB !== "1") return null;
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "")
    ?? new URL(request.url).searchParams.get("as");
  return token && token in TEST_USERS ? TEST_USERS[token as keyof typeof TEST_USERS] : null;
}
```

Use one browser context per identity, and name the identity in each manifest step (`"observed": "client@example.test sees the confirmed plan"`). Seed the second user through the app's own setup path or a fixture script, not hand-written rows. Keep the stub behind an explicit environment flag and out of production bundles.

Existing consumers should run `resync` to install the new local report exclusion; this preserves their project artifacts and preferences.

The shared roadmap flag `smoke_test: true` also requires passing verification evidence. A smoke test exercises the phase's essential user outcome, such as opening a phase, completing a form or reaching a confirmation. Opening a browser alone is insufficient. Reuse an existing observed check when it covers that outcome for the same candidate and target; do not rerun it merely to produce a second label or report. Record the actual target URL and whether remote integrations used real or sandbox services. A local or sandbox success does not establish deployed production behavior. This flag does not install monitoring or force browser checks on unrelated nonvisual phases.

Reports embed the image bytes, remain readable without a server and appear in the dashboard UX runs with screenshot and report links. Completion verifies the saved report hash. Link the actual HTML in the final response. Do not require screenshots for nonvisual unit tests; their command results belong in the same report.

## Fresh review artifact

`riff review run` produces every review; the record command it prints records it. After executed validation, `riff next` names the review to run: `node .riff-cli/bin/riff.mjs review run --type functional` (or `security`, `discovery`, `delivery`; `--type functional,security` runs both in parallel; in a phase batch, `--phase a,b` reviews every phase of the batch at once, each with its own owned paths). Each review type is bounded by `--timeout-minutes` (default 25, configurable as `reviewers.runTimeoutMinutes`); a review that exceeds it is stopped and nothing is recorded. The command checks the candidate the same way the record commands do, builds a contract-based prompt from `references/review-prompts/` with the phase criteria and diff, and runs the configured reviewer of the review type read-only without a persistent session. Which reviewers those are, in which order, and when one is skipped is in [reviewers](reviewers.md); a reviewer is skipped only when it can't run, never because the verdict is negative. A verdict counts against its profile's budget for the run, and a timeout skips the profile until the run closes, also when another command holds the state lock at that moment: the update is then kept as a file of its own under `.riff-data/pending-run-updates/`, counts at once for the next reviewer choice, and the next update of the run or its close merges it. The status follows the findings: `fail` if any is HIGH or CRITICAL, otherwise `pass`. It writes the artifact under `.riff-data/reviews/` and prints the record command; run it.

For a phase review the prompt also carries the validation receipt of the frozen candidate (command, exit code, candidate tree, run time, report path and an output excerpt) and the observed verification steps: the manifest attached with `--verification`, else the steps of the report written at that validation, else `.riff-data/verification/<phase>/manifest.json` or a manifest path named in `verify` (marked as earlier evidence when its candidate differs). The reviewer is told that execution is attested by the receipt, so a read-only reviewer no longer fails a round as "runtime unverified"; it still judges whether those checks cover each criterion. Evidence kept only in `.uxtest` or `.riff-data` therefore reaches the reviewer without committing it. `reviewer.skipped` and `reviewer.sameFamily` show any fallback and a reviewer from the builder's own model family. With `--quick` outside a phase, the artifact is advisory and has no record command. If no reviewer can run, `review run` fails and names each reviewer it tried.

A native subagent's artifact is not a fallback: a new artifact marked `"reviewedBy": "native-subagent"` is refused. Declare a reviewer route instead, a profile with `"via": "command"` under `reviewers.roles.<type>` (see [declared reviewers](reviewers.md#declared-reviewers)), and run `review run` again. The record commands accept a discovery, functional, security or delivery artifact only when it is the file `riff review run` wrote under `.riff-data/reviews/`, unchanged, with its hash recorded in the state; receipts recorded before the hashes existed keep their stored copies and stay valid.

The artifact shape, whichever reviewer wrote it:

```json
{
  "version": 1,
  "candidate": "<git write-tree>",
  "type": "functional",
  "status": "pass",
  "summary": "<observed outcome in one or two sentences>",
  "reviewer": {"id": "<actual reviewer identity>", "independent": true},
  "evidence": ["<inspected path, observed behavior and check result>"],
  "findings": [],
  "criteria": null
}
```

The fields follow `review-prompts/output.schema.json`: `summary` is required, and a functional review lists in `criteria` one verdict per `done_when` line instead of `null`. The record command `review run` prints has this form: `wave review phase-1 --type functional --status pass --summary "Observed outcome" --evidence FILE`. A passing artifact cannot contain HIGH or CRITICAL findings. The CLI stores an immutable content-hashed copy. Reviewer independence is a recorded attestation, not a cryptographic guarantee; never invent another reviewer identity. Changing the tree requires fresh validation and review. What a failed security review does to the phase is in the [security reference](security.md#what-a-finding-does-to-the-phase).

Review the integrated candidate against the phase's acceptance criteria and preserved behavior, including applicable design references. Functional and security reviewers may work in parallel on that frozen tree; implementers cannot change it underneath them. A repeated review of the unchanged failed candidate is not a correction. A fresh review must identify what was actually inspected and cannot merely repeat the implementer's conclusion.

## Review rounds, decisions and convergence

RIFF counts failed review rounds per phase and type in the state (one per failed candidate; recording the same failed candidate again does not count twice). Limits come from the `reviewers` object in `.riff-data/config.json`: `convergenceFromRound` (default 2) and `maxFailedRounds` (default 2): two failed rounds per review type. Only HIGH and CRITICAL findings fail a round. The reviewer is told to keep HIGH for an unmet `done_when` criterion or a regression in normal use, and to judge the change, not pre-existing code it does not touch.

- Record tradeoffs as you make them: `riff wave decision <phase> --note "what was chosen and why" [--type functional|security|contract]`. Every later review of the phase receives the decisions, so a reviewer judges the choice instead of reversing it silently.
- From round 2, the review is a re-review. `review run` adds the earlier failed rounds (findings with their location, files changed in response) and the diff since the last failed round. The reviewer checks that earlier HIGH and CRITICAL findings are fixed. A new HIGH is allowed only if the latest change introduced it or a `done_when` criterion is plainly unmet; any other new problem is MEDIUM at most. A finding that reverses an earlier fix or conflicts with another contract gets a title starting `CONFLICT:`; pick one contract and record a decision. Do not flip the earlier fix back.
- A MEDIUM or lower finding you choose not to fix, at any round, can be recorded as a known residual risk with `riff wave risk <phase> --kind crash-window|runtime-unverified|edge-case --severity S --summary "..." --note "why it stays open"`. It is listed for the human at `finish --check`, and later reviews don't report it again.
- After 2 failed rounds of one type, `review run` refuses another round. What follows depends on the run contract: `riff next` keeps the best attempt or sets the phase aside, as described below. Without a run contract, or with `on_review_limit: park`, record what is left with `riff wave risk`, then `riff wave park <phase> --kind validation-failure --reason "<conflict summary>"`. The refusal prints the round log to build that summary. Only the owner resumes it: `riff wave resume <phase> --reason "<decision>"` records the decision and allows one more round, not a fresh count.
- The owner may instead stop the rounds and accept what is left: `riff wave complete <phase> --commit HEAD --accept-risks --reason "<owner decision>"`. It is refused unless the phase is active or parked with no other phase active, its dependencies are complete, an executed validation passed for the exact commit tree, each required review type either passed for that tree or reached the failed-round limit, and every HIGH or CRITICAL finding of the last failed round of each such type is recorded with `riff wave risk` (summary equal to the finding title, or `--finding "<title>"`). The refusal prints the missing `wave risk` commands. Blocking observations still block ([operating contract](operating-contract.md#observations-at-completion)). The phase becomes `completed`, so dependent phases become ready; it keeps an `acceptance` record (source `owner`, reason, commit, waived review types, residual risks) and an owner decision. `finish --check` accepts the waived review types for that commit and lists the phase as accepted with residual risks for the final report; the delivery review sees it marked the same way. Who may run it is in the [operating contract](operating-contract.md#autonomy-and-blockers).
- `riff wave context` shows the failed round counts and the decisions.

## Best attempt

With a run contract (`docs/specs/run-contract.json`) whose `on_review_limit` is `best-attempt`, its default, a phase whose review reaches the round limit doesn't stop the run. `riff next` returns `accept-best-attempt` with `riff wave complete <phase> --best-attempt`. The command:

- picks, among the failed rounds of the review types at their limit, the candidate with the fewest blocking findings, the latest on a tie. Each round keeps its candidate tree, its blocking findings and the stored copy of the validation of that tree; a round recorded before this version has no stored validation and is left out of the choice, unless its candidate is the tree of the phase's last validation.
- restores that candidate in the index and the working tree, for the phase's paths only (its `owns`, else the paths of its validation). It refuses when the candidate differs from the staged tree outside those paths, and when a file to restore has unstaged changes. Other files, staged, unstaged or untracked, are left as they are.
- checks the validation of the restored tree with the same rule as every gate, and that every other required review passed for it.
- records each remaining blocking finding as a residual risk, as `riff wave risk` does, and the acceptance in the phase (source `best-attempt`, the accepted tree, the waived review types, the risks and one question for the owner), with a `phase_accepted` event.

The phase stays active with the restored candidate staged. `riff next` then names the commit, which the pre-commit gate lets through for that tree, and `riff wave complete <phase> --commit HEAD`, which completes it. Dependent phases go on. The final report lists the phase as accepted with its question: keep it, or add a correction phase.

A remaining CRITICAL finding, or a HIGH finding of a security review, is never accepted this way: the phase is set aside instead. So is a best attempt that can't be restored or whose validation no longer holds; the set-aside reason says why. The owner-only `--accept-risks` completion above is a separate path and keeps working.

## Phases set aside

A phase stopped with a recorded blocker kind (`riff wave park` or `block` with `--kind`) is set aside for the run, together with every phase that depends on it, directly or not. In loop mode every stop has a kind. At the review round limit without the best attempt (`on_review_limit: park`, no run contract, or a refused best attempt), and after a validation that fails again after its targeted correction, `riff next` returns `set-aside` with the park command. The stop records a `phases_set_aside` event naming the dependents. The run goes on with the other ready phases and ends when nothing is ready: the delivery review covers the finished phases, and `riff finish --check` accepts the set-aside phases and lists them with their cause. A stop without a kind (guided mode) sets nothing aside: the pilot stops there and the owner answers.

The work of a stopped phase (`park`, `block` or `await`) leaves the checkout when the run goes on without it: when other phases of its batch are active, and when the stop sets the phase aside for the run (a recorded blocker kind), even alone. A phase stopped alone without a blocker kind keeps its work where it is.

The work of the phase is what changed inside its scope since it became active. The scope is its owned paths, with the files outside them that one of its own contract decisions names. A note names a file only as a whole path from the repository root, as `riff next` reads it too: `a.txt` isn't found inside `data.txt`, `docs/a.txt` or `a.txt.bak`, and quotes, backquotes, parentheses and trailing punctuation around it are fine. A phase without `owns` always runs alone, so its scope is the whole checkout. Inside the scope, the work is every tracked file that differs from HEAD, staged or not, and every untracked file Git doesn't ignore that wasn't there when the phase was activated or resumed. `riff wave activate` and `riff wave resume` record that checkout on the phase. A tracked file that already differed from HEAD then, and still holds the recorded content, isn't the phase's work either. Ignored files are never touched. A phase activated by an earlier version has no such record: the stop then removes no untracked file and names the ones it left.

The stop first keeps the work under the Git ref `refs/riff/set-aside/<phase>`, as two commits on the commit of the stop. The first holds the phase's files as they were staged. The second, which the ref names, holds them as they were in the working tree, untracked files included. Then the tracked files go back to HEAD in the index and the working tree, and each untracked file is removed, with the folders that leaves empty. The next phase starts from HEAD and the run can reach its final report. The stop names every file it moved and every file it left. It leaves a file another active phase owns and a file a contract decision of another active phase names. In a batch, the remaining tree then needs its own validation and reviews before its commit. While a stopped phase's work is still in the staged tree (a file under its owned paths that differs from HEAD and that no active phase owns, a file the command left, or outside owned paths a file as its stop kept it), the pre-commit gate refuses the commit and `riff next` names the files instead of answering `commit`.

The stop prints the command that puts the work back: `riff wave restore <phase>`. Run it when resuming the phase (before or after `riff wave resume`) or before the owner accepts the phase with `--accept-risks`. It writes the index of the phase's files from the first commit and the working tree from the second, so staged changes, unstaged changes and untracked files are each as they were at the stop. For a phase stopped alone, with HEAD still at the commit of the stop, the staged tree is the one its validation recorded, so the receipt still holds. The command checks every file before it writes any. When one differs at HEAD from the commit of the stop, has local changes, or exists untracked, it changes nothing and names it. The ref stays after a restore, and the phase records which files came back, so a later stop keeps them again. The final report names the ref of each set-aside phase that has one, with the restore command.

## Final delivery evidence

After the last phase, run the whole-version checks from the [operating contract](operating-contract.md#whole-version-verification) and get a `delivery` review on the final tree, with the real commands or journeys, results, target and report paths in `evidence`. A list of phase names or "all tests passed" isn't evidence. Record it with `finish --review FILE`, then run `finish --check`, which verifies terminal phases (phases set aside for the run may remain), preserved receipts, reachable commits, a clean worktree and, for enrolled projects, the discovery contract and delivery review. It never pushes, merges or deploys. A failed delivery review leads to a correction phase.

When the check passes it writes the single final report, `.riff-data/final-reports/<run>.md`, prints its path, records a `final_report` event and closes the run. One line per phase: completed, accepted as best attempt with its question, accepted by the owner, or set aside with its cause and what is needed. Then the deferred queue, the human gestures of the run contract and the figures of `riff metrics` for the run. The check refuses while a deferred entry is open or failed, so the report is written once the queue is resolved.

## Production lifecycle

`promote` shows the scope. For an explicitly requested promotion, prepare `PROJECT.md`, `ROADMAP.yaml` and `taste.md`, stage them, get `architecture`, `roadmap` and `functional` reviews (plus `security` for a sensitive project) in the same shape, then run `promote --apply --architecture FILE --roadmap FILE --functional FILE [--security FILE]`. It blocks unresolved active work and initializes `INCIDENTS.md`; it grants no deployment permission.

`incident log --evidence FILE` appends a resolved incident once per id to `INCIDENTS.md`, with `id`, `title`, `severity` (`low` to `critical`), `impact`, `rootCause` and `prevention`.

`wave resume` keeps the worktree and index. If HEAD already holds the validated candidate, the tree is clean and the gates hold, it completes the active phase without another commit or test run; otherwise it reports what can be reused.
