/**
 * The text of a drawn legend's entries. A name is wrapped to a second line
 * before it is shortened, and shortened names stay different from each other.
 * A name like others keeps, in whole words, every word that sets it apart from
 * them, and its start, cut inside a word where that word is too long; else it
 * is cut in the middle, else around the part that differs, else numbered. Cuts
 * inside a word fall between graphemes. Only what is drawn is shortened; the
 * chart data keeps every name.
 */

/** Whether `text` fits an entry, and on which lines. */
export type Wrap = (text: string) => string[] | undefined;

/** Greedy word wrap into at most `lines` lines no wider than `max`. */
export function wrapper(max: number, lines: 1 | 2, width: (text: string) => number): Wrap {
  return (text) => {
    if (width(text) <= max) return [text];
    if (lines === 1) return undefined;
    const words = text.split(' ');
    for (let at = words.length - 1; at > 0; at -= 1) {
      const first = words.slice(0, at).join(' ');
      const rest = words.slice(at).join(' ');
      if (width(first) <= max) return width(rest) <= max ? [first, rest] : undefined;
    }
    return undefined;
  };
}

const ELLIPSIS = '…';

const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
/** The characters of `text` as a reader sees them: no cut falls inside one. */
const graphemes = (text: string): string[] =>
  Array.from(segmenter.segment(text), (part) => part.segment);

/** A word longer than this is a run that may be cut inside, wherever it is. */
const LONG_WORD = 12;

/** `letters` with `keep` of them left, half from each end. */
function middle(letters: readonly string[], keep: number): string {
  const head = letters.slice(0, Math.ceil(keep / 2)).join('');
  const tail = letters.slice(letters.length - Math.floor(keep / 2)).join('');
  return `${head.trimEnd()}${ELLIPSIS}${tail.trimStart()}`;
}

/** A head, then as much as fits from just before `from`, where names differ. */
function around(
  letters: readonly string[],
  from: number,
  fits: (cut: string) => boolean,
): string | undefined {
  for (const head of [6, 3, 1]) {
    const start = Math.max(head, from - 2);
    const lead = `${letters.slice(0, head).join('').trimEnd()}${start > head ? ELLIPSIS : ''}`;
    for (let end = letters.length; end >= from + 3; end -= 1) {
      const window = letters.slice(start, end).join('');
      const cut = `${lead}${window.trim()}${end < letters.length ? ELLIPSIS : ''}`;
      if (fits(cut)) return cut;
    }
  }
  return undefined;
}

const common = (a: readonly string[], b: readonly string[]): number => {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return at;
};

