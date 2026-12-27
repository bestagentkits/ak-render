# Third-party notices

AK Render bundles a curated subset of glyphs from the icon packs below. Each
glyph is imported at build time from a pinned `@iconify-json/*` package by
`scripts/generate-icons.mjs` (`pnpm icons:generate`); the compiler never reads
a pack, a CDN or the network at render time. A page embeds only the glyphs it
uses, as same-document SVG symbols.

`ak-render icons packs` prints the same metadata, and `ICON_PACKS` in
`src/icons/icon-packs.ts` is the machine-readable record.

| Pack | Source package | Version | License | Copyright |
| --- | --- | --- | --- | --- |
| Lucide | `@iconify-json/lucide` | 1.2.143 | ISC | Lucide Contributors |
| Phosphor | `@iconify-json/ph` | 1.2.2 | MIT | Phosphor Icons |
| Tabler Icons | `@iconify-json/tabler` | 1.2.42 | MIT | Paweł Kuna |
| Pixelarticons | `@iconify-json/pixelarticons` | 1.2.10 | MIT | Gerrit Halfmann |
| Codicons | `@iconify-json/codicon` | 1.2.74 | CC BY 4.0 | Microsoft Corporation |

## Three.js

Pages that use a 3D block (`scene-3d` and the other `*-3d` blocks) inline the
shared 3D runtime, which bundles [three.js](https://threejs.org) 0.170.0 (MIT,
© 2010-2024 three.js authors). `scripts/generate-three-runtime.mjs`
(`pnpm three:generate`) builds it from the pinned devDependency into
`src/blocks/three/three-runtime.generated.ts`; each emitted page keeps the
license line. A page without a 3D block ships none of it. License:
https://github.com/mrdoob/three.js/blob/dev/LICENSE

## Tiptap and ProseMirror

A page compiled with `editable: true` (`ak-render --editable`) inlines the
block editor runtime, which bundles [Tiptap](https://tiptap.dev) 3.35.2
(`@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`; MIT, © 2025 Tiptap GmbH)
and the ProseMirror packages it pins (MIT, © Marijn Haverbeke and others),
with `linkifyjs` (MIT, © Hypercontext), `orderedmap`, `rope-sequence` and
`w3c-keyname` (MIT, © Marijn Haverbeke). `scripts/generate-editor-runtime.mjs`
(`pnpm editor:generate`) builds it from the pinned devDependencies into
`src/editor/editor-runtime.generated.ts`; each editable page keeps the license
line. A page compiled without `editable` ships none of it. Licenses:
https://github.com/ueberdosis/tiptap/blob/main/LICENSE.md and
https://github.com/ProseMirror/prosemirror/blob/master/LICENSE

## Fonts for 3D text

The `text-3d` block draws glyph outlines from static instances of Bricolage
Grotesque (800) and Fraunces (700), SIL Open Font License 1.1, taken unmodified
from their Fontsource packages into `assets/fonts/<family>/outline-*.woff`. The
licence and copyright are in each family's `OFL.txt`. `pnpm fonts:generate`
converts them to outline data; the fonts are not sold on their own.

## MCP Skills extension schema

`fixtures/mcp/ext-skills-beta.schema.json` is the MCP Skills extension's JSON
Schema, copied unmodified from
[`modelcontextprotocol/ext-skills`](https://github.com/modelcontextprotocol/ext-skills)
`schema/beta/schema.json` at commit `c040fe23ec084fbb540390f994a50c8c75e72f7b`.
It is a test fixture only: the compiler, the CLI and the Worker never load it.
Copyright 2026 Model Context Protocol a Series of LF Projects, LLC, licensed
under the Apache License 2.0. The licence text is in
`fixtures/mcp/LICENSE-ext-skills`; upstream:
https://github.com/modelcontextprotocol/ext-skills/blob/c040fe23ec084fbb540390f994a50c8c75e72f7b/LICENSE

## Unicode line breaking data

The canvas text engine decides where a line may break beside wide characters
from a table of code point ranges in `src/canvas/text/line-break-classes.ts`,
listed from the `Line_Break` and `General_Category` properties of the Unicode
15.0 Character Database. `tests/unit/canvas-text-line-breaks.test.ts` compares
the table with that data. The data is used under the Unicode License v3:

```text
UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 1991-2022 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```

## Attribution

Codicons © Microsoft Corporation, licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The glyphs are
reduced to the subset used by the compiler and normalised to `currentColor`;
no other change is made.

Lucide, Phosphor, Tabler Icons and Pixelarticons are distributed under the ISC
and MIT licenses of their authors; their license texts are at:

- Lucide: https://github.com/lucide-icons/lucide/blob/main/LICENSE
- Phosphor: https://github.com/phosphor-icons/core/blob/main/LICENSE
- Tabler Icons: https://github.com/tabler/tabler-icons/blob/master/LICENSE
- Pixelarticons: https://github.com/halfmage/pixelarticons/blob/master/LICENSE
- Codicons: https://github.com/microsoft/vscode-codicons/blob/main/LICENSE

Pixelarticons Premium is not used; only the free MIT set is bundled.

## Phone pairing

The `present` command uses [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)
2.0.4 (MIT, © 2009 Kazuhiko Arase) to encode private invitations locally.
Only the browser test uses [jsQR](https://github.com/cozmo/jsQR) 1.4.0
(Apache-2.0) to read the generated image.
