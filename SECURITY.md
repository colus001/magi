# Security policy

Security fixes target the current public release and `main`. Older private
previews are unsupported. Verify release checksums and review signing status.

## Report privately

Use [GitHub private vulnerability reporting](https://github.com/colus001/magi/security/advisories/new).
Do not open a public issue or PR containing a vulnerability or personal data.
Include the version or commit, OS, deployment mode, impact and a minimal
reproduction using an isolated local instance and synthetic data. Exclude
tokens, secrets, cookies, database dumps, real prompts and unredacted logs.
Please allow time for assessment and a coordinated fix before disclosure.

Do not test third-party services, other accounts or the hosted instance.
If a credential is exposed, revoke or rotate it at its issuer immediately.
Removing a commit does not invalidate a credential.

## Operating safely

- Keep the personal API private. Anyone who can reach it can use local credentials.
  For multiple owners, configure Cloud with TLS and independent account storage.
- Keep service account files and encryption keys outside the checkout. Restrict
  filesystem permissions and test restoring encrypted backups.
- Treat generated text, attachments, pages and tool results as untrusted.
  Only trust MCP read automation for services you control or have reviewed.
  Check the exact target and data before allowing changes.
- Keep diagnostics disabled unless needed. Review [data flows](docs/privacy.md)
  before connecting Desktop, a provider or a new server.
- Release builds use a locked dependency graph. Monitor upstream advisories
  for Electron, the Node runtime and native libraries as well as JavaScript packages.
