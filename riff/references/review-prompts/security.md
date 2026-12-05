Review type: security.

Goal: decide whether the staged candidate opens a security or data-integrity weakness at the boundaries this change touches.

Check in particular, for new or changed entry points only:

- Authentication and authorization, including tenant or ownership checks.
- Input validation, injection (SQL, shell, template, path traversal) and unsafe deserialization.
- Secrets, tokens or personal data written to logs, responses, URLs or committed files.
- Migrations or writes that can lose or corrupt existing data.
- Webhooks, callbacks and public APIs: signature checks, replay, rate and size limits.

Review only the boundaries this candidate touches, not the whole application. HIGH or CRITICAL needs an exposure an attacker or a normal user can reach. Defense in depth, hardening and theoretical attacks with no reachable path are MEDIUM at most.

Examples, so the same defect gets the same level each time:

- HIGH example: changing the id in the URL returns another user's record.
- HIGH example: a file name from the request is joined to a path unchecked, so `../` reads outside the folder.
- HIGH example: an API token is written to the log on every request.
- MEDIUM example: login has no attempt limit, but passwords are stored with a slow hash.
- MEDIUM example: a webhook checks its signature but accepts the same delivery twice.
- LOW example: a security header is missing on a page that shows no user data.
- LOW example: an admin-only page shows a stack trace on error.

For each finding, state what could happen, who or what is affected, and the fix.
