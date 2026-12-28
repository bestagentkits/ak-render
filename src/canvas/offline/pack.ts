import { serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import { documentIdFrom } from '../../document/document-identity.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { storedFont } from '../bridge/stored-fonts.js';
import { probeImage } from '../image/probe.js';
import { CANVAS_IO_LIMITS } from '../io/limits.js';
import { read } from '../sdk/drawing.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import type { Payload, StoredFonts } from './file.js';

/** Keep original font containers in the source. Only the offline renderer
 * uses an additional stored form when the browser cannot decompress them. */
function portableFonts(doc: DesignDocument): StoredFonts {
  const fonts: StoredFonts = {};
  let carried = 0;
  for (const [id, asset] of Object.entries(doc.assets ?? {})) {
    if (!asset.data) throw new Error(`Include the bytes for asset ${id} in the design.`);
    if (asset.mime.startsWith('image/')) {
      const picture = probeImage(decodeBase64(asset.data));
      if (!picture.ok) throw new Error(`Picture ${id}: ${picture.message}`);
    }
    if ((asset.mime === 'font/woff' || asset.mime === 'font/woff2') && !fonts[asset.sha256]) {
      const bytes = storedFont(decodeBase64(asset.data), nodeDecompressors);
      carried += bytes.length;
      if (carried > CANVAS_IO_LIMITS.documentBytes)
        throw new Error('Too much font data. Remove unused fonts.');
      fonts[asset.sha256] = Buffer.from(bytes).toString('base64');
    }
  }
  return fonts;
}

export function pack(document: DesignDocument): Payload {
  const source = serializeDesign(document);
  const doc = read(source).document;
  const fonts = portableFonts(doc);
  return { source, fonts, id: documentIdFrom(`canvas|${doc.id}`) };
}
