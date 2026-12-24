/**
 * WOFF and WOFF2 decompression for the page compiler, which also runs in a
 * browser and a Worker and so imports no Node module. A pinned copy stores its
 * fonts uncompressed and needs none. A copy that still holds a compressed one
 * needs the runtime's built-in zlib, and is refused with the way out without it.
 */

import type { FontDecompressors } from '../text/font-container.js';
import { readStoredBrotli } from './stored-fonts.js';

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
      'this compressed font needs Node 20.16 or newer here; pin the frame again with `ak-render canvas frame refresh`, or add the font to the design as TTF or OTF',
    );
  return found;
}

const limit = (maxBytes: number) => ({ maxOutputLength: Math.max(1, maxBytes) });

export const runtimeDecompressors: FontDecompressors = {
  inflate: (data, maxBytes) => zlib().inflateSync(data, limit(maxBytes)),
  brotli: (data, maxBytes) =>
    readStoredBrotli(data, maxBytes) ?? zlib().brotliDecompressSync(data, limit(maxBytes)),
};
