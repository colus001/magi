# Third-Party Notices

Copyright © 2026 Magi contributors. Original Magi work is available under the
[GNU Affero General Public License, version 3 only](LICENSE), without warranty.
The following notices and the upstream licenses of individual components remain in effect.

## Hena

Magi's `@magi/llm` package contains selected copied and adapted portions of
Hena from `https://github.com/hena-agent/workspace.git`. The complete source
provenance, classifications, hashes, and adaptations are recorded in
`UPSTREAM.md`.

The following is the exact Hena root `LICENSE` notice:

MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

No recorded HTTP fixtures were copied as part of this extraction. Licenses for
ordinary package dependencies remain governed by those dependencies.

## User interface

- Magi modified the conversation, message, reasoning and shimmer components in
  `apps/web/src/components/ai-elements` for this application. AI Elements:
  Copyright 2023 Vercel, Inc. Licensed under the [Apache License, Version 2.0](licenses/Apache-2.0.txt).
- `apps/web/src/components/ui` and related Tailwind variants include adaptations of
  shadcn/ui. Copyright (c) 2023 shadcn. [MIT notice](licenses/shadcn.txt).
- [Geist](licenses/Geist.txt) is distributed under the SIL Open Font License 1.1.
  [KaTeX](licenses/KaTeX.txt) is distributed under the MIT license. Web builds
  include Vite's third-party license inventory under `licenses/dependencies.txt`.

## Native distributions

Desktop packages include Electron's MIT license and Chromium's notices in
`resources/licenses/electron` (`Contents/Resources` on macOS). The dependency
versions and integrity values are recorded in `pnpm-lock.yaml`. Exact Electron
sources and build instructions are at [electron/electron](https://github.com/electron/electron/tree/v44.13.3).

The following desktop dependencies use the MIT permission and warranty terms
printed above, with their respective copyright notices:

- pg-types: Copyright (c) 2014 Brian M. Carlson
- pgpass: Copyright (c) 2013-2016 Hannes Hörl
- msgpackr-extract native packages: Copyright (c) 2020 Kris Zyp
- @tokenizer/token: Copyright (c) 2020-2026 Borewit

Sharp is distributed under Apache-2.0. Its native libraries include dynamically
linked LGPL components. See [component notices](licenses/sharp-libvips.txt),
[LGPLv3](licenses/LGPL-3.0.txt) and [GPLv3](licenses/GPL-3.0.txt).
The [sharp-libvips v1.3.5 build tree](https://github.com/lovell/sharp-libvips/tree/v1.3.5)
contains build scripts, patches and source locations. The native package's
`versions.json` identifies the library versions for the target platform.
The [sharp v0.35.6 source](https://github.com/lovell/sharp/tree/v0.35.6)
includes its native binding. You may replace or rebuild the shared libraries and
debug modifications under the applicable licenses. Rebuild Magi with your
replacement libraries and your own signing identity when required by the OS.

Before redistributing another build, review the actual shipped dependencies,
preserve their notices and make the required corresponding sources available.
The mobile source and Metro export do not grant rights to Apple SDKs, signing
services, model accounts or any third-party service.
