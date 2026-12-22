/**
 * Space as Markdown counts it: spaces, tabs and line endings. `trim()` and
 * `\s` also take no-break spaces and form feeds, which the parser reads as
 * text, so what decides where a block ends uses these.
 */

const SPACE = /^[ \t\r]*$/u;
const gap = (character: string | undefined) =>
  character === ' ' || character === '\t' || character === '\r' || character === '\n';

export const isBlank = (line: string): boolean => SPACE.test(line);

/** Where the text starts and ends; loops, since an end pattern backtracks. */
function bounds(text: string): [number, number] {
  let from = 0;
  let to = text.length;
  while (from < to && gap(text[from])) from += 1;
  while (to > from && gap(text[to - 1])) to -= 1;
  return [from, to];
}

export const trimSpace = (text: string): string => text.slice(...bounds(text));
export const trimSpaceStart = (text: string): string => text.slice(bounds(text)[0]);
export const trimSpaceEnd = (text: string): string => {
  let to = text.length;
  while (to > 0 && gap(text[to - 1])) to -= 1;
  return text.slice(0, to);
};

/** A run of one character taken off both ends. */
export function trimRuns(text: string, character: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && text[from] === character) from += 1;
  while (to > from && text[to - 1] === character) to -= 1;
  return text.slice(from, to);
}
