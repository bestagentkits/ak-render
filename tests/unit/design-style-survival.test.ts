import { describe, expect, it } from 'vitest';
import { createDesignSession, parseDesign } from '../../src/design/index.js';
import { keepsStyles, STYLE_WORK_LIMIT } from '../../src/design/style-survival.js';

const WEIGHTS = [undefined, 700, 300];
/** One digit per character: 0 unstyled, 1 bold, 2 light. */
const value = (text: string, styles: string) => ({
  text,
  runs: [...styles].flatMap((digit, i) =>
    digit === '0'
      ? []
      : [{ start: i, end: i + 1, textStyle: { fontWeight: WEIGHTS[Number(digit)] as number } }],
  ),
});

/**
 * The rule, tried reading by reading: keep as much text as can be kept; some such
 * reading must leave every kept character its style and give new text, in order,
 * styles of the characters it replaces or of those beside them.
 */
function oracle(a: string, was: string, b: string, is: string): boolean {
  const readings: Array<Array<[number, number]>> = [];
  let most = 0;
  const match = (i: number, j: number, pairs: Array<[number, number]>) => {
    if (pairs.length > most) {
      most = pairs.length;
      readings.length = 0;
    }
    if (pairs.length === most) readings.push(pairs);
    for (let x = i; x < a.length; x += 1)
      for (let y = j; y < b.length; y += 1)
        if (a[x] === b[y]) match(x + 1, y + 1, [...pairs, [x, y]]);
  };
  match(0, 0, []);
  return readings.some((pairs) => {
    if (pairs.some(([x, y]) => was[x] !== is[y])) return false;
    const edges: Array<[number, number]> = [[-1, -1], ...pairs, [a.length, b.length]];
    return edges.slice(1).every(([x, y], k) => {
      const [fromA, fromB] = edges[k] as [number, number];
      // New text goes in at places from left to right between the kept characters,
      // and takes the style on either side of its place.
      let place = fromA + 1;
      for (let j = fromB + 1; j < y; j += 1) {
        if (a.length === 0) {
          if (is[j] !== '0') return false;
          continue;
        }
        while (place <= x && was[place - 1] !== is[j] && was[place] !== is[j]) place += 1;
        if (place > x) return false;
      }
      return true;
    });
  });
}

const rng = (seed: number) => {
  let state = seed;
  return (n: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % n;
  };
};

describe('style survival', () => {
  it('agrees with a per-character oracle over seeded edits of repeated letters', () => {
    const verdicts = [0, 0];
    for (let seed = 1; seed <= 6000; seed += 1) {
      const next = rng(seed);
      const letter = () => 'ab '[next(seed % 2 ? 2 : 3)] as string;
      const digit = () => String(next(3));
      let a = '';
      let was = '';
      for (let i = next(7); i > 0; i -= 1) {
        a += letter();
        was += i % 3 && was ? (was.at(-1) as string) : digit();
      }
      let [b, is] = [a, was];
      for (let edits = 1 + next(3); edits > 0; edits -= 1) {
        const at = next(b.length + 1);
        const gone = next(3);
        // New text mostly inherits; sometimes it, or a kept character, is restyled.
        const inherited = is[Math.max(0, gone ? at : at - 1)] ?? is.at(-1) ?? '0';
        let [text, style] = ['', ''];
        for (let i = next(3); i > 0; i -= 1) {
          text += letter();
          style += next(4) ? inherited : digit();
        }
        b = b.slice(0, at) + text + b.slice(at + gone);
        is = is.slice(0, at) + style + is.slice(at + gone);
        if (next(4) === 0 && b) {
          const hit = next(b.length);
          is = is.slice(0, hit) + digit() + is.slice(hit + 1);
        }
      }
      b = b.slice(0, 8);
      is = is.slice(0, 8);
      const expected = oracle(a, was, b, is);
      verdicts[Number(expected)] = (verdicts[Number(expected)] as number) + 1;
      expect(keepsStyles(value(a, was), value(b, is)), `${seed}: ${a}/${was} ${b}/${is}`).toBe(
        expected,
      );
      // The same text under other styles is a restyle, whatever the repeats.
      if (a === b && was !== is) expect(expected).toBe(false);
    }
    expect(Math.min(...verdicts)).toBeGreaterThan(1000);
  });

  it('never lets a restyle of a kept character through', () => {
    for (let seed = 1; seed <= 3000; seed += 1) {
      const next = rng(seed);
      // Distinct letters leave one way to read which characters were kept.
      const a = 'abcdefgh'.slice(0, 2 + next(7));
      const was = [...a].map(() => String(next(3))).join('');
      const hit = next(a.length);
      const other = String((Number(was[hit]) + 1 + next(2)) % 3);
      let b = a;
      let is = was.slice(0, hit) + other + was.slice(hit + 1);
      for (let edits = next(3); edits > 0; edits -= 1) {
        const at = next(b.length + 1);
        if (b[at] === a[hit]) continue;
        const near = is[at] ?? is.at(-1) ?? '0';
        b = `${b.slice(0, at)}${'xyz'[edits]}${b.slice(at)}`;
        is = is.slice(0, at) + near + is.slice(at);
      }
      expect(keepsStyles(value(a, was), value(b, is)), `${seed}: ${a}/${was} ${b}/${is}`).toBe(
        false,
      );
    }
  });

  it('refuses a restyle hidden between two changes of one batch', () => {
    expect(keepsStyles(value('aXb', '010'), value('cXd', '000'))).toBe(false);
    expect(keepsStyles(value('aXb', '010'), value('cXd', '010'))).toBe(true);
  });

  it('needs no comparison where one style runs through both texts', () => {
    const [a, b] = ['ab'.repeat(50_000), 'ba'.repeat(50_000)];
    const all = (text: string) => ({
      text,
      runs: [{ start: 0, end: text.length, textStyle: bold }],
    });
    for (const [before, after] of [
      [{ text: a }, { text: b }],
      [all(a), all(b)],
    ] as const) {
      const budget = { cells: STYLE_WORK_LIMIT };
      expect(keepsStyles(before, after, budget)).toBe(true);
      expect(budget.cells).toBe(STYLE_WORK_LIMIT);
    }
    expect(keepsStyles({ text: '' }, all('a'))).toBe(false);
  });

  it('bounds its work at the longest text', () => {
    const text = 'ab '.repeat(33_333);
    const styles = `${'1'.repeat(50_000)}${'0'.repeat(text.length - 50_000)}`;
    const before = value(text, '');
    before.runs = [{ start: 0, end: 50_000, textStyle: { fontWeight: 700 } }];
    const typed = {
      text: `x${text}`,
      runs: [{ start: 0, end: 50_001, textStyle: before.runs[0]?.textStyle as object }],
    };
    const both = { text: `x${text}y`, runs: typed.runs };
    const restyled = {
      text: `x${text}`,
      runs: [{ start: 0, end: 60_000, textStyle: before.runs[0]?.textStyle as object }],
    };
    const rewritten = value('ba'.repeat(50_000), styles);
    const started = performance.now();
    expect(keepsStyles(before, typed)).toBe(true);
    expect(keepsStyles(before, both)).toBe(true);
    expect(keepsStyles(before, restyled)).toBe(false);
    // Too much was replaced to compare within the budget: refused, not guessed.
    const budget = { cells: STYLE_WORK_LIMIT };
    expect(keepsStyles(value('ab'.repeat(50_000), ''), rewritten, budget)).toBe(false);
    expect(budget.cells).toBeGreaterThanOrEqual(0);
    expect(performance.now() - started).toBeLessThan(5000);
  }, 60_000);
});