/** Which of `a`'s words are in the longest run of words, in order, it has with `b`. */
function sharedWords(a: readonly string[], b: readonly string[]): Set<number> {
  const rows = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const at = (i: number, j: number) => rows[i]?.[j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = rows[i] as number[];
    for (let j = b.length - 1; j >= 0; j -= 1) {
      row[j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const shared = new Set<number>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      shared.add(i);
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) i += 1;
    else j += 1;
  }
  return shared;
}

/**
 * The positions of the words that set name `i` apart from the names like it:
 * those that share at least half of the shorter name's words with it.
 */
function distinctWords(words: readonly (readonly string[])[], i: number): Set<number> {
  const own = words[i] ?? [];
  const distinct = new Set<number>();
  for (const other of words) {
    const shared = sharedWords(own, other);
    if (shared.size === 0 || shared.size * 2 < Math.min(own.length, other.length)) continue;
    own.forEach((_, at) => {
      if (!shared.has(at)) distinct.add(at);
    });
  }
  return distinct;
}

/** The words at `kept`, in order, with an ellipsis wherever words are left out. */
function joined(words: readonly string[], kept: ReadonlySet<number>): string {
  let text = '';
  let last = -1;
  for (const at of [...kept].sort((a, b) => a - b)) {
    const gap = at === last + 1 ? ' ' : `${ELLIPSIS} `;
    text += last < 0 ? `${at === 0 ? '' : ELLIPSIS}${words[at]}` : `${gap}${words[at]}`;
    last = at;
  }
  return last === words.length - 1 ? text : `${text}${ELLIPSIS}`;
}

/**
 * The words of a name that must stay, then as many others as fit: from its
 * start, then those leading up to the first word that must stay.
 */
function keeping(
  words: readonly string[],
  must: ReadonlySet<number>,
  fits: (cut: string) => boolean,
): string | undefined {
  if (must.size === 0) return undefined;
  const kept = new Set(must);
  if (!fits(joined(words, kept))) return undefined;
  const add = (at: number): boolean => {
    if (kept.has(at)) return true;
    kept.add(at);
    if (fits(joined(words, kept))) return true;
    kept.delete(at);
    return false;
  };
  for (let at = 0; at < words.length && add(at); at += 1);
  for (let at = Math.min(...must) - 1; at >= 0 && add(at); at -= 1);
  return withPartOfNext(words, kept, fits) ?? joined(words, kept);
}

/**
 * When the first word left out is the name's first, or a long run, as much of
 * its start as fits beside the words kept.
 */
function withPartOfNext(
  words: readonly string[],
  kept: ReadonlySet<number>,
  fits: (cut: string) => boolean,
): string | undefined {
  let next = 0;
  while (kept.has(next)) next += 1;
  const letters = graphemes(words[next] ?? '');
  if (next > 0 && letters.length <= LONG_WORD) return undefined;
  const added = new Set(kept).add(next);
  let best: string | undefined;
  // The longest start that fits, at least two characters: found by halving.
  for (let low = 2, high = letters.length - 1; low <= high; ) {
    const size = (low + high) >> 1;
    const part = `${letters.slice(0, size).join('')}${ELLIPSIS}`;
    const shortWords = [...words];
    shortWords[next] = part;
    const cut = joined(shortWords, added).replace(`${part}${ELLIPSIS}`, () => part);
    if (fits(cut)) {
      best = cut;
      low = size + 1;
    } else high = size - 1;
  }
  return best;
}

export interface LegendEntry {
  /** The lines drawn, the tail included. */
  lines: string[];
  /** The name is not shown in full. */
  cut: boolean;
}

/**
 * The entries for `names`, each followed by its `tails` text, which is never
 * cut. No two entries of which one is shortened read the same.
 */
export function legendEntries(
  names: readonly string[],
  tails: readonly string[],
  wrap: Wrap,
): LegendEntry[] {
  const letters = names.map((name) => graphemes(name.normalize('NFC')));
  const tail = (i: number) => tails[i] ?? '';
  const entry = (text: string, cut: boolean) => ({
    lines: wrap(text) ?? [text],
    text,
    cut,
  });
  const words = names.map((name) => name.normalize('NFC').split(/\s+/u).filter(Boolean));
  const distinct = words.map((_, i) => distinctWords(words, i));
  /** Name `i` cut to fit with `suffix` after it: by words, else in the middle. */
  const shortened = (i: number, suffix: string): string => {
    const byWords = keeping(
      words[i] ?? [],
      distinct[i] ?? new Set(),
      (cut) => wrap(`${cut}${suffix}`) !== undefined,
    );
    if (byWords !== undefined) return `${byWords}${suffix}`;
    const all = letters[i] as string[];
    for (let keep = all.length - 1; keep > 2; keep -= 1) {
      const text = `${middle(all, keep)}${suffix}`;
      if (wrap(text) !== undefined) return text;
    }
    return `${all[0] ?? ''}${ELLIPSIS}${suffix}`;
  };
  const out = names.map((name, i) =>
    wrap(`${name}${tail(i)}`) === undefined
      ? entry(shortened(i, tail(i)), true)
      : entry(`${name}${tail(i)}`, false),
  );
  /** Entries that read like another, where one of them is shortened. */
  const clashes = (): number[][] => {
    const seen = new Map<string, number[]>();
    out.forEach(({ text }, i) => {
      seen.set(text, [...(seen.get(text) ?? []), i]);
    });
    return [...seen.values()].filter(
      (group) => group.length > 1 && group.some((i) => out[i]?.cut === true),
    );
  };
  for (const group of clashes()) {
    for (const i of group) {
      if (out[i]?.cut !== true) continue;
      const own = letters[i] as string[];
      // Where it parts from the name it shares the most with.
      const from = Math.max(
        0,
        ...group
          .map((other) => common(own, letters[other] as string[]))
          .filter((at) => at < own.length),
      );
      const text = around(own, from, (cut) => wrap(`${cut}${tail(i)}`) !== undefined);
      if (text !== undefined) out[i] = entry(`${text}${tail(i)}`, true);
    }
  }
  // Numbers by position are unique, so this ends every remaining clash.
  for (let round = 0; round < 3; round += 1) {
    for (const group of clashes()) {
      for (const i of group) {
        const suffix = ` [${i + 1}]${tail(i)}`;
        const full = `${names[i] ?? ''}${suffix}`;
        out[i] =
          wrap(full) === undefined
            ? entry(shortened(i, suffix), true)
            : entry(full, out[i]?.cut === true);
      }
    }
  }
  return out.map(({ lines, cut }) => ({ lines, cut }));
}
