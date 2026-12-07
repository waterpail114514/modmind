# Third-Party Notices

## @streamparser/json

Conversation history paging uses `@streamparser/json` 0.0.26 to validate JSON incrementally.
Upstream: https://github.com/juanjoDiaz/streamparser-json

Copyright (c) 2020 Juanjo Diaz

Provided under the MIT License; the MIT permission and warranty text reproduced
in the React Zoom Pan Pinch section below applies.

## Driver.js

Interactive first-run tutorials use Driver.js 1.9.0 for spotlights, positioning,
scroll tracking and keyboard focus. The library is bundled locally and does not
require a network connection. Upstream: https://github.com/nilbuild/driver.js

Copyright (c) Kamran Ahmed

Provided under the MIT License; the MIT permission and warranty text reproduced
in the React Zoom Pan Pinch section below applies.

## node-semver

Isolated server fixture dependency checks use `semver` 7.8.5.
Upstream: https://github.com/npm/node-semver

The ISC License

Copyright (c) Isaac Z. Schlueter and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR
IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

## Ajv

Native feature plugin action schemas are validated by Ajv 8.20.0.
Upstream: https://github.com/ajv-validator/ajv

Copyright (c) 2015-2021 Evgeny Poberezkin

Provided under the MIT License; the MIT permission and warranty text reproduced
in the React Zoom Pan Pinch section below applies.

## LobeHub Icons

The Codex brand path in `src/renderer/src/components/AgentBrandIcon.tsx`
is adapted from LobeHub Icons (`packages/static-svg/icons/codex.svg`).
Upstream: https://github.com/lobehub/lobe-icons

Copyright (c) 2023 LobeHub

Provided under the MIT License; the MIT permission and warranty text reproduced
in the React Zoom Pan Pinch section below applies. Brand marks remain the property
of their respective owners.

## React Zoom Pan Pinch

Image previews use `react-zoom-pan-pinch` 4.2.0, provided under the MIT License.
Upstream: https://github.com/BetterTyped/react-zoom-pan-pinch

Copyright (c) 2019 prc5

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

## Three.js

Resource model previews use the existing Three.js 0.180.0 dependency and its
upstream OrbitControls. Project: https://github.com/mrdoob/three.js

Copyright © 2010-2025 three.js authors. Three.js is provided under the MIT
License; the MIT permission and warranty text reproduced above applies.

## PDF.js

Read-only PDF text extraction uses Mozilla PDF.js (`pdfjs-dist` 4.10.38),
licensed under Apache-2.0. Its license and bundled font/CMap notices are retained
in the dependency distribution. Project: https://github.com/mozilla/pdf.js

## Gradle Wrapper

ModMind bundles the unmodified Gradle Wrapper scripts and JAR from Gradle 9.2.1 so
new and migrated projects can use their pinned Gradle distribution. Gradle is provided
under the Apache License 2.0. Upstream metadata, SHA-256 checksums, and the license are
retained under `vendor/gradle-wrapper`.

- Project: https://github.com/gradle/gradle/tree/v9.2.1
- License: Apache-2.0

## Blockbench

ModMind includes an unmodified offline copy of the official Blockbench Web application.

- Version: 5.1.4
- Upstream commit: `8fe8d9d9568de8233d77cd592744acad495d46b0`
- Project: https://github.com/JannisX11/blockbench
- License: GNU General Public License v3.0 or later

The upstream license, source metadata, build instructions, and file checksums are retained
under `vendor/blockbench`. Distribution of ModMind must preserve these materials and make
the corresponding Blockbench source available as required by its license. The licensing of
the combined distributed application should be reviewed before a public release.

## Forma

The model-studio plugin bundles the Forma 0.4.5 WebAssembly engine and JavaScript
bindings for offline parametric modeling. The upstream package is `forma-3d`
by wrong-nebula, licensed under GPL-3.0-or-later.

- Source and build instructions: https://github.com/wrong-nebula/forma/tree/v0.4.5
- Distribution: https://www.npmjs.com/package/forma-3d/v/0.4.5

## XMCL Launcher Core

The optional `shader-testing` feature also bundles `@xmcl/core` 2.15.1
for installed Fabric metadata and isolated client launch. It includes the
upstream MIT license in its assets. The ModMind shader session Java adapter
is independent AGPL-3.0-only source; it does not copy the handed-off Cleartrail
agent or modify game JARs.

