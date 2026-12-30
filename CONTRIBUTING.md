# Contributing to Magi

Start with [README](README.md), [architecture](DESIGN.md) and the repository
[engineering guide](AGENTS.md). Use a fork, branch from `develop` and open a PR
against `develop`. Maintainers promote reviewed changes from `develop` to `main`.
For private reports, use [SECURITY.md](SECURITY.md).

```sh
pnpm install --frozen-lockfile
pnpm dev
pnpm format:check
pnpm check
pnpm audit --audit-level high
```

Use Node and pnpm versions pinned in the repository. Run the focused package's
tests while iterating. For chat changes, install Playwright browsers with
`pnpm --filter @magi/local exec playwright install chromium webkit` and run
`MAGI_E2E_WEBKIT=1 pnpm --filter @magi/local e2e interactions.spec.ts` after
building. See [offline acceptance](README.md#offline-acceptance-and-ci) for more.
Use disposable local data and offline fixtures. Never commit production values.

Keep PRs focused. Explain user impact, tests and known limitations. Include
screenshots without personal data for UI changes. Consider old clients,
server switching, accessibility, localization, recovery and attachment limits.
Use Conventional Commit subjects such as `fix(chat): preserve pending answers`.

Submit original work or material you have permission to contribute. By contributing
you agree to license your contributions under [AGPL-3.0-only](LICENSE).
Identify upstream work, retain notices and document any additional requirements.
Follow the [code of conduct](CODE_OF_CONDUCT.md).
