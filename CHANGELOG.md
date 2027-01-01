# Changelog

## 0.1.2 — 2027-01-01

- Sign Apple Silicon and Intel apps with Developer ID and notarize both the
  apps and disk images with Apple. Verify the stapled tickets before publication.
- Add permanent [download links](https://magi.bvlt.run/#download) with the
  current version, signing status, checksums, release notes and matching source.

## 0.1.1 — 2026-12-31

- Show one question at a time in the composer on web, desktop and iOS. Review
  choices, add a custom answer and submit the whole set together.
- Add short option labels and descriptions while keeping pending questions
  answerable from previous clients.
- Move Magi Cloud to `https://cloud.magi.bvlt.run`. Select the new address and
  sign in with the same account to reconnect. Local data stays on your device.
- Add the product site and searchable guides in four languages at `https://magi.bvlt.run`.
- Update transitive build dependencies `ws` and `js-yaml` for security fixes.

## 0.1.0 — first public preview

- Released the local, Cloud, web, desktop and native iOS sources under AGPL-3.0-only.
- Added a versioned source link to Settings and the server health response.
- Included provider switching, conversation search, optional memory, questions,
  suggestions, and remote MCP with OpenFolio approval previews.
- Added public checks and desktop distributions for macOS arm64/x64,
  Windows x64 and Linux x64, with third-party notices and checksums.
- Updated dependency pins and removed the web build's dependency on the shadcn CLI.

Check the release notes for signing status. There is no public iOS binary in this release.