const bold = { fontWeight: 700 };
const open = (nodes: Record<string, unknown>, children: string[]) => {
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'd',
      children: ['board'],
      nodes: {
        board: { id: 'board', type: 'artboard', x: 0, y: 0, width: 9, height: 9, children },
        ...nodes,
      },
    }),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return createDesignSession(parsed.document);
};
const box = { x: 0, y: 0, width: 9, height: 9 };
const run = (start: number, end: number) => [{ start, end, textStyle: bold }];
const code = (result: { ok: boolean; code?: string }) => (result.ok ? 'ok' : result.code);

describe('style lock over text edits', () => {
  const session = () =>
    open(
      {
        t: {
          id: 't',
          type: 'text',
          ...box,
          text: 'abcde',
          runs: run(1, 3),
          locks: { style: true },
        },
      },
      ['t'],
    );
  const set = (text: string, runs: unknown) => [
    { type: 'set' as const, id: 't', props: { text, runs } as never },
  ];

  it.each([
    ['typing before a run', 'xabcde', run(2, 4), 'ok'],
    ['typing inside a run', 'abxcde', run(1, 4), 'ok'],
    ['deleting before a run', 'bcde', run(0, 2), 'ok'],
    ['deleting a whole run', 'ade', null, 'ok'],
    [
      'adding only a link',
      'abcde',
      [...run(1, 3), { start: 3, end: 5, textStyle: {}, href: '#a' }],
      'ok',
    ],
    ['restyling', 'abcde', run(0, 3), 'LOCKED'],
    ['restyling inside an edit', 'abcdef', run(0, 6), 'LOCKED'],
    ['offsets left in place under moved text', 'xabcde', run(1, 3), 'LOCKED'],
    ['new text with a style of its own', 'abcdex', [...run(1, 3), ...run(5, 6)], 'LOCKED'],
  ])('%s', (_name, text, runs, expected) => {
    expect(code(session().apply(set(text, runs)))).toBe(expected);
  });

  it('judges the text an instance shows, not the component source', () => {
    const made = () =>
      open(
        {
          source: { id: 'source', type: 'component', ...box, children: ['label'] },
          label: { id: 'label', type: 'text', ...box, text: 'abc', runs: run(1, 2) },
          use: { id: 'use', type: 'instance', ...box, component: 'source', locks: { style: true } },
        },
        ['source', 'use'],
      );
    const override = (patch: unknown) => [
      { type: 'set' as const, id: 'use', props: { overrides: { label: patch } } as never },
    ];
    const typed = made().apply(override({ text: 'xabc', runs: run(2, 3) }));
    const restyled = made().apply(override({ text: 'xabc', runs: run(0, 3) }));
    expect([code(typed), code(restyled)]).toEqual(['ok', 'LOCKED']);
  });
});