ModMind's optional `testing` feature bundles `@xmcl/core` and `@xmcl/installer`
for Minecraft metadata parsing, dependency installation, Fabric installation,
and process launch. These packages are build dependencies, not core application
runtime dependencies. The core retains managed Java/build support and uses
`@xmcl/asm` to read legacy Forge annotations from Java class files. The XMCL
packages are provided by the Voxelum project; the ASM port retains the upstream
BSD-3-Clause license and notices.

## HeadlessMC

The optional HeadlessMC smoke-test action downloads the official pinned HeadlessMC launcher
release at first use, verifies its published SHA-256 digest, and stores it in the user's
application-data directory. It is not bundled with ModMind. HeadlessMC is provided under
the MIT License by the HeadlessHQ contributors.

- Version: 2.10.0
- Project: https://github.com/headlesshq/headlessmc
- License: MIT

## ServerPackCreator

The optional testing feature invokes the unmodified, pinned ServerPackCreator CLI
release supplied by `server-pack-runtime` and `server-pack-runtime-data`. These
optional dependency packages contain two slices of the original JAR; the runtime
reassembles and verifies its size and SHA-256 before use. The application verifies
the JAR's SHA-256 before every invocation. It is no longer included in core installer
resources. Upstream notices and checksums are retained in both feature packages
and in the build input directory `resources/server-pack-creator`.

- Version: 8.1.2
- Project: https://github.com/Griefed/ServerPackCreator
- Release: https://github.com/Griefed/ServerPackCreator/releases/tag/8.1.2
- License: LGPL-2.1
- Release SHA-256: `6ecb5f604326a8cb74ede15f667d170e2001cd968ab7f99592a0045ff27b0fca`

## extract-zip

ModMind uses `extract-zip` to unpack the verified Gradle distribution. It is provided
under the BSD-2-Clause License.

## electron-updater

ModMind uses `electron-updater` for signed metadata verification, resumable and
differential application downloads, and NSIS update installation. It is provided under
the MIT License by the electron-builder contributors.

- Project: https://github.com/electron-userland/electron-builder
- License: MIT

## React Virtuoso

ModMind uses the unmodified `Virtuoso` React component for viewport-only rendering
of long local conversation timelines. Conversation history remains complete in the
local ConversationStore journal; virtualization only limits mounted DOM nodes.

- Version: 4.18.13
- Project: https://github.com/petyosi/react-virtuoso
- License: MIT

## yazl

ModMind uses unmodified `yazl` 3.3.1 (MIT, Copyright (c) 2014 Josh Wolfe)
for streaming ZIP and ZIP64 MRPack exports. The package and its upstream license
are included with the application dependencies.

- Project: https://github.com/thejoshwolfe/yazl
- License: MIT

The existing in-memory ZIP helper cannot export large packs with bounded memory;
the existing 7-Zip integration is designed for archive import. yazl provides the
required streaming writer and automatic ZIP64 support as a small JavaScript
dependency (about 58 KiB unpacked, plus buffer-crc32), without staging a second
copy of the pack or downloading a runtime. Existing lock and inventory services
continue to supply pack metadata and verified download sources. No upstream
source modifications are made.

## proper-lockfile

ModMind uses `proper-lockfile` for the advisory inter-process lock around each
append-only conversation journal. The package is used without source changes.

- Version: 4.1.2
- Project: https://github.com/moxystudio/node-proper-lockfile
- License: MIT

## OpenCode and Roo Code storage patterns

The conversation journal adapter follows the upstream append/reconcile conventions
used by OpenCode and Roo Code. No upstream runtime is bundled; the local adapter is
limited to the project storage boundary and keeps this application's existing types.

- OpenCode: https://github.com/anomalyco/opencode (MIT)
- Roo Code: https://github.com/RooCodeInc/Roo-Code (Apache-2.0)

## smol-toml

ModMind uses `smol-toml` to parse Forge and NeoForge mod descriptors according to
the TOML specification. It is provided under the BSD-3-Clause License.

- Project: https://github.com/squirrelchat/smol-toml
- License: BSD-3-Clause

## fzstd

ModMind uses `fzstd` to decompress Zstandard-encoded local Agent requests on
Electron releases whose embedded Node.js runtime does not provide Zstandard.
It is provided under the MIT License by Arjun Barrett.

- Project: https://github.com/101arrowz/fzstd
- License: MIT

## 7zip-bin / 7-Zip

ModMind bundles the `7za` executable from `7zip-bin` for importing common project
archives, including 7z, RAR, CAB, ISO, and compressed TAR variants. 7-Zip is provided
under the GNU LGPL with the upstream unRAR license restriction where applicable.

- Project: https://www.7-zip.org/
- Binary wrapper: https://github.com/develar/7zip-bin

