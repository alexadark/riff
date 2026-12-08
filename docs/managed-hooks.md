# System-managed RIFF hooks on macOS (Codex only)

This page only concerns Codex as the host. Claude Code reads RIFF's hooks from `.claude/settings.local.json`, which `riff init` writes, and needs none of this. See [Use Codex as the host](technical-reference.md#use-codex-as-the-host) for the rest of the Codex setup.

[Back to the README](../README.md) · [Installation](installation.md#use-codex-as-the-host)

Codex supports lifecycle hooks in `/etc/codex/requirements.toml`. Managed hooks are trusted by policy, so their definitions don't require individual user approval in `/hooks`. This is distinct from RIFF's recorded approval checksum (`riff doctor --record-hooks-approved`).

RIFF has no command that installs this policy. An administrator sets it up by hand from the dispatcher in [`riff/hooks/managed-dispatch.mjs`](../riff/hooks/managed-dispatch.mjs). The machine installation uses:

- `/etc/codex/requirements.toml`: the six RIFF lifecycle definitions and `features.hooks = true`.
- `/etc/codex/riff/managed-dispatch.mjs`: a root-owned copy of the dispatcher.
- `/etc/codex/riff/installation.json`: the selected user, project directory, installed RIFF version path (`<riff home>/versions/<version>`), Node executable and the hashes of the TOML and the dispatcher. RIFF ignores it unless it's owned by root and not writable by group or others.

The dispatcher runs as the current user, not as root. It invokes only that one installed version, for initialized projects whose `.riff-cli` resolves to that installed version, within the configured project directory. Other repositories and other users produce no RIFF action. Other versions, working checkouts and vendored copies need their own explicit setup; they aren't silently trusted.

Don't set `allow_managed_hooks_only = true`: that would disable unrelated project, user and plugin hooks. Preserve existing requirements and foreign hook entries. Administrative installation must review and merge any existing system policy, install root-owned files, and publish the TOML only after the dispatcher and its configuration are present. Switching projects to another version with `riff use` means updating the installed version path in the machine installation; the dispatcher must never select executable code from an arbitrary repository.

When this policy is installed with matching hashes, `init` and `resync` remove only RIFF's duplicate project hook definitions from `.codex/hooks.json` and preserve foreign hooks. The two Git hook wrappers stay installed. `doctor` reports the policy without writing an approval record. If the policy is absent or no longer matches, `resync` restores ordinary project hooks and their standard approval workflow.

After installation, reload the desktop application's configuration or restart it. Check that the app's hook listing reports the six hooks as managed and enabled. Exercise a normal event in an initialized RIFF project and check that a non-RIFF project stays unaffected. Configuration on disk alone isn't proof that an already-running session has reloaded it.

If Node is moved or removed, update its explicit path in the machine installation. If the dispatcher or TOML is changed, refresh the hashes in `installation.json` after review. Installing a new version with `riff install` doesn't require rewriting hook definitions, only the installed version path.

Sources: [Hook trust and managed hooks](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks), [desktop managed configuration](https://learn.chatgpt.com/docs/enterprise/managed-configuration).
