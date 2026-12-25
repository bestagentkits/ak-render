import { describe, expect, it } from 'vitest';
import { lockViolations } from '../../src/deck/agent/scoped-edit.js';
import { deckCollisions } from '../../src/deck/collisions.js';
import { resizeFrame } from '../../src/deck/freeform.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import * as deck from '../../src/deck/index.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';

/** One stored (uncompressed) entry of the exported package, as text. */
function part(bytes: Uint8Array, wanted: string): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    const start = at + 30 + nameLength;
    if (name === wanted) return new TextDecoder().decode(bytes.subarray(start, start + size));
    at = start + size;
  }
  return '';
}

const rect = (id: string, x: number, y: number, extra: object = {}): DeckObject =>
  ({ id, type: 'shape', shape: 'rect', frame: { x, y, w: 200, h: 120 }, ...extra }) as DeckObject;

const board = (objects: DeckObject[], extra: object = {}): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Board' },
  slides: [{ id: 's', layout: 'blank', objects, ...extra }],
});

/** Two objects that take their slots by order, with no `slot` written. */
const ordered = (): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Ordered' },
  slides: [
    {
      id: 's',
      layout: 'title-content',
      objects: [
        { id: 'a', type: 'text', text: 'First' },
        { id: 'b', type: 'text', text: 'Second' },
      ],
    },
  ],
});

const placed = (d: DeckDocument, id: string) =>
  deck
    .resolveDeck(d)
    .slides.flatMap((s) => s.objects)
    .find((o) => o.id === id);
const held = (d: DeckDocument, id: string) =>
  d.slides.flatMap((s) => s.objects ?? []).find((o) => o.id === id);
const rules = (result: { diagnostics: { details?: Record<string, unknown> }[] }) =>
  result.diagnostics.map((d) => d.details?.rule);

describe('overrides over layout slots', () => {
  const full = { x: 100, y: 400, w: 500, h: 100 };

  it('keeps every neighbour in its slot when an object is placed by hand', () => {
    const before = ordered();
    for (const result of [
      deck.moveObject(before, 'a', { frame: full }),
      deck.updateObject(before, 'a', { frame: full }),
    ]) {
      expect(result.ok).toBe(true);
      expect(placed(result.deck, 'b')?.frame).toEqual(placed(before, 'b')?.frame);
      expect(held(result.deck, 'a')?.slot).toBe(placed(before, 'a')?.slot);
      expect(held(result.deck, 'b')?.slot).toBeUndefined();
    }
  });

  it('resets one object to its slot without touching its neighbour', () => {
    const before = ordered();
    const moved = deck.moveObject(before, 'a', { frame: { ...full, rotation: 30 } }).deck;
    const back = deck.resetObject(moved, 'a').deck;
    expect(placed(back, 'a')?.frame).toEqual(placed(before, 'a')?.frame);
    expect(held(back, 'b')).toEqual(held(before, 'b'));
  });

  it('never pushes a free object into a slot', () => {
    const before = ordered();
    const added = deck.addObject(before, 's', rect('free', 700, 500)).deck;
    expect(rules(deck.resetObject(added, 'free'))).toContain('deck/no-layout-position');
    expect(deck.resetSlide(added, 's').deck).toEqual(added);
  });

  it('resets a slide: overrides go, free and locked objects stay', () => {
    const moved = deck.moveObject(ordered(), 'a', { frame: full }).deck;
    const locked = deck.updateObject(moved, 'b', {
      frame: { x: 40 },
    }).deck;
    const withLock = deck.updateObject(locked, 'b', { locks: ['geometry'] }).deck;
    const added = deck.addObject(withLock, 's', rect('free', 700, 500)).deck;
    const reset = deck.resetSlide(added, 's').deck;
    expect(held(reset, 'a')?.frame).toBeUndefined();
    expect(held(reset, 'b')).toEqual(held(added, 'b'));
    expect(held(reset, 'free')).toEqual(held(added, 'free'));
  });

  it('keeps overrides when the theme changes', () => {
    const moved = deck.moveObject(ordered(), 'a', { frame: { ...full, rotation: 12 } }).deck;
    const themed = { ...moved, theme: 'editorial' };
    expect(placed(themed, 'a')?.frame).toEqual(placed(moved, 'a')?.frame);
    expect(deck.validateDeck(JSON.parse(JSON.stringify(themed))).deck).toEqual(themed);
  });
});

