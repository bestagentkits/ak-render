/**
 * Read a file that will be written back.
 *
 * Decoding as `utf8` turns every byte it cannot read into U+FFFD, so saving
 * such a text would destroy what the author wrote. A file that is not UTF-8 is
 * refused instead. A byte order mark is kept, as `readFileSync` keeps it.
 */

import { readFileSync } from 'node:fs';

export function readUtf8File(file: string): string {
  const bytes = readFileSync(file);
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new TypeError(
      `${file} is not UTF-8 text, so it was left untouched; save it as UTF-8 and try again`,
    );
  }
}
