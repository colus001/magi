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
  [KaTeX](licenses/KaTeX.txt) is distributed under the MIT license. Web and site builds
  include Vite's third-party license inventory under `licenses/dependencies.txt`.
- The site uses [Wrangler](https://github.com/cloudflare/workers-sdk) (MIT OR Apache-2.0)
  as a development and deployment tool.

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

The build tools also use these MIT-licensed dependencies:

- js-yaml 4.3.3: Copyright (C) 2011-2015 by Vitaly Puzrin
- ws 7.5.16: Copyright (c) 2011 Einar Otto Stangvik <einaros@gmail.com>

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

Source downloads for the covered native libraries in the 0.1.0, 0.1.1 and 0.1.2 desktop builds:

- [libvips 8.18.8](https://github.com/libvips/libvips/releases/download/v8.18.8/vips-8.18.8.tar.xz)
- [GLib 2.91.0](https://download.gnome.org/sources/glib/2.91/glib-2.91.0.tar.xz)
- [libexif 0.6.26](https://github.com/libexif/libexif/releases/download/v0.6.26/libexif-0.6.26.tar.xz)
- [libheif 1.23.7](https://github.com/strukturag/libheif/releases/download/v1.23.7/libheif-1.23.7.tar.gz)
- [librsvg 2.63.4](https://download.gnome.org/sources/librsvg/2.63/librsvg-2.63.4.tar.xz)
- [Pango 1.58.2](https://download.gnome.org/sources/pango/1.58/pango-1.58.2.tar.xz)
- [FriBidi 1.0.18](https://github.com/fribidi/fribidi/releases/download/v1.0.18/fribidi-1.0.18.tar.xz)
- [proxy-libintl 0.5](https://github.com/frida/proxy-libintl/archive/0.5.tar.gz)
- [Cairo 1.18.6](https://cairographics.org/releases/cairo-1.18.6.tar.xz)

Use the [macOS and Linux build recipe](https://github.com/lovell/sharp-libvips/blob/v1.3.5/build/posix.sh)
for the patches and compilation flags, or the [Windows build tree](https://github.com/libvips/build-win64-mxe/tree/v8.18.8)
and [Windows packaging script](https://github.com/lovell/sharp-libvips/blob/v1.3.5/build/win.sh).

Before redistributing another build, review the actual shipped dependencies,
preserve their notices and make the required corresponding sources available.
The mobile source and Metro export do not grant rights to Apple SDKs, signing
services, model accounts or any third-party service.