describe('turning', () => {
  it('turns one object about its middle and leaves no override once upright', () => {
    const before = board([
      { id: 'a', type: 'text', text: 'A', frame: { x: 100, y: 100, w: 200, h: 80 } },
    ]);
    const turned = deck.rotateObjects(before, ['a'], 45).deck;
    expect(held(turned, 'a')?.frame).toEqual({ x: 100, y: 100, w: 200, h: 80, rotation: 45 });
    expect(deck.rotateObjects(turned, ['a'], -45).deck).toEqual(before);
  });

  it('turns a group as one, without drift over a whole circle', () => {
    let next = deck.groupObjects(board([rect('a', 300, 200), rect('b', 640, 380)]), [
      'a',
      'b',
    ]).deck;
    const before = next;
    next = deck.rotateObjects(next, ['a'], 90).deck;
    expect(placed(next, 'a')?.frame).toMatchObject({ x: 560, y: 120, rotation: 90 });
    for (let i = 0; i < 18; i += 1) next = deck.rotateObjects(next, ['a'], 15).deck;
    for (const id of ['a', 'b']) {
      const [was, now] = [placed(before, id)?.frame, placed(next, id)?.frame];
      expect(Math.abs((now?.x ?? 0) - (was?.x ?? 0))).toBeLessThan(0.2);
      expect(Math.abs((now?.y ?? 0) - (was?.y ?? 0))).toBeLessThan(0.2);
      expect(now?.rotation).toBe(0);
    }
  });

  it('refuses a turn that the source cannot hold, and a locked object', () => {
    const wide = board([rect('a', 0, 0), rect('b', 1080, 0)]);
    expect(deck.rotateObjects(wide, ['a', 'b'], 90).ok).toBe(false);
    const locked = board([rect('a', 300, 200, { locks: ['geometry'] })]);
    expect(rules(deck.rotateObjects(locked, ['a'], 15))).toContain('deck/locked');
  });

  it('nudges a turned object to the edge without leaving the stage', () => {
    const tall = board([
      { id: 'a', type: 'text', text: 'A', frame: { x: 100, y: 300, w: 400, h: 80, rotation: 90 } },
    ]);
    const result = deck.nudgeObjects(tall, ['a'], -2000, 0);
    expect(result.ok).toBe(true);
    expect(held(result.deck, 'a')?.frame?.x).toBe(0);
  });
});

describe('locks against scoped changes', () => {
  const locked = () => board([rect('a', 100, 100, { locks: ['content'] }), rect('b', 400, 100)]);

  it('keeps a content-locked object in view', () => {
    const d = locked();
    expect(rules(deck.updateObject(d, 'a', { hidden: true }))).toContain('deck/locked');
    const patched = structuredClone(d);
    (patched.slides[0]?.objects?.[0] as DeckObject).hidden = true;
    expect(lockViolations(d, patched)[0]?.details).toMatchObject({ lock: 'content' });
  });

  it.each([
    ['geometry', { frame: { x: 101, y: 100, w: 200, h: 120 } }],
    ['geometry', { frame: { x: 100, y: 100, w: 200, h: 120, rotation: 1 } }],
    ['motion', { step: 2 }],
    ['content', { fill: 'info' }],
  ] as const)('refuses a patch that breaks a %s lock', (lock, change) => {
    const d = board([rect('a', 100, 100, { locks: [lock] })]);
    const patched = structuredClone(d);
    Object.assign(patched.slides[0]?.objects?.[0] as DeckObject, change);
    expect(lockViolations(d, patched)[0]?.details).toMatchObject({ lock });
  });
});

describe('collisions with auto layout', () => {
  it('says which object was placed by hand and how to undo it', () => {
    const moved = deck.moveObject(ordered(), 'a', {
      frame: { x: 100, y: 300, w: 600, h: 200 },
    });
    const found = moved.diagnostics.find((d) => d.details?.rule === 'deck/overlap');
    expect(found?.message).toContain('auto layout does not move around a hand-placed frame');
    expect(found?.details?.manual).toEqual(['a']);
    const [collision] = deckCollisions(moved.diagnostics);
    expect(collision?.message).toContain('"a" has a hand-placed frame');
    expect(collision?.fix).toContain('remove its frame');
  });
});

