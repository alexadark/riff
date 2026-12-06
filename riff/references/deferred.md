# Deferred checks

A phase completes on what can be proven locally or on a preview. A check that needs production, a third party or a human gesture goes to one deferred queue instead of stopping the run.

## Declare a check in the roadmap

A phase lists its deferred checks under `verify_later` in `ROADMAP.yaml`:

```yaml
- id: P-009
  verify_later:
    - check: "The first real invoice has the right tax"
      needs: production
      blocks: [P-011]
```

- `check` is the check to run later, as a sentence or a command.
- `needs` is `production`, `third-party` or `human`.
- `blocks` is optional: the phases that must not start until the check passes. Name a phase here only when it really depends on the result. Every other phase goes on.
- A phase named in `blocks` must depend on the declaring phase, directly or through other phases. The entry opens only when the declaring phase completes, so a phase without that dependency could start first. Such a `blocks` id is refused with the phase and the field at fault; add the declaring phase to its `depends_on`.

A malformed item is refused with the phase and the field at fault, before the completion changes anything.

## When a phase completes

`riff wave complete` accepts the phase on its local `verify` lines and its reviews, as before. Once the completion is recorded it opens one queue entry per item and prints it. The owner-only `--accept-risks` completion opens them too.

Running the completion again opens nothing new: an entry is identified by its phase and its check. After a cut between the completion and the queue, running `riff wave complete` again opens only what is missing.

An entry is stored under the state key `deferred` as `{ id, phase, check, needs, blocks, status, evidence }` with an id such as `V-0001`. Entries are never removed. The events `deferred_opened` and `deferred_resolved` carry the entry id, the phase and `needs`.

## Selection

A phase named in `blocks` of an open or failed entry isn't selectable. Every other ready phase is. Selection reads the field `deferredBlockedBy` that the queue writes on the blocked phase; the field disappears when no unresolved entry names the phase.

Naming a blocked phase explicitly in `riff wave activate` is refused too, with the entry that holds it back.

When every phase that is neither finished nor set aside is held back this way, directly or by depending on a held phase, `riff next` stops (row T-24). It names each entry with what it needs, the phases it holds back and the phases set aside, and the command to run once the check is done: `riff deferred resolve ID --evidence FILE --status pass|fail`. A failed entry is named as needing a correction. Once an entry passes, the next call activates a phase it held.

## Resolve an entry

```text
riff deferred list
riff deferred resolve V-0001 --evidence FILE --status pass|fail
```

The evidence file must exist. RIFF stores its path and its SHA-256, never its content. A failed entry stays listed as needing a correction and keeps blocking its phases. Resolve it again once corrected. A passed entry is final.

## At the end of a run

`riff finish --check` prints one end-of-run list:

- the open and failed entries of the queue;
- the human gestures of the run contract due at the end of the run (`when: "end-of-run"`);
- the permissions the run contract withdraws, with what each held back when an event records it.

The check doesn't pass while an entry is open or failed. A project without `verify_later` and without a run contract prints nothing new.
