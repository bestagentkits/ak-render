import { describe, expect, it } from 'vitest';
import { lockViolations } from '../../src/deck/agent/scoped-edit.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import * as deck from '../../src/deck/index.js';
import { LAYOUTS } from '../../src/deck/layouts.js';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';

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

  it('is pinned when locked and a neighbour grows the row', () => {
    const before = filled('comparison');
    (held(before, 'left') as DeckObject).locks = ['geometry'];
    const items = Array.from({ length: 5 }, (_, i) => `Another line number ${i}`);
    const patched = structuredClone(before);
    Object.assign(held(patched, 'right') as DeckObject, { items });
    delete (held(patched, 'right') as { text?: unknown }).text;
    expect(lockViolations(before, patched).map((d) => d.nodeId)).toEqual(['left']);
    const after = deck.updateObject(before, 'right', { text: null, items });
    expect(after.ok).toBe(true);
    expect(rule(html(after.deck), 'left')).toEqual(rule(html(before), 'left'));
  });
});