describe('snapping and resizing', () => {
  it('snaps a moving box to the middle of the stage and to another box', () => {
    const moving = { x: 100, y: 100, w: 200, h: 100 };
    const snapped = deck.snapMove(moving, 337, 0, [], 8);
    expect(snapped).toMatchObject({ dx: 340, guides: [{ axis: 'x', at: 640 }] });
    const beside = deck.snapMove(moving, 0, 297, [{ x: 600, y: 400, w: 100, h: 50 }], 8);
    expect(beside.dy).toBe(300);
    expect(deck.snapMove(moving, 13, 17, [], 2)).toEqual({ dx: 13, dy: 17, guides: [] });
  });

  /** Where a corner of a turned frame lands on the stage. */
  const corner = (f: deck.Frame, sx: number, sy: number) => {
    const t = deck.turnPoint((sx * f.w) / 2, (sy * f.h) / 2, f.rotation);
    return { x: f.x + f.w / 2 + t.x, y: f.y + f.h / 2 + t.y };
  };

  it.each([0, 30, 90, 215])('keeps the far corner still at %d degrees', (rotation) => {
    const start = { x: 400, y: 260, w: 300, h: 140, rotation };
    let next = start;
    for (let i = 0; i < 10; i += 1) next = deck.resizeFrame(next, { x: -1, y: -1 }, -7, -3);
    const [was, now] = [corner(start, 1, 1), corner(next, 1, 1)];
    expect(Math.abs(now.x - was.x)).toBeLessThan(0.1);
    expect(Math.abs(now.y - was.y)).toBeLessThan(0.1);
  });

  it('keeps the ratio when asked, a least size, and the stage', () => {
    const start = { x: 100, y: 100, w: 200, h: 100, rotation: 0 };
    expect(deck.resizeFrame(start, { x: 1, y: 1 }, 100, 0, true)).toMatchObject({ w: 300, h: 150 });
    expect(deck.resizeFrame(start, { x: 1, y: 0 }, -900, 0).w).toBe(deck.MIN_HAND_SIDE);
    const wide = deck.resizeFrame(start, { x: 1, y: 0 }, 5000, 0);
    expect(wide.x + wide.w).toBeLessThanOrEqual(1280);
    expect(wide.w).toBeGreaterThan(1179);
  });

  it('snaps angles', () => {
    expect(deck.snapAngle(92, 'soft')).toBe(90);
    expect(deck.snapAngle(-2, 'soft')).toBe(0);
    expect(deck.snapAngle(52, 'steps')).toBe(45);
    expect(deck.snapAngle(-10.5, 'free')).toBe(349.5);
  });
});