## ffmpeg-static

ModMind uses `ffmpeg-static` to convert imported audio to OGG Vorbis. The packaged
FFmpeg executable is distributed under GPL-3.0-or-later. Its license and build information
are retained beside the executable in the unpacked `node_modules/ffmpeg-static` directory.

- Project: https://github.com/eugeneware/ffmpeg-static
- FFmpeg: https://ffmpeg.org/
- License: GPL-3.0-or-later

## Sound Workspace

ModMind uses Tone.js for local music synthesis and sequencing, @tonejs/midi
for MIDI import and export, and jfxr for game sound-effect synthesis.
Tone.js and @tonejs/midi are distributed under the MIT License; jfxr is
distributed under the BSD-3-Clause License. The installed packages retain
their upstream license files.

- Tone.js: https://github.com/Tonejs/Tone.js
- @tonejs/midi: https://github.com/Tonejs/Midi
- jfxr: https://github.com/ttencate/jfxr

ModMind bundles the unmodified BeepBox 4.2.2 editor and synthesizer from its
official offline release for local music authoring. The files are licensed
under MIT; their license and source checksums are retained in
`resources/renderer-public/beepbox/`.

- BeepBox: https://github.com/johnnesky/beepbox/releases/tag/v4.2.2

The offline Minecraft sound-event catalog in `src/main/data/soundCatalog.json`
is derived from the 1.20.1 and 1.21.1 `sounds.json` and Chinese language data
in InventivetalentDev/minecraft-assets. It contains event names, references,
settings, and subtitles; no Minecraft audio files are bundled. Original game
content remains the property of Mojang Studios.

- Data source: https://github.com/InventivetalentDev/minecraft-assets

## mappings.dev

ModMind can query class and member mapping pages from https://mappings.dev at runtime.
Downloaded indexes and pages are stored as a local cache and are not bundled with the
application. Mapping licenses for each Minecraft version are linked by the upstream site.

## Image Processing

ModMind uses `sharp` for local image decoding, resizing, and nearest-neighbor fallback
processing. Sharp is distributed under the Apache-2.0 license.

ModMind uses React Flow (`@xyflow/react`) for the image workflow canvas under the MIT
license.

ModMind bundles miniPaint v4.14.3 as the embedded manual image editor under the MIT
license. The upstream license, source metadata, archive checksum, and bundled browser
assets are retained under `resources/renderer-public/minipaint`.

- Project: https://github.com/viliusle/miniPaint
- License: MIT

The background-removal action detects and removes a solid background color using the
bundled `sharp` package. It does not perform semantic (AI-based) subject removal.

ModMind includes an embedded TypeScript implementation of the grid detection, refinement,
and sampling algorithm from `perfect-pixel` 0.1.x. The upstream project is MIT licensed.
The embedded implementation is compiled into the application and does not require the
upstream Python package or a separate runtime on the user's machine.

- Project: https://github.com/theamusing/perfectPixel
- License: MIT

## FTB Quests Editor

ModMind uses `ftbq-nbt` to parse and serialize legacy FTB Quests SNBT task books, and
`json5` to read modern JSON5 task books. Both packages are provided under the MIT License.

- ftbq-nbt: https://github.com/Krutoy242/ftbq-nbt
- json5: https://github.com/json5/json5

## AionUi Agent Conversation UI

ModMind's Agent workbench conversation surface is adapted from AionUi's
`ChatLayout`, `MessageList`, `MessageText`, `MessageThinking`,
`MessageToolGroupSummary`, `ConversationPlanBar`, `ThoughtDisplay`, and
`SendBox` components at commit `4f7da7e7243f7696ddb7a558d8187a1803c157b6`.
The copied layout hierarchy and styling are wired to ModMind's existing React
components and Agent event protocol. No AionUi runtime, account, database, or
design-system dependency is bundled.

- Project: https://github.com/iOfficeAI/AionUi
- Copyright: 2025 AionUi (aionui.com)
- License: Apache-2.0
# Minecraft Development server plugin starters

The Bukkit/Velocity lifecycle starter templates are adapted from
https://github.com/minecraft-dev/MinecraftDev at revision
dec3e63ba62b9f6aaea5ad6a21bc011fe087b08c (LGPL-3.0).
Exact upstream files, SHA-256 values, source and license texts are retained in
resources/server-plugin-starters and included with the application resources.
Generated plugin projects and JARs retain template attribution and license texts.

## Model context registry datasets

