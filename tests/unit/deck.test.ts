import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { deck } from '../../src/index.js';

const source = readFileSync(new URL('../../fixtures/decks/handoff.yaml', import.meta.url), 'utf8');
const load = () => {
  const result = deck.validateDeck(source);
  if (result.deck === undefined) throw new Error(JSON.stringify(result.diagnostics));
  return result.deck;
};
const small = (objects: unknown[], extra: Record<string, unknown> = {}) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [{ layout: 'title-content', objects, ...extra }],
});
const rules = (input: unknown, options = {}) =>
  deck.validateDeck(input, options).diagnostics.map((d) => d.details?.rule);
const allIds = (d: ReturnType<typeof load>) => {
  const ids = deck.deckIds(d);
  return [...ids.slides, ...ids.objects.flat()];
};
const objectOf = (d: ReturnType<typeof load>, id: string) =>
  deck
    .resolveDeck(d)
    .slides.flatMap((s) => s.objects)
    .find((o) => o.id === id);

describe('validation', () => {
  it('accepts the bilingual fixture without findings', () => {
    expect(deck.validateDeck(source).diagnostics).toEqual([]);
  });

  it.each([
    [
      'deck/duplicate-id',
      small([
        { type: 'text', id: 'a', text: 'x' },
        { type: 'text', id: 'a', text: 'y' },
      ]),
    ],
    ['deck/dangling-reference', small([{ type: 'text', text: 'x' }], { readingOrder: ['nope'] })],
    ['deck/dangling-reference', small([{ type: 'image', src: 'asset:none', alt: 'a' }])],
    ['deck/bounds', small([{ type: 'text', text: 'x', frame: { x: 1200, y: 0, w: 200, h: 40 } }])],
    ['deck/range', small([{ type: 'text', text: 'x', frame: { w: 0 } }])],
    ['deck/unknown-field', small([{ type: 'text', text: 'x', colour: 'red' }])],
    ['deck/unknown-type', small([{ type: 'video' }])],
    ['deck/unknown-slot', small([{ type: 'text', text: 'x', slot: 'media' }])],
    ['deck/remote-media', small([{ type: 'image', src: 'https://example.com/a.png', alt: 'a' }])],
    ['deck/table-shape', small([{ type: 'table', columns: ['a', 'b'], rows: [['1']] }])],
    [
      'deck/chart-shape',
      small([
        {
          type: 'chart',
          chart: 'line',
          categories: ['a'],
          series: [{ name: 's', values: [1, 2] }],
        },
      ]),
    ],
    ['deck/text-content', small([{ type: 'text' }])],
    ['deck/range', small([{ type: 'text', text: 'x', fontSize: 6 }])],
  ])('refuses %s with a path', (rule, input) => {
    const result = deck.validateDeck(input);
    expect(result.ok).toBe(false);
    const found = result.diagnostics.find((d) => d.details?.rule === rule);
    expect(found?.path).toMatch(/^slides\[0\]/u);
  });

  it('refuses raw markup keys and unknown versions', () => {
    expect(deck.validateDeck(small([{ type: 'text', text: 'x', html: '<b>' }])).ok).toBe(false);
    expect(deck.validateDeck({ ...small([]), version: 2 }).ok).toBe(false);
  });

  it('validates a widget block with the Page Spec rules', () => {
    const bad = deck.validateDeck(small([{ type: 'block', block: { type: 'callout' } }]));
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]?.path).toBe('slides[0].objects[0].block.title');
    expect(
      deck.validateDeck(
        small([{ type: 'block', block: { type: 'callout', title: 'Hi', text: 'x' } }]),
      ).ok,
    ).toBe(true);
  });
});