describe('hand-placed geometry in the outputs', () => {
  const d = (): DeckDocument =>
    board(
      [
        {
          id: 'words',
          type: 'text',
          text: 'Turned words',
          frame: { x: 700, y: 80, w: 360, h: 90, rotation: 15 },
        },
        rect('box', 90, 420, { frame: { x: 90, y: 420, w: 300, h: 150, rotation: 330 } }),
        rect('line', 500, 500, {
          shape: 'arrow',
          frame: { x: 500, y: 560, w: 300, h: 40, rotation: 45 },
        }),
      ],
      { readingOrder: ['line', 'words', 'box'] },
    );

  it('writes each frame and turn into the web deck', () => {
    const { html } = compileDeck(d());
    expect(html).toContain(
      '#ak-o-words{left:700px;top:80px;width:360px;height:90px;z-index:1;rotate:15deg}',
    );
    expect(html).toContain(
      '#ak-o-box{left:90px;top:420px;width:300px;height:150px;z-index:2;rotate:330deg}',
    );
    const order = ['ak-o-line', 'ak-o-words', 'ak-o-box'].map((id) =>
      html.indexOf(`<div id="${id}"`),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('writes the same frames and turns into PowerPoint', () => {
    const slide = part(exportDeckPptx(d()).bytes as Uint8Array, 'ppt/slides/slide1.xml');
    const xfrm = (rot: number, x: number, y: number, w: number, h: number) =>
      `<a:xfrm rot="${rot * 60000}"><a:off x="${deck.toEmu(x)}" y="${deck.toEmu(y)}"/><a:ext cx="${deck.toEmu(w)}" cy="${deck.toEmu(h)}"/></a:xfrm>`;
    expect(slide).toContain(xfrm(15, 700, 80, 360, 90));
    expect(slide).toContain(xfrm(330, 90, 420, 300, 150));
    // A connector is the middle line of its box, turned about the same centre.
    expect(slide).toContain(xfrm(45, 500, 580, 300, 0));
  });
});

describe('edges of hand editing', () => {
  it('clamps only the side a resize pulls', () => {
    const thin = { x: 100, y: 100, w: 200, h: 4, rotation: 0 };
    expect(resizeFrame(thin, { x: 1, y: 0 }, 10, 0)).toMatchObject({ w: 210, h: 4, y: 100 });
    // A side already under the minimum is not grown by pulling it inward.
    expect(resizeFrame(thin, { x: 0, y: 1 }, 0, -10)).toMatchObject({ h: 4 });
    expect(resizeFrame(thin, { x: -1, y: 0 }, 500, 0)).toMatchObject({ w: 16, h: 4 });
  });

  it('says a group turn that leaves the stage does not fit', () => {
    const d = board([rect('a', 0, 0), rect('b', 1000, 0)]);
    const result = deck.rotateObjects(d, ['a', 'b'], 90);
    expect(result.ok).toBe(false);
    expect(rules(result)).toEqual(['deck/turn-off-stage']);
    expect(result.diagnostics[0]?.message).toContain('turn does not fit');
  });

  it('allows writing a visible content-locked object as not hidden', () => {
    const d = board([rect('a', 0, 0, { locks: ['content'] })]);
    const patched = structuredClone(d);
    Object.assign(held(patched, 'a') as DeckObject, { hidden: false });
    expect(lockViolations(d, patched)).toEqual([]);
    expect(deck.updateObject(d, 'a', { hidden: false }).ok).toBe(true);
  });

  it('refuses to drop the only frame of a free object', () => {
    const before = ordered();
    const free = deck.moveObject(before, 'a', {
      slot: null,
      frame: { x: 100, y: 400, w: 500, h: 100 },
    }).deck;
    for (const result of [
      deck.moveObject(free, 'a', { frame: null }),
      deck.updateObject(free, 'a', { frame: null }),
    ]) {
      expect(rules(result)).toEqual(['deck/no-layout-position']);
    }
  });

  it('refuses hiding a slide that holds a content-locked object', () => {
    const d = board([rect('a', 0, 0, { locks: ['content'] })]);
    expect(rules(deck.updateSlide(d, 's', { hidden: true }))).toEqual(['deck/locked']);
    const patched = structuredClone(d);
    Object.assign(patched.slides[0] as object, { hidden: true });
    expect(lockViolations(d, patched).map((v) => v.nodeId)).toEqual(['a']);
    expect(deck.updateSlide(patched, 's', { hidden: null }).ok).toBe(true);
    expect(deck.updateSlide(patched, 's', { hidden: true }).ok).toBe(true);
  });
});

describe('clipped text in a box placed by hand', () => {
  const long = 'Words that cannot fit in a box this small, however they are set. '.repeat(8);
  const words = (extra: object) =>
    board([{ id: 'a', type: 'text', text: long, ...extra } as never]);

  it('names the hand-placed frame', () => {
    const d = words({ frame: { x: 100, y: 100, w: 200, h: 60 } });
    const found = deck
      .resolveDeck(d)
      .diagnostics.find((x) => x.details?.rule === 'deck/text-overflow');
    expect(found?.message).toContain('"a" has a hand-placed frame');
    expect(() => compileDeck(d)).toThrow();
    const out = compileDeck(d, { allowOverflow: true });
    expect(out.diagnostics.map((x) => x.message).join('\n')).toContain('hand-placed frame');
  });
});
