/**
 * The implicit part of the Unicode Bidirectional Algorithm (UAX #9), one class
 * per grapheme cluster. Direction controls are never applied.
 */

type BidiClass = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'ES' | 'ET' | 'CS' | 'NSM' | 'B' | 'S' | 'N';

/** First match wins. */
const CLASSES: ReadonlyArray<readonly [RegExp, BidiClass]> = [
  [/^[\r\n\v\f\u0085\u2028\u2029]/u, 'B'],
  [/^\t/u, 'S'],
  [/^[\u0660-\u0669\u066b\u066c\u0600-\u0605\u06dd]/u, 'AN'],
  [/^[0-9\u00b2\u00b3\u00b9\u06f0-\u06f9\uff10-\uff19]/u, 'EN'],
  [/^[+\u2212-]/u, 'ES'],
  [/^[#%\u00b0\u00b1\u066a\u2030-\u2034\p{Sc}]/u, 'ET'],
  [/^[,./:\u00a0\u060c\u202f]/u, 'CS'],
  [/^[\p{Mn}\p{Me}]/u, 'NSM'],
  [/^[\u061b-\u061f\u060d\u06d4]/u, 'AL'],
  [/^[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}]/u, 'AL'],
  [/^[\p{Script=Hebrew}\p{Script=Nko}\p{Script=Adlam}]/u, 'R'],
  [/^[\p{L}\p{M}]/u, 'L'],
];

const classOf = (cluster: string): BidiClass =>
  CLASSES.find(([pattern]) => pattern.test(cluster))?.[1] ?? 'N';

const CLOSER: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

/** Open brackets held at once (BD16); past it no further pair is looked for. */
const BRACKET_DEPTH = 63;

const strong = (t: BidiClass | undefined): BidiClass | undefined =>
  t === 'L' ? 'L' : t === 'R' || t === 'EN' || t === 'AN' ? 'R' : undefined;

/** How many clusters of each strong direction stand before each position. */
function strongCounts(types: readonly BidiClass[], direction: BidiClass): Uint32Array {
  const out = new Uint32Array(types.length + 1);
  types.forEach((type, i) => {
    out[i + 1] = (out[i] as number) + (strong(type) === direction ? 1 : 0);
  });
  return out;
}

function findPairs(clusters: readonly string[], types: BidiClass[]): Array<[number, number]> {
  const open: Array<{ at: number; closer: string }> = [];
  /** How many open brackets wait for each closer, so that a stray one costs nothing. */
  const waiting = new Map<string, number>();
  const pairs: Array<[number, number]> = [];
  const pop = () => {
    const bracket = open.pop() as { at: number; closer: string };
    waiting.set(bracket.closer, (waiting.get(bracket.closer) as number) - 1);
    return bracket;
  };
  for (let i = 0; i < clusters.length; i += 1) {
    if (types[i] !== 'N') continue;
    const cluster = clusters[i] as string;
    const closer = CLOSER[cluster];
    if (closer !== undefined) {
      if (open.length === BRACKET_DEPTH) break;
      open.push({ at: i, closer });
      waiting.set(closer, (waiting.get(closer) ?? 0) + 1);
    } else if (waiting.get(cluster)) {
      let bracket = pop();
      while (bracket.closer !== cluster) bracket = pop();
      pairs.push([bracket.at, i]);
    }
  }
  return pairs.sort((a, b) => a[0] - b[0]);
}

/** A pair of brackets takes one direction (rule N0), from what it holds and follows. */
function pairBrackets(clusters: readonly string[], types: BidiClass[], edge: BidiClass): void {
  const pairs = findPairs(clusters, types);
  // Pairs never cross and are taken as they open, so what one holds is still as counted.
  const left = strongCounts(types, 'L');
  const right = strongCounts(types, 'R');
  // The nearest strong type ahead of the pair, carried forward from the pair before.
  let next = 0;
  let before: BidiClass | undefined;
  for (const [from, to] of pairs) {
    for (; next < from; next += 1) before = strong(types[next]) ?? before;
    const holds = (counts: Uint32Array) => (counts[to] as number) > (counts[from + 1] as number);
    const holdsLeft = holds(left);
    const holdsRight = holds(right);
    if (!holdsLeft && !holdsRight) continue;
    // The other direction only where the text ahead of the pair has it too.
    const direction = (edge === 'L' ? holdsLeft : holdsRight) ? edge : (before ?? edge);
    types[from] = direction;
    types[to] = direction;
  }
}

/**
 * The embedding level of each cluster of one paragraph. Its direction is that
 * of its first strong letter.
 */
export function paragraphLevels(clusters: readonly string[]): { base: number; levels: number[] } {
  const types = clusters.map(classOf);
  const strong = types.find((t) => t === 'L' || t === 'R' || t === 'AL');
  const base = strong === 'R' || strong === 'AL' ? 1 : 0;
  const edge: BidiClass = base ? 'R' : 'L';

  // Weak types: marks, then numbers and what punctuates them.
  let previous: BidiClass = edge;
  let letter: BidiClass = edge;
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] === 'NSM') types[i] = previous;
    previous = types[i] as BidiClass;
    if (previous === 'L' || previous === 'R' || previous === 'AL') letter = previous;
    else if (previous === 'EN' && letter === 'AL') types[i] = 'AN';
  }
  for (let i = 0; i < types.length; i += 1) if (types[i] === 'AL') types[i] = 'R';
  for (let i = 1; i + 1 < types.length; i += 1) {
    const [before, type, after] = [types[i - 1], types[i], types[i + 1]];
    if (before !== after) continue;
    if (before === 'EN' && (type === 'ES' || type === 'CS')) types[i] = 'EN';
    else if (before === 'AN' && type === 'CS') types[i] = 'AN';
  }
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] !== 'ET') continue;
    let end = i;
    while (types[end] === 'ET') end += 1;
    if (types[i - 1] === 'EN' || types[end] === 'EN') types.fill('EN', i, end);
    i = end - 1;
  }
  letter = edge;
  for (let i = 0; i < types.length; i += 1) {
    const type = types[i];
    if (type === 'ES' || type === 'ET' || type === 'CS') types[i] = 'N';
    else if (type === 'L' || type === 'R') letter = type;
    else if (type === 'EN' && letter === 'L') types[i] = 'L';
  }

  pairBrackets(clusters, types, edge);

  // Neutrals take the direction both sides agree on, else the paragraph's.
  const neutral = (t: BidiClass | undefined) => t === 'N' || t === 'S' || t === 'B';
  const side = (t: BidiClass | undefined): BidiClass =>
    t === undefined ? edge : t === 'L' ? 'L' : 'R';
  for (let i = 0; i < types.length; i += 1) {
    if (!neutral(types[i])) continue;
    let end = i;
    while (neutral(types[end])) end += 1;
    const [before, after] = [side(types[i - 1]), side(types[end])];
    types.fill(before === after ? before : edge, i, end);
    i = end - 1;
  }

  const levels = types.map((type) => (type === 'L' ? base * 2 : type === 'R' ? 1 : /* EN, AN */ 2));
  return { base, levels };
}

/** The indices of one line's clusters from left to right (rule L2). */
export function visualOrder(levels: readonly number[]): number[] {
  const order = levels.map((_, i) => i);
  const highest = Math.max(0, ...levels);
  for (let level = highest; level > 0; level -= 1)
    for (let i = 0; i < order.length; i += 1) {
      if ((levels[order[i] as number] as number) < level) continue;
      let end = i;
      while (end < order.length && (levels[order[end] as number] as number) >= level) end += 1;
      order.splice(i, end - i, ...order.slice(i, end).reverse());
      i = end - 1;
    }
  return order;
}
