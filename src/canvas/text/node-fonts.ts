/** The Node decompressors for local font files. The only Node import in canvas text. */
import { brotliDecompressSync, inflateSync } from 'node:zlib';
import type { FontDecompressors } from './font-container.js';

export const nodeDecompressors: FontDecompressors = {
  inflate: (data, maxBytes) => inflateSync(data, { maxOutputLength: Math.max(1, maxBytes) }),
  brotli: (data, maxBytes) =>
    brotliDecompressSync(data, { maxOutputLength: Math.max(1, maxBytes) }),
};
