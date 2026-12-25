import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { lockViolations } from '../../src/deck/agent/scoped-edit.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import * as deck from '../../src/deck/index.js';
import { LAYOUTS } from '../../src/deck/layouts.js';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';
import { patch } from '../../src/spec/patch.js';
import { patchSpecText } from '../../src/spec/patch-text.js';

const WORDS = [
  'Plan\n- One short line',
  'Build the thing\n- A longer line that says what is built and for whom\n- And a second',
  'Ship',
];

const text = (id: string, slot: string, words: string): DeckObject => {
  const [head, ...rows] = words.split('\n');
  if (rows.length === 0) return { id, slot, type: 'text', text: head as string } as DeckObject;
  const items = [head as string, ...rows.map((row) => row.slice(2))];
  return { id, slot, type: 'text', items } as unknown as DeckObject;
};

/** A slide with text in every slot, three in the slots laid out as a row. */
function filled(layout: string): DeckDocument {
  const slots = LAYOUTS.find((entry) => entry.name === layout)?.slots ?? [];
  const objects = slots.flatMap((slot, i) => {
    if (slot.flow === 'row') {
      return WORDS.map((words, k) => text(`${slot.name}-${k}`, slot.name, words));
    }
    if (slot.accepts.includes('text')) {
      return [text(slot.name, slot.name, WORDS[i % WORDS.length] as string)];
    }
    const table = { id: slot.name, slot: slot.name, type: 'table', columns: ['a'], rows: [['b']] };
    return [table as unknown as DeckObject];
  });
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Cards' },
    slides: [{ id: 's', layout, objects }],
  };
}

