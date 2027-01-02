# Security and data handling

Do not attach keys, private projects, session transcripts, local databases or backups to public issues or QQ groups. Use public or synthetic reproductions for ordinary bugs.

GitHub private vulnerability reporting is enabled for EA-Studio-SHARK/fuel-free (verified 2027-01-02). For security or privacy vulnerabilities, use https://github.com/EA-Studio-SHARK/fuel-free/security/advisories/new and verify the recipient before sharing only the necessary redacted details. For other sensitive requests, first ask for a private channel without posting details publicly. No dedicated mailbox or response-time guarantee is provided; the QQ group is public.

Windows FUEL database API keys use DPAPI for the current OS user. Successful access migrates legacy plaintext. Old backups, SQLite free pages and journals can retain earlier plaintext. The macOS candidate encrypts relay keys with AES-GCM using a random key in the user’s Keychain. A denied read or failed migration does not fall back to plaintext. Uninstall preserves this key for reinstalls. Remaining platforms retain plaintext keys. This is storage protection, not isolation from programs under the same user.

External client configuration is a separate boundary. Explicitly applying client settings can write plaintext keys or gateway tokens into Claude Code settings, Codex config.toml AND auth.json, Gemini .env and timestamped backups. FUEL database protection does not protect those files. POSIX writes/backups are restricted to the current user; Windows relies on the target profile ACLs. Restoring a Codex backup may affect both files.

Moving a protected profile to another OS user or machine requires entering provider keys again. Decryption/protection failure must preserve stored values. Official Harness credentials remain managed by the host.

Provider requests send authentication and contents to the selected endpoint. Automatic public pricing checks, if enabled, use only the fixed official public page without provider keys or project content. A local gateway binds to loopback and has its own token.

For accidental disclosure, revoke/rotate affected provider credentials, restrict further sharing and review controlled copies. Deleting a post or uninstalling FUEL does not revoke a provider key or erase every backup.

See docs/data-lifecycle.zh.md and docs/reporting-and-incidents.zh.md for scoped deletion, rights requests and incident steps. This is a personally maintained free open-source project, without a company or paid service. GitHub private vulnerability reporting is available for security issues; no dedicated mailbox or response-time commitment is offered.
