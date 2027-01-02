# Security and data handling

Do not attach keys, private projects, session transcripts, local databases or backups to public issues or QQ groups. Use public or synthetic reproductions for ordinary bugs.

A verified private security/privacy contact has not yet been supplied. Until it is confirmed, submit only a minimal request for a private channel without vulnerability details or personal information. If the repository Security page actually offers GitHub private vulnerability reporting, it may be used; availability has not been verified. Do not invent a mailbox or assume the public group is private.

Windows FUEL database API keys use DPAPI for the current OS user. Successful access migrates legacy plaintext. Old backups, SQLite free pages and journals can retain earlier plaintext. Other platforms currently retain plaintext keys. This is storage protection, not isolation from programs under the same user.

External client configuration is a separate boundary. Explicitly applying client settings can write plaintext keys or gateway tokens into Claude Code settings, Codex config.toml AND auth.json, Gemini .env and timestamped backups. FUEL database DPAPI does not protect those files. POSIX writes/backups are restricted to the current user; Windows relies on the target profile ACLs. Restoring a Codex backup may affect both files.

Moving a protected profile to another OS user or machine requires entering provider keys again. Decryption/protection failure must preserve stored values. Official Harness credentials remain managed by the host.

Provider requests send authentication and contents to the selected endpoint. Automatic public pricing checks, if enabled, use only the fixed official public page without provider keys or project content. A local gateway binds to loopback and has its own token.

For accidental disclosure, revoke/rotate affected provider credentials, restrict further sharing and review controlled copies. Deleting a post or uninstalling FUEL does not revoke a provider key or erase every backup.

See docs/data-lifecycle.zh.md and docs/reporting-and-incidents.zh.md for scoped deletion, rights requests and incident steps. This is a personally maintained free open-source project, without a company or paid service. Dedicated private contact and response commitments have not been supplied.