const html = (d: DeckDocument): string => {
  const out = compileDeck(d, { allowOverflow: true });
  expect(out.html).toBeDefined();
  // The style nonce is a hash of the file, so it differs whenever anything does.
  return (out.html as string).replace(/nonce(-|=")ak[a-z0-9]+/gu, 'nonce');
};

/** The geometry rule of an object in the compiled stylesheet. */
function rule(page: string, id: string) {
  const found = new RegExp(`#[\\w-]*${id}\\{left:[^}]*\\}`, 'u').exec(page)?.[0] ?? '';
  const read = (key: string) => Number(new RegExp(`[{;]${key}:(-?[\\d.]+)`, 'u').exec(found)?.[1]);
  return { found, x: read('left'), y: read('top'), w: read('width'), h: read('height') };
}

const resolved = (d: DeckDocument, id: string) =>
  deck.resolveDeck(d).slides[0]?.objects.find((o) => o.id === id);
const held = (d: DeckDocument, id: string) => d.slides[0]?.objects?.find((o) => o.id === id);

const ARRANGED = ['comparison', 'process', 'roadmap'] as const;
const card = { comparison: 'left', process: 'steps-0', roadmap: 'phases-0' } as const;
const neighbour = { comparison: 'right', process: 'steps-1', roadmap: 'phases-1' } as const;

describe('an object nudged by one unit', () => {
  for (const layout of LAYOUTS.filter((entry) => entry.slots.length > 0)) {
    it(`changes only its own left on a ${layout.name} slide`, () => {
      const before = filled(layout.name);
      const page = html(before);
      for (const object of before.slides[0]?.objects ?? []) {
        const id = object.id as string;
        const was = rule(page, id);
        expect(was.found).not.toBe('');
        // Away from the stage edge, so the step is never clamped.
        const dx = was.x + was.w >= 1279 ? -1 : 1;
        const after = deck.nudgeObjects(before, [id], dx, 0);
        expect(after.ok).toBe(true);
        const moved = html(after.deck);
        const now = rule(moved, id);
        expect(now.x).toBeCloseTo(was.x + dx, 2);
        const expected = was.found.replace(
          /left:-?[\d.]+/u,
          `left:${/left:(-?[\d.]+)/u.exec(now.found)?.[1]}`,
        );
        expect(moved).toBe(page.replace(was.found, expected));
      }
    });
  }
});

describe('a card moved by hand', () => {
  for (const layout of ARRANGED) {
    const [id, other] = [card[layout], neighbour[layout]];

    it(`is resolved where it is drawn on a ${layout} slide`, () => {
      const before = filled(layout);
      const was = rule(html(before), id);
      const frame = resolved(before, id)?.frame;
      expect([frame?.y, frame?.h]).toEqual([was.y, was.h]);
    });

    it(`keeps a locked neighbour where it is drawn on a ${layout} slide`, () => {
      const before = filled(layout);
      (held(before, other) as DeckObject).locks = ['geometry'];
      const page = html(before);
      for (const after of [
        deck.nudgeObjects(before, [id], 0, 1),
        deck.moveObject(before, id, { frame: { x: 10 } }),
        deck.rotateObjects(before, [id], 15),
        deck.moveObject(before, id, { frame: { w: 200, h: 90 } }),
      ]) {
        expect(after.ok).toBe(true);
        expect(rule(html(after.deck), other)).toEqual(rule(page, other));
        expect(held(after.deck, other)?.frame).toBeUndefined();
        expect(lockViolations(before, after.deck)).toEqual([]);
      }
    });

    it(`holds its whole drawn box from the first override on a ${layout} slide`, () => {
      const before = filled(layout);
      const { x, y, w, h } = resolved(before, id)?.frame ?? {};
      const after = deck.moveObject(before, id, { frame: { x: 10 } }).deck;
      expect(held(after, id)?.frame).toEqual({ x: 10, y, w, h });
      expect(x).not.toBe(10);
      expect(resolved(deck.resetObject(after, id).deck, id)).toEqual(resolved(before, id));
    });
  }
});

describe('a locked card and a patch', () => {
  /** `filled` with the card of the row locked. */
  const locked = (layout: (typeof ARRANGED)[number]) => {
    const before = filled(layout);
    (held(before, card[layout]) as DeckObject).locks = ['geometry'];
    return before;
  };
  const rewrite = (d: DeckDocument, id: string): unknown[] => {
    const at = d.slides[0]?.objects?.findIndex((o) => o.id === id) ?? -1;
    const path = `/slides/0/objects/${at}`;
    const items = Array.from({ length: 6 }, (_, i) => `Another line number ${i}`);
    const had = held(d, id) as { text?: unknown };
    return [
      ...(had.text === undefined ? [] : [{ op: 'remove', path: `${path}/text` }]),
      { op: 'add', path: `${path}/items`, value: items },
    ];
  };

  for (const layout of ARRANGED) {
    const [id, other] = [card[layout], neighbour[layout]];

    it.each([
      ['its neighbour', other],
      ['its own', id],
    ])(`accepts new words for %s on a ${layout} slide and keeps its box`, (_, target) => {
      const before = locked(layout);
      const out = patch(before, rewrite(before, target));
      expect(out.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(out.ok).toBe(true);
      const after = out.spec as unknown as DeckDocument;
      expect(resolved(after, id)?.frame).toEqual(resolved(before, id)?.frame);
      expect(lockViolations(before, after)).toEqual([]);
    });

    it(`gives no violation for operations that leave the box on a ${layout} slide`, () => {
      const before = locked(layout);
      const items = Array.from({ length: 6 }, (_, i) => `Another line number ${i}`);
      for (const after of [
        deck.updateObject(before, other, { text: null, items }),
        deck.updateObject(before, id, { text: null, items }),
      ]) {
        expect(after.ok).toBe(true);
        expect(resolved(after.deck, id)?.frame).toEqual(resolved(before, id)?.frame);
        expect(lockViolations(before, after.deck)).toEqual([]);
      }
    });

    it(`still refuses a patch that moves the locked card on a ${layout} slide`, () => {
      const before = locked(layout);
      const at = before.slides[0]?.objects?.findIndex((o) => o.id === id) ?? -1;
      const frame = { ...resolved(before, id)?.frame, x: 10 };
      const out = patch(before, [
        ...rewrite(before, other),
        { op: 'add', path: `/slides/0/objects/${at}/frame`, value: frame },
      ]);
      expect(out.applied).toBe(false);
      expect(out.diagnostics[0]?.details).toMatchObject({ rule: 'deck/locked' });
    });
  }

  it('gives no violation when an added object shares the locked card row', () => {
    const before = locked('process');
    const after = deck.addObject(before, 's', text('more', 'steps', WORDS[1] as string));
    expect(after.ok).toBe(true);
    expect(lockViolations(before, after.deck)).toEqual([]);
    expect(resolved(after.deck, 'steps-0')?.frame).toEqual(resolved(before, 'steps-0')?.frame);
  });

  it('accepts a theme change and keeps the box', () => {
    const long = 'A line of words that wraps';
    const words = (id: string, items: string[]) =>
      ({ id, slot: id, type: 'text', items }) as unknown as DeckObject;
    const before = filled('comparison');
    Object.assign(before.slides[0] as object, {
      objects: [
        words('left', ['Plan', long, `${long} and wraps a second time in wide faces only here`]),
        words('right', ['Ship', long]),
      ],
    });
    const fonts = { 'font-body': 'monospace', 'font-heading': 'monospace' };
    const ops = [{ op: 'add', path: '/theme', value: { tokens: fonts } }];
    const free = patch(before, ops).spec as unknown as DeckDocument;
    expect(resolved(free, 'left')?.frame).not.toEqual(resolved(before, 'left')?.frame);
    (held(before, 'left') as DeckObject).locks = ['geometry'];
    const out = patch(before, ops);
    expect(out.ok).toBe(true);
    const after = out.spec as unknown as DeckDocument;
    expect(resolved(after, 'left')?.frame).toEqual(resolved(before, 'left')?.frame);
    expect(lockViolations(before, after)).toEqual([]);
  });

  it('keeps the comments of a YAML deck it pins', () => {
    const before = locked('comparison');
    const source = `# kept\n${stringify(before)}`;
    const out = patchSpecText(source, rewrite(before, 'right'), { format: 'yaml' });
    expect(out).toMatchObject({ ok: true, preserved: true });
    expect(out.text.startsWith('# kept\n')).toBe(true);
    const after = parse(out.text) as DeckDocument;
    expect(resolved(after, 'left')?.frame).toEqual(resolved(before, 'left')?.frame);
  });
});
