/**
 * Words for movement, selection and deletion: a word is a stretch without
 * white space, so Vietnamese syllables are words and punctuation stays with
 * them. One rule serves all three, and it does not follow the runtime.
 */
import { boundaryIndex, graphemeBoundaries } from '../../graphemes.js';

const SPACE = /^\s+$/;
const NEWLINE = /^(?:\r\n|[\n\r\v\f\u0085\u2028\u2029])$/;

/** The boundary one word away from `bounds[index]`, over any space in between. */
export function wordEdge(
  text: string,
  bounds: readonly number[],
  index: number,
  step: -1 | 1,
): number {
  const space = (i: number): boolean => SPACE.test(text.slice(bounds[i], bounds[i + 1] as number));
  let at = index;
  const cluster = () => (step < 0 ? at - 1 : at);
  while (bounds[at + step] !== undefined && space(cluster())) at += step;
  while (bounds[at + step] !== undefined && !space(cluster())) at += step;
  return bounds[at] as number;
}

/** Where word-wise movement or deletion from `offset` ends up. */
export function wordBoundary(text: string, offset: number, step: -1 | 1): number {
  const bounds = graphemeBoundaries(text);
  let index = boundaryIndex(bounds, offset);
  // Going back from inside a character starts after it.
  if (step < 0 && (bounds[index] as number) < offset) index += 1;
  return wordEdge(text, bounds, index, step);
}

/**
 * What a double click at `offset` selects: the word, the run of spaces, or the
 * one line break there.
 */
export function wordRangeAt(text: string, offset: number): [number, number] {
  const bounds = graphemeBoundaries(text);
  const last = bounds.length - 2;
  if (last < 0) return [0, 0];
  const at = Math.max(0, Math.min(last, boundaryIndex(bounds, offset)));
  const kind = (i: number): 'break' | 'space' | 'word' => {
    const cluster = text.slice(bounds[i], bounds[i + 1] as number);
    return NEWLINE.test(cluster) ? 'break' : SPACE.test(cluster) ? 'space' : 'word';
  };
  const wanted = kind(at);
  let from = at;
  let to = at;
  if (wanted !== 'break') {
    while (from > 0 && kind(from - 1) === wanted) from -= 1;
    while (to < last && kind(to + 1) === wanted) to += 1;
  }
  return [bounds[from] as number, bounds[to + 1] as number];
}
