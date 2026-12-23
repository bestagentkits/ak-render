/** Run a text test with both kinds of line ending a file is written with. */

import { expect } from 'vitest';

export const ENDINGS = [
  ['LF', '\n'],
  ['CRLF', '\r\n'],
] as const;

export const withEnding = (text: string, eol: string) => text.replace(/\r?\n/gu, eol);

/** The text with LF, after checking that every one of its lines ends with `eol`. */
export function asLf(text: string, eol: string): string {
  expect(text).toBe(withEnding(text, eol));
  return withEnding(text, '\n');
}