describe('geometry and text metrics', () => {
  it('is deterministic and stays on the stage', () => {
    const first = deck.resolveDeck(load());
    expect(JSON.stringify(deck.resolveDeck(load()))).toBe(JSON.stringify(first));
    for (const slide of first.slides) {
      for (const { frame } of slide.objects) {
        expect(frame.x + frame.w).toBeLessThanOrEqual(1280);
        expect(frame.y + frame.h).toBeLessThanOrEqual(720);
      }
    }
    expect(deck.toEmu(deck.STAGE.width)).toBe(12_192_000);
  });

  it('breaks a long Vietnamese title into the same lines, decomposed or composed', () => {
    const composed = objectOf(load(), 'cover-title')?.text;
    expect(composed?.paragraphs[0]?.lines.length).toBeGreaterThan(1);
    expect(composed?.overflow).toBe(false);
    const decomposed = deck.validateDeck(source.normalize('NFD')).deck as ReturnType<typeof load>;
    expect(objectOf(decomposed, 'cover-title')?.text?.paragraphs[0]?.lines).toEqual(
      composed?.paragraphs[0]?.lines,
    );
  });

  it('shrinks only to the slot minimum, then reports overflow; strict refuses', () => {
    const long = small([{ type: 'text', slot: 'title', text: 'Tăng trưởng bền vững '.repeat(30) }]);
    const result = deck.validateDeck(long);
    expect(result.ok).toBe(true);
    expect(rules(long)).toContain('deck/text-overflow');
    expect(deck.resolveDeck(result.deck as never).slides[0]?.objects[0]?.text?.fontSize).toBe(28);
    expect(deck.validateDeck(long, { strict: true }).ok).toBe(false);
  });

  it('reports missing glyphs and unmeasured fonts', () => {
    expect(rules(small([{ type: 'text', text: '汉字' }]))).toContain('deck/missing-glyph');
    const custom = {
      ...small([{ type: 'text', text: 'x' }]),
      theme: { tokens: { 'font-body': 'Calibri, sans-serif' } },
    };
    expect(rules(custom)).toContain('deck/font-not-measured');
  });

  it('shares a slot between objects and keeps hidden ones out of the flow', () => {
    const d = deck.validateDeck(
      small([
        { type: 'text', id: 'a', slot: 'body', text: 'a' },
        { type: 'text', id: 'h', slot: 'body', text: 'h', hidden: true },
        { type: 'text', id: 'b', slot: 'body', text: 'b' },
      ]),
    ).deck as ReturnType<typeof load>;
    expect(objectOf(d, 'a')?.frame).toMatchObject({ y: 200, h: 220 });
    expect(objectOf(d, 'b')?.frame).toMatchObject({ y: 436, h: 220 });
  });

  it('orders reading by slot, with an authored override first', () => {
    const d = load();
    expect(deck.resolveDeck(d).slides[1]?.readingOrder).toEqual([
      'story-title',
      'story-body',
      'story-photo',
    ]);
    const slide = d.slides[1] as (typeof d.slides)[number];
    slide.readingOrder = ['story-photo'];
    expect(deck.resolveDeck(d).slides[1]?.readingOrder).toEqual([
      'story-photo',
      'story-title',
      'story-body',
    ]);
  });
});

describe('operations keep unaffected ids', () => {
  const bare = () =>
    deck.validateDeck(
      small([
        { type: 'text', slot: 'title', text: 'a' },
        { type: 'text', text: 'b' },
      ]),
    ).deck as ReturnType<typeof load>;

  it('migrate writes the derived ids out, unchanged', () => {
    const before = allIds(bare());
    const migrated = deck.migrateDeck(bare());
    expect(migrated.ok).toBe(true);
    expect(migrated.deck.slides[0]?.id).toBe(before[0]);
    expect(allIds(migrated.deck)).toEqual(before);
  });

  it('move, duplicate and reorder', () => {
    const d = load();
    const moved = deck.moveSlide(d, 'plan', 0);
    expect(moved.deck.slides.map((s) => s.id)).toEqual([
      'plan',
      'cover',
      'story',
      'numbers',
      'backup',
    ]);
    expect(new Set(allIds(moved.deck))).toEqual(new Set(allIds(d)));

    const copied = deck.duplicateSlide(d, 'story');
    expect(copied.created).toEqual([
      'story-copy',
      'story-title-copy',
      'story-body-copy',
      'story-photo-copy',
    ]);
    expect(allIds(copied.deck).filter((id) => !id.includes('-copy'))).toEqual(allIds(d));

    const object = deck.duplicateObject(d, 'plan-step-1');
    expect(object.created).toEqual(['plan-step-1-copy']);
    const reordered = deck.reorderObject(d, 'story-photo', 0);
    expect(new Set(allIds(reordered.deck))).toEqual(new Set(allIds(d)));

    const across = deck.moveObject(d, 'plan-arrow-1', { slide: 'numbers' });
    expect(across.ok).toBe(true);
    expect(across.deck.slides[2]?.objects?.at(-1)?.id).toBe('plan-arrow-1');
    expect(deck.removeObject(d, 'plan-arrow-1').deck.slides[3]?.objects).toHaveLength(5);
  });

  it('refuses locked edits and keeps a locked frame when the layout changes', () => {
    const locked = deck.updateObject(load(), 'story-title', {
      locks: ['content', 'geometry', 'motion'],
    }).deck;
    for (const result of [
      deck.updateObject(locked, 'story-title', { text: 'x' }),
      deck.updateObject(locked, 'story-title', { step: 1 }),
      deck.moveObject(locked, 'story-title', { frame: { x: 0 } }),
      deck.removeObject(locked, 'story-title'),
    ]) {
      expect(result.ok).toBe(false);
      expect(result.diagnostics[0]?.details?.rule).toBe('deck/locked');
      expect(result.deck).toBe(locked);
    }
    const before = objectOf(locked, 'story-title')?.frame;
    const relaid = deck.setSlideLayout(locked, 'story', 'title-content');
    expect(relaid.ok).toBe(true);
    expect(objectOf(relaid.deck, 'story-title')?.frame).toEqual(before);
    expect(objectOf(relaid.deck, 'story-photo')?.frame).not.toEqual(
      objectOf(locked, 'story-photo')?.frame,
    );
  });

  it('returns the input when an edit would make the deck invalid', () => {
    const d = load();
    const result = deck.moveObject(d, 'story-title', { frame: { x: 1279 } });
    expect(result.ok).toBe(false);
    expect(result.deck).toBe(d);
  });
});

