/**
 * The design's own fonts in the page. The server inflated their tables, since
 * the page cannot do that at once, and the faces are also given to the browser.
 */
import type { DesignDocument } from '../../../design/types.js';
import { createFontRegistry, documentFonts } from '../../text/fonts.js';
import type { FontRegistry } from '../../text/types.js';
import { fontTableKey } from '../model/protocol.js';

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

function base64(data: Uint8Array): string {
  let text = '';
  for (let i = 0; i < data.length; i += 0x8000)
    text += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(text);
}

const added = new Set<string>();

/** The registry that layout and drawing measure with. */
export function fontsFor(
  doc: DesignDocument,
  tables: ReadonlyArray<[string, string]>,
): FontRegistry {
  const inflated = new Map(tables);
  const run = (data: Uint8Array) => {
    const found = inflated.get(fontTableKey(base64(data)));
    if (found === undefined) throw new Error('this font table was not prepared by the server');
    return bytes(found);
  };
  for (const asset of Object.values(doc.assets ?? {})) {
    if (!asset.family || !asset.data || added.has(asset.sha256)) continue;
    added.add(asset.sha256);
    const weight = Array.isArray(asset.weight)
      ? asset.weight.join(' ')
      : String(asset.weight ?? 400);
    const face = new FontFace(asset.family, bytes(asset.data), {
      weight,
      style: asset.fontStyle ?? 'normal',
    });
    // A font the browser cannot read is drawn in a fallback, as layout reports it.
    face.load().then(
      (loaded) => document.fonts.add(loaded),
      () => undefined,
    );
  }
  return createFontRegistry(documentFonts(doc, { inflate: run, brotli: run }).faces);
}
