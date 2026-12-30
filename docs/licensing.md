# Using and distributing Magi

Magi is free software. You may use, study, modify and redistribute it under
[GNU AGPL version 3 only](../LICENSE), including commercially. It comes without
any warranty, including merchantability or fitness for a particular purpose.
The license text governs. This checklist is a practical guide.

1. Retain copyright, permissions, warranty disclaimers and [third-party notices](../THIRD_PARTY_NOTICES.md).
   Mark modified versions prominently with changes and dates. Keep appropriate legal
   notices in interactive interfaces.
2. For a modified version supporting network interaction, prominently offer every
   remote user the Corresponding Source of that version, free of charge, by
   a customary download method (section 13). Provide matching source for object
   code distributions under section 6, including installation information when required.
3. Publish the exact revision, including local patches, dependency manifests,
   lockfile, prompts, schemas, build and installation scripts. Publish it alongside
   downloads. Never include real credentials, signing material, customer data or logs.
4. Before building a fork, point `magiSourceUrl` in `packages/chat/src/contracts.ts`
   at your own publicly readable source tag. Update the source-link assertion and
   repository links. Ensure the tag matches **all** deployed changes. If your server
   differs from the UI, also display your server's source prominently to remote users.
   Test the link from a signed-out browser. Do not direct users of a modified service
   to an unrelated upstream revision.
5. Review bundled and native licenses for each target. Preserve access to the
   sources for corresponding binaries, including covered third-party components.
   Review app store terms before submission; avoid additional restrictions on users.

The [repository](https://github.com/colus001/magi) contains the web, server, desktop,
mobile and shared package sources. Releases use `desktop-vX.Y.Z` tags. Follow the
[build guide](../README.md#development) and [mobile guide](../apps/mobile/README.md).
The name and logo identify the project; the software license does not grant an
endorsement or rights to another party's trademarks. Distinguish unofficial builds.