describe('audience projection', () => {
  it('drops notes, timing, hidden content and the assets only it used', () => {
    const d = load();
    const photo = d.slides[1]?.objects?.[2];
    if (photo !== undefined) photo.hidden = true;
    const text = JSON.stringify(deck.audienceDeck(d));
    for (const secret of [
      'Chào mừng',
      'Internal only',
      'backup-title',
      '"duration"',
      'story-photo',
      '"harbour"',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(d.slides[0]?.notes).toBeDefined();
    expect(deck.validateDeck(deck.audienceDeck(d)).ok).toBe(true);
  });

  it('moves nothing and renames nothing', () => {
    const full = deck.resolveDeck(load());
    const shown = deck.resolveDeck(deck.audienceDeck(load()));
    const frames = (r: typeof full) =>
      r.slides
        .filter((s) => !s.hidden)
        .map((s) => [s.id, s.objects.filter((o) => !o.hidden).map((o) => [o.id, o.frame])]);
    expect(frames(shown)).toEqual(frames(full));
  });
});

describe('discovery', () => {
  it('describes every type and layout, and its example validates', () => {
    const described = deck.describeDeck();
    expect(Object.keys(described.objects)).toEqual([...deck.OBJECT_TYPES]);
    expect(Object.keys(described.layouts).length).toBeGreaterThanOrEqual(12);
    expect(deck.validateDeck(described.example).diagnostics).toEqual([]);
    expect(deck.formatDeckDescription(described).length).toBeLessThan(6000);
  });
});

describe('describe deck', () => {
  it('is reachable from the CLI', async () => {
    let out = '';
    const code = await run(['describe', 'deck'], {
      stdout: (text) => {
        out += text;
      },
      stderr: () => {},
    });
    expect(code).toBe(0);
    expect(out).toContain('object chart');
    expect(out).toContain('image-story: title, body, media');
  });
});

describe('connectors over text', () => {
  const label = {
    type: 'text',
    id: 'label',
    text: 'x',
    frame: { x: 200, y: 200, w: 200, h: 100 },
  };
  const connector = (frame: Record<string, number>) =>
    small([label, { type: 'shape', shape: 'arrow', id: 'go', frame }], { layout: 'blank' });

  it.each([
    ['runs through the text', { x: 100, y: 230, w: 500, h: 40 }],
    ['ends inside the text', { x: 100, y: 230, w: 150, h: 40 }],
    ['is turned to cross it', { x: 200, y: 230, w: 200, h: 40, rotation: 90 }],
  ])('warns when the segment %s', (_name, frame) => {
    expect(rules(connector(frame))).toContain('deck/overlap');
  });

  it.each([
    ['touches an edge end on', { x: 100, y: 230, w: 100, h: 40 }],
    ['runs along an edge', { x: 100, y: 180, w: 500, h: 40 }],
    ['only has a box over the text', { x: 100, y: 120, w: 500, h: 120 }],
    ['passes a corner diagonally', { x: 80, y: 140, w: 200, h: 40, rotation: -45 }],
  ])('stays quiet when the segment %s', (_name, frame) => {
    expect(rules(connector(frame))).not.toContain('deck/overlap');
  });
});
