# Deferred after V0.1

RIFF V0.1 intentionally does not include:

- a conductor or custom agent runtime;
- stress testing;
- provider compatibility or a model gateway;
- executing Claude models from the Codex runtime (coexistence with Claude RIFF is supported);
- stacked pull requests;
- exhaustive crash recovery.

No scaffolding for these items is included.

## Planned for version 2

Decided on 2026-12-05 (see `docs/specs/decisions.md`, DEC-001). Each item leaves the list above when its phase is delivered.

- `riff next` is back as a read-only command that returns one action (P-017, delivered; see `riff/references/pilot.md`).
- A conductor comes back only as the host's turn-end hook, which tells the agent to continue while an action remains (P-019). A custom agent runtime, and RIFF relaunching its own host, stay deferred.
- Crash recovery is covered for the kill points of a wave run (P-021). Exhaustive recovery stays deferred.
