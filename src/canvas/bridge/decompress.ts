/**
 * WOFF and WOFF2 decompression for the page compiler, which also runs in a
 * browser and a Worker and so imports no Node module. Where the runtime has no
 * built-in zlib, a design with such a font is refused with the way out.
 */

import type { FontDecompressors } from '../text/font-container.js';

interface Zlib {
  inflateSync(data: Uint8Array, options: { maxOutputLength: number }): Uint8Array;
  brotliDecompressSync(data: Uint8Array, options: { maxOutputLength: number }): Uint8Array;
}

function zlib(): Zlib {
  const host = (globalThis as { process?: { getBuiltinModule?: (name: string) => unknown } })
    .process;
  const found = host?.getBuiltinModule?.('node:zlib') as Zlib | undefined;
  if (!found)
    throw new Error(
      'WOFF and WOFF2 fonts need Node 20.16 or newer here; add the font to the design as TTF or OTF',
    );
  return found;
}

const limit = (maxBytes: number) => ({ maxOutputLength: Math.max(1, maxBytes) });

export const runtimeDecompressors: FontDecompressors = {
  inflate: (data, maxBytes) => zlib().inflateSync(data, limit(maxBytes)),
  brotli: (data, maxBytes) => zlib().brotliDecompressSync(data, limit(maxBytes)),
};
