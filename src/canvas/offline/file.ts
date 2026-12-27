/** Shared writer for the CLI and Save a copy. Assemble from data every time.
 * No controls, edits in progress, file handles or mutated DOM are serialized. */
import { serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { CANVAS_IO_LIMITS } from '../io/limits.js';
import { prepareDrawing, read } from '../sdk/drawing.js';
import { styles } from './styles.js';

export type StoredFonts = Record<string, string>;
export interface Payload {
  source: string;
  fonts: StoredFonts;
  /** Identity of this copy. Native design and layer IDs never change. */
  id: string;
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}

const utf8 = new TextEncoder();

/** Substitute stored containers for rendering only. All other bytes stay intact. */
export function localDesign(payload: Payload) {
  const doc = read(payload.source).document;
  if (!doc.assets || !Object.keys(payload.fonts).length) return doc;
  const assets = Object.fromEntries(
    Object.entries(doc.assets).map(([id, asset]) => {
      const data = payload.fonts[asset.sha256];
      if (!data || !asset.mime.startsWith('font/')) return [id, asset];
      const bytes = decodeBase64(data);
      return [id, { ...asset, data, size: bytes.length, sha256: sha256Bytes(bytes) }];
    }),
  );
  return read(serializeDesign({ ...doc, assets })).document;
}

/** The offline controls move layers and edit text. Assets are immutable there.
 * Restore original compressed containers for every native and editable copy. */
export function nativeSource(original: DesignDocument, edited: string) {
  if (!original.assets) return edited;
  const doc = read(edited).document;
  const source = serializeDesign({ ...doc, assets: original.assets });
  read(source);
  return source;
}

export function checkSize(bytes: number) {
  if (bytes > CANVAS_IO_LIMITS.documentBytes)
    throw new Error(
      'This editable copy exceeds the 64 MiB document limit. Split the design or reduce embedded pictures.',
    );
}

export function assemble(payload: Payload, runtime: string) {
  const doc = localDesign(payload);
  const { svg, warnings } = prepareDrawing(doc, true);
  const data = JSON.stringify(payload).replaceAll('<', '\\u003c');
  const preview = utf8.encode(svg);
  checkSize(data.length + runtime.length + 4 * Math.ceil(preview.length / 3));
  const hash = sha256Bytes(utf8.encode(runtime));
  const signature = btoa(hash.replace(/../gu, (p) => String.fromCharCode(Number.parseInt(p, 16))));
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-${signature}'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Canvas · Editable copy</title><link rel="icon" href="data:,">
<style>${styles}</style>
</head>
<body>
<main>
<header><div class="brand"><svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="currentColor"/><path d="M8 23 16 8l8 15h-5l-3-6-3 6Z" fill="var(--paper)"/></svg>Canvas</div><span>Editable copy</span></header>
<p id="notice">This file includes the full design, hidden layers and assets. Share a published frame instead.</p>
<p id="print-note"></p>
<img id="preview" src="data:image/svg+xml;base64,${base64(preview)}" alt="Design preview">
<div id="editor" hidden></div>
<section aria-label="Files" hidden id="files">
<div class="controls">
<button id="copy" disabled>Save a copy</button>
<button id="download" disabled>Download editable HTML</button>
<button id="source">Download .akdesign</button>
</div>
<div class="controls" id="publication" hidden><label for="frame">Frame</label><select id="frame"></select><button id="publish">Publish HTML</button></div>
</section>
<p id="status" role="status">Preview only. Enable JavaScript in a current browser to edit this file.</p>
<details id="details" hidden><summary>Editing and export limits</summary><p id="support"></p><p>Drag free layers, nudge with arrow keys or edit plain text. Apply text before saving. Use Canvas Studio for rich text, adding layers and asset changes. Copies exclude history. This tab does not save automatically.</p><ul id="warnings"></ul></details>
</main>
<script type="application/json" id="ak-canvas-source">${data}</script>
<script id="ak-canvas-editor">${runtime}</script>
</body>
</html>
`;
  const bytes = utf8.encode(html).length;
  checkSize(bytes);
  return { html, bytes, warnings };
}