The bundled model context registry derives numeric model limits from models.dev
and LiteLLM. Source URLs, SHA-256 hashes, and the snapshot date are recorded in
src/main/modelContextRegistry.json. LiteLLM's imported data is outside its
separately licensed enterprise directory.

- models.dev: https://github.com/anomalyco/models.dev — Copyright (c) 2025 models.dev
- LiteLLM: https://github.com/BerriAI/litellm — Copyright (c) 2023 Berri AI

Both datasets are provided under the following MIT License:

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

## Vanilla Item Catalog

The offline item lists in `src/main/data/vanilla-items-*.json` are derived from
PrismarineJS minecraft-data (MIT) and Chinese item names from Mojang's Minecraft
language assets mirrored by misode/mcmeta. Minecraft names and artwork remain
the property of Mojang Studios.

Upstream: https://github.com/PrismarineJS/minecraft-data
Language source: https://github.com/misode/mcmeta

Copyright (c) PrismarineJS contributors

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

## Minecraft Mod MCP

ModMind downloads pinned, SHA-256 verified JARs from langyo/minecraft-mod-mcp v0.3.0 on demand for owned Java mod test clients. The TypeScript MCP adapter in ModMind uses the upstream mod HTTP API; the upstream npm launcher is not bundled.

Upstream: https://github.com/langyo/minecraft-mod-mcp/tree/v0.3.0

ModMind modifies the McpHttpServer class constant to bind only to 127.0.0.1 instead of 0.0.0.0. Patched test JARs retain upstream files and include this license and a modification notice. Source release assets remain unmodified in the download cache.

ModMind also replaces ScreenshotHelper with its own native framebuffer capture
implementation (AGPL-3.0-only), and adapts upstream WindowHelper (MIT) to query
actual framebuffer dimensions. Sources are retained under `resources/minecraft-mcp`;
the generated classes and source hashes are in
`feature-plugins/testing/src/main/nativeMinecraftMcpHelper.json`.

The upstream MIT license is selected from its MIT / Apache-2.0 / CC0 licensing options:

MIT License

Copyright (c) 2025 langyo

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
# Shader Studio Optional Module

The separately installed `studio-shader.mmstudio` bundles @shaderfrog/glsl-parser
7.0.1 (ISC, Andrew Ray) and Three.js 0.180.0 (MIT). Full authorization notices
are included in the module's `assets/licenses/` directory. GLSL parsing and
final-pass sample rendering are local; the module does not bundle Minecraft,
Iris, or any third-party shader pack.

## ModMind Developer Workbench

The optional in-app developer environment bundles a local development kit in
`resources/developer-kit` (distributed as the `developer-kit` extra resource).
Its editor uses the application's Monaco installation. The kit includes the
locked esbuild and TypeScript compiler versions, React preview runtime, Lucide
icons, Ajv schema validation and Archiver ZIP support. Upstream code and
transitive dependency licenses are collected by
`scripts/prepare-developer-kit.mjs` into `THIRD_PARTY_NOTICES.txt`; type packages
also retain their own license files. No external compiler service is required.
See `docs/developer-workbench.zh-CN.md` for versions, compatibility and scope.

## Background Game Control Agent

The optional testing feature embeds ASM 9.11.1 (BSD-3-Clause, INRIA and France
Telecom) inside its Java 8-compatible game control agent. ASM is relocated to
`dev.modmind.gamecontrol.asm` to avoid conflicts with Minecraft loaders. The
pinned upstream artifact and SHA256 are recorded in
`scripts/compile-game-control-agent.mjs`; the complete license is retained in
`resources/game-control/LICENSE-ASM.txt` and in the generated agent JAR.
The bridge does not bundle Minecraft, game assets, or a Java runtime.


## Forge 1.7.2 Java Compatibility

Forge 1.7.2 on Java 8 uses the upstream LegacyJavaFixer 2.0.1 coremod (6,630 bytes), under the MIT license. This optional startup compatibility component does not provide game control. The embedded artifact is pinned to its official Forge Maven SHA256; its license is copied beside the JAR in the owned test instance.

Upstream: https://github.com/MinecraftForge/LegacyJavaFixer
Source revision: 4b28ed9af160b38236be8601b376f96f19f837e4

The MIT License (MIT)

Copyright (c) 2014 LexManos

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

## Lezer Java parser

The item editor uses @lezer/java, @lezer/common, @lezer/lr and @lezer/highlight to read Java registrations offline. [Lezer Java](https://github.com/lezer-parser/java)

MIT License

Copyright (C) 2018, 2020 by Marijn Haverbeke <marijn@haverbeke.berlin> and others

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
