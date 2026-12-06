---
name: deep-audit
description: Route an explicitly requested exhaustive security audit to the host's deep security scan. Host-only skill, listed only by the host integration that provides that scanner. Use only when the user invokes this skill by name or clearly requests a deep repository security audit.
---

# Route a deep security audit

This skill exists only on the host integration whose security plugin offers a deep repository scan; the other hosts don't list it. Read `operating-contract.md` first; it defines `riff` and the shared rules.

Confirm the authorized repository scope. Invoke the host's deep security scan skill and follow its workflow. Don't recreate a scanner, duplicate its policies, or run this during a normal wave.

Translate validated findings into the plain-language format of `security.md` and keep audit artifacts apart from candidate receipts. A credible HIGH or CRITICAL finding in a path an active phase changes counts as a failed security review of that phase (`security.md`).
