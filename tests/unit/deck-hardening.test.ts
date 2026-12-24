import { readFileSync } from 'node:fs';
import Ajv2020Import from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';
import { deck } from '../../src/index.js';

const Ajv2020 = Ajv2020Import as unknown as new (options: {
  strict: boolean;
}) => { compile: (schema: unknown) => (value: unknown) => boolean };

const fixture = readFileSync(new URL('../../fixtures/decks/handoff.yaml', import.meta.url), 'utf8');
const load = (): DeckDocument => deck.validateDeck(fixture).deck as DeckDocument;
const pixel = () => ({ ...(load().assets?.harbour as object) });

const make = (
  objects: unknown[],
  layout = 'title-content',
  extra: Record<string, unknown> = {},
): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [{ id: 's', layout, objects: objects as DeckObject[] }],
  ...extra,
});
const rules = (input: unknown, options = {}) =>
  deck.validateDeck(input, options).diagnostics.map((d) => d.details?.rule);
const frames = (d: DeckDocument) =>
  new Map(
    deck
      .resolveDeck(d)
      .slides.flatMap((s) => s.objects)
      .map((o) => [o.id, o.frame]),
  );

describe('audience assets', () => {
  it('keeps what visible content uses, nested widgets included, and drops the rest', () => {
    const d = make(
      [
        { type: 'image', id: 'seen', src: 'asset:pub', alt: 'a' },
        { type: 'image', id: 'unseen', src: 'asset:priv', alt: 'a', hidden: true },
        {
          type: 'block',
          id: 'widget',
          block: {
            type: 'section',
            title: 'S',
            blocks: [{ type: 'image', src: 'asset:nested', alt: 'n' }],
          },
        },
      ],
      'title-content',
      { assets: { pub: pixel(), priv: pixel(), nested: pixel() } },
    );
    expect(deck.validateDeck(d).diagnostics.filter((x) => x.severity === 'error')).toEqual([]);
    const shown = deck.audienceDeck(d);
    expect(Object.keys(shown.assets ?? {})).toEqual(['pub', 'nested']);
    expect(deck.validateDeck(shown).ok).toBe(true);
  });
});

describe('audience assets across many widgets', () => {
  const widget = (id: string, src: string) => ({
    type: 'block',
    id,
    block: { type: 'image', src, alt: 'n' },
  });

  it('gives the union of what each widget uses, from one shared asset map', () => {
    const assets = { a: pixel(), unused: pixel(), b: pixel() };
    const d = make(
      [widget('one', 'asset:b'), widget('two', 'asset:a'), widget('three', 'asset:b')],
      'blank',
      { assets },
    );
    const before = JSON.stringify(d);
    const shown = deck.audienceDeck(d);
    expect(shown.assets).toEqual({ a: assets.a, b: assets.b });
    expect(Object.keys(shown.assets ?? {})).toEqual(['a', 'b']);
    expect(JSON.stringify(deck.audienceDeck(d))).toBe(JSON.stringify(shown));
    expect(JSON.stringify(d)).toBe(before);
  });
});

describe('links', () => {
  const span = (href: string) => [{ text: 'x', href }];
  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    '\u0001javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'file:///etc/passwd',
    '//example.com/x',
  ])('refuses %j in text, list items and shapes', (href) => {
    for (const object of [
      { type: 'text', text: span(href) },
      { type: 'text', items: [span(href)] },
      { type: 'text', items: [{ text: span(href), level: 1 }] },
      { type: 'shape', shape: 'rect', text: span(href) },
    ]) {
      expect(deck.validateDeck(make([object])).ok).toBe(false);
    }
  });

  it('accepts relative, anchor, https and mailto links', () => {
    for (const href of ['docs/a.html', '#a', 'https://example.com', 'mailto:a@example.com']) {
      expect(deck.validateDeck(make([{ type: 'text', text: span(href) }])).ok).toBe(true);
    }
  });
});

describe('frames', () => {
  it('gives every object a positive frame or refuses the slide, for every layout and count', () => {
    for (const layout of deck.LAYOUTS) {
      for (const slot of layout.slots) {
        for (let count = 1; count <= deck.DECK_LIMITS.maxObjects; count += 1) {
          const type = slot.accepts[0];
          const object =
            type === 'text'
              ? { type: 'text', text: 'x', slot: slot.name }
              : { type: 'shape', shape: 'rect', slot: slot.name };
          const d = make(
            Array.from({ length: count }, () => ({ ...object })),
            layout.name,
          );
          const result = deck.validateDeck(d);
          if (!result.ok) {
            expect(result.diagnostics.map((x) => x.details?.rule)).toContain('deck/slot-full');
            continue;
          }
          for (const frame of frames(d).values()) {
            expect(Math.min(frame.w, frame.h)).toBeGreaterThanOrEqual(1);
          }
        }
      }
    }
  });
});

describe('geometry locks', () => {
  it('holds locked objects when a neighbour changes slot', () => {
    const t = (id: string, extra = {}) => ({ type: 'text', id, text: id, ...extra });
    const locked = { locks: ['geometry'] };
    const d = make(
      [
        t('a'),
        t('b', locked),
        t('b2', locked),
        t('b3', { ...locked, frame: { x: 656, y: 200, w: 544, h: 456 } }),
      ],
      'comparison',
    );
    const moved = deck.moveObject(d, 'a', { slot: 'left' });
    expect(moved.ok).toBe(true);
    for (const id of ['b', 'b2', 'b3'])
      expect(frames(moved.deck).get(id)).toEqual(frames(d).get(id));
  });

  it('holds locked objects through random edits', () => {
    let seed = 20260101;
    const random = (n: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const pick = <T>(list: readonly T[]): T => list[random(list.length)] as T;
    const layouts = ['title-content', 'comparison', 'kpi', 'process', 'cover'];
    for (let round = 0; round < 150; round += 1) {
      const layout = pick(layouts);
      const slots = deck.getLayout(layout)?.slots.filter((s) => s.accepts.includes('text')) ?? [];
      let d = make(
        Array.from({ length: 2 + random(5) }, (_, i) => ({
          type: 'text',
          id: `o${i}`,
          text: 'x',
          ...(random(3) === 0 ? { slot: pick(slots).name } : {}),
          ...(random(5) === 0 ? { frame: { x: 10 * random(40), y: 100, w: 300, h: 80 } } : {}),
          ...(random(6) === 0 ? { hidden: true } : {}),
          ...(random(2) === 0 ? { locks: ['geometry'] } : {}),
        })),
        layout,
      );
      if (!deck.validateDeck(d).ok) continue;
      for (let step = 0; step < 6; step += 1) {
        const objects = d.slides[0]?.objects ?? [];
        if (objects.length === 0) break;
        const id = pick(objects).id as string;
        const result = pick([
          () => deck.moveObject(d, id, { slot: pick(slots).name }),
          () => deck.moveObject(d, id, { slot: null, frame: { x: 0, y: 0, w: 100, h: 100 } }),
          () => deck.moveObject(d, id, { frame: null }),
          () => deck.removeObject(d, id),
          () => deck.duplicateObject(d, id),
          () => deck.reorderObject(d, id, random(6)),
          () => deck.updateObject(d, id, { hidden: random(2) === 0 }),
          () => deck.setSlideLayout(d, 's', pick(layouts)),
        ])();
        const before = frames(d);
        const after = frames(result.deck);
        for (const object of objects) {
          if (object.locks?.includes('geometry') !== true || !after.has(object.id as string))
            continue;
          // Showing or hiding the object itself is not a move by a neighbour.
          if (object.id === id) continue;
          expect(after.get(object.id as string), `round ${round} step ${step}`).toEqual(
            before.get(object.id as string),
          );
        }
        d = result.deck;
      }
    }
  });
});

describe('horizontal overflow', () => {
  const narrow = [
    { type: 'text', text: 'Wide', frame: { x: 0, y: 0, w: 1, h: 700 } },
    {
      type: 'table',
      columns: Array.from({ length: 12 }, (_, i) => `c${i}`),
      rows: [],
      frame: { x: 0, y: 0, w: 10, h: 700 },
    },
  ];
  it.each(narrow)('reports a $type too narrow to draw, as an error when strict', (object) => {
    const d = make([object]);
    const rule = object.type === 'text' ? 'deck/text-overflow' : 'deck/table-overflow';
    expect(rules(d)).toContain(rule);
    expect(deck.validateDeck(d, { strict: true }).ok).toBe(false);
  });
});

describe('hostile keys and values', () => {
  it.each(['toString', 'valueOf', 'hasOwnProperty'])('refuses the unknown field %s', (key) => {
    expect(rules(make([{ type: 'text', text: 'x', [key]: 'y' }]))).toContain('deck/unknown-field');
  });

  it.each(['__proto__', 'constructor', 'prototype'])('refuses to write %s', (key) => {
    const changes = JSON.parse(`{"${key}":{"polluted":true}}`) as Record<string, unknown>;
    const d = make([{ type: 'text', id: 'a', text: 'x' }]);
    const result = deck.updateObject(d, 'a', changes);
    expect(result.diagnostics[0]?.details?.rule).toBe('deck/fixed-field');
    expect(result.deck).toBe(d);
  });

  it.each(['__proto__', 'constructor', 'toString'])('diagnoses the theme %s', (theme) => {
    expect(deck.validateDeck(make([], 'blank', { theme })).ok).toBe(false);
  });

  it('diagnoses a cyclic theme', () => {
    const theme: Record<string, unknown> = { tokens: {} };
    theme.self = theme;
    expect(deck.validateDeck(make([], 'blank', { theme })).ok).toBe(false);
  });

  it('refuses a function value and a non-number index', () => {
    const d = load();
    expect(deck.updateObject(d, 'story-body', { text: () => 'x' }).ok).toBe(false);
    expect(deck.moveSlide(d, 'plan', Number.NaN).ok).toBe(false);
    expect(deck.reorderObject(d, 'story-body', Number.NaN).ok).toBe(false);
  });
});

describe('overlap', () => {
  const at = (id: string, x: number, type = 'text') => ({
    ...(type === 'text' ? { type, text: 'x' } : { type, shape: 'rect' }),
    id,
    frame: { x, y: 0, w: 100, h: 50 },
  });

  it('warns when objects cover each other', () => {
    const result = deck.validateDeck(make([at('a', 0), at('b', 50)]));
    expect(result.ok).toBe(true);
    expect(result.diagnostics.map((d) => d.details?.rule)).toContain('deck/overlap');
  });

  it('stays quiet for neighbours and for a backdrop behind its content', () => {
    expect(rules(make([at('a', 0), at('b', 100)]))).toEqual([]);
    expect(rules(make([at('back', 0, 'shape'), at('label', 0)]))).toEqual([]);
  });
});

describe('copies of widgets', () => {
  it('gives the blocks inside a copy their own ids', () => {
    const d = make([
      {
        type: 'block',
        id: 'w',
        block: {
          type: 'section',
          id: 'sec',
          title: 'S',
          blocks: [{ type: 'heading', id: 'h', text: 'H' }],
        },
      },
    ]);
    for (const result of [deck.duplicateObject(d, 'w'), deck.duplicateSlide(d, 's')]) {
      expect(result.ok).toBe(true);
      const text = JSON.stringify(result.deck);
      for (const id of ['sec', 'h']) {
        expect(text.match(new RegExp(`"id":"${id}"`, 'gu'))).toHaveLength(1);
        expect(text).toContain(`"id":"${id}-copy"`);
      }
    }
  });
});

describe('slivers', () => {
  const rect = (i: number, extra: object = {}) => ({
    type: 'shape',
    id: `r${i}`,
    shape: 'rect',
    slot: 'body',
    ...extra,
  });
  const closing = (objects: unknown[]) => ({
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    slides: [{ layout: 'closing', objects }],
  });

  it('refuses a slot share below the minimum readable size', () => {
    const result = deck.validateDeck(closing([0, 1, 2, 3, 4, 5].map((i) => rect(i))), {
      strict: true,
    });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.details?.rule)).toContain('deck/slot-full');
    expect(result.diagnostics[0]?.message).toContain(String(deck.DECK_LIMITS.minSlotSide));
  });

  it('leaves a thin size the author wrote alone', () => {
    const accent = rect(0, { frame: { x: 80, y: 300, w: 200, h: 4 } });
    expect(deck.validateDeck(closing([accent]), { strict: true }).ok).toBe(true);
  });
});

describe('the published schema and the validator', () => {
  const ajv = new Ajv2020({ strict: false }).compile(deck.DECK_JSON_SCHEMA);
  const titled = (title: string, objects: unknown[] = []) => ({
    kind: 'deck',
    version: 1,
    meta: { title },
    slides: [{ layout: 'blank', objects }],
  });

  it('count length in code points', () => {
    const limit = deck.DECK_JSON_SCHEMA.properties?.meta?.properties?.title?.maxLength as number;
    for (const [title, ok] of [
      ['😀'.repeat(limit), true],
      ['😀'.repeat(limit + 1), false],
    ] as const) {
      expect(ajv(titled(title))).toBe(ok);
      const rules = deck.validateDeck(titled(title)).diagnostics.map((d) => d.details?.rule);
      expect(rules.includes('deck/length')).toBe(!ok);
    }
  });

  it('both want exactly one of text or items', () => {
    const frame = { x: 0, y: 0, w: 100, h: 50 };
    for (const [content, ok] of [
      [{ text: 'a' }, true],
      [{ items: ['a'] }, true],
      [{}, false],
      [{ text: 'a', items: ['a'] }, false],
    ] as const) {
      const d = titled('T', [{ type: 'text', frame, ...content }]);
      expect(ajv(d)).toBe(ok);
      expect(deck.validateDeck(d).ok).toBe(ok);
    }
  });
});

describe('deck links', () => {
  it.each([
    ' javascript:alert(1)',
    ' https://example.com',
    'https://example.com ',
    '\u00a0https://example.com',
    'https://exa\tmple.com',
    '\u2028#a',
  ])('refuses %j', (href) => {
    const d = {
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      slides: [
        { layout: 'title-content', objects: [{ type: 'text', text: [{ text: 'a', href }] }] },
      ],
    };
    const result = deck.validateDeck(d);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((x) => x.details?.rule)).toContain('deck/link');
  });
});

describe('overlap exemptions', () => {
  const overlaps = (second: object) =>
    deck
      .validateDeck({
        kind: 'deck',
        version: 1,
        meta: { title: 'T' },
        slides: [
          {
            layout: 'blank',
            objects: [
              { type: 'table', columns: ['a'], rows: [], frame: { x: 0, y: 0, w: 300, h: 200 } },
              {
                type: 'shape',
                shape: 'rect',
                frame: { x: 200, y: 100, w: 300, h: 200 },
                ...second,
              },
            ],
          },
        ],
      })
      .diagnostics.filter((d) => d.details?.rule === 'deck/overlap').length;

  it('ignores connectors, arrows and objects that are never shown', () => {
    expect(overlaps({ shape: 'line' })).toBe(0);
    expect(overlaps({ shape: 'arrow' })).toBe(0);
    expect(overlaps({ hidden: true })).toBe(0);
  });

  it('still reports objects revealed one after the other, which end up on top of each other', () => {
    expect(overlaps({ step: 1 })).toBe(1);
  });
});

describe('text that looks like an asset reference', () => {
  it('does not keep a private asset in the audience copy', () => {
    const source = deck.validateDeck(fixture).deck as DeckDocument;
    const image = Object.values(source.assets as Record<string, unknown>)[0];
    const d = {
      kind: 'deck',
      version: 1,
      meta: { title: 'asset:secret' },
      assets: { secret: image, shown: image, linked: image },
      slides: [
        {
          layout: 'blank',
          objects: [
            { type: 'text', text: 'asset:secret', frame: { x: 0, y: 0, w: 400, h: 60 } },
            {
              type: 'table',
              columns: ['asset:secret'],
              rows: [['asset:secret']],
              frame: { x: 0, y: 100, w: 400, h: 100 },
            },
            {
              type: 'block',
              block: { type: 'text', text: 'asset:secret' },
              frame: { x: 0, y: 220, w: 400, h: 100 },
            },
            {
              type: 'image',
              src: 'asset:shown',
              alt: 'a',
              frame: { x: 0, y: 340, w: 400, h: 100 },
            },
            {
              type: 'block',
              block: { type: 'image', src: 'asset:linked', alt: 'a' },
              frame: { x: 500, y: 340, w: 400, h: 100 },
            },
          ],
        },
        {
          layout: 'blank',
          hidden: true,
          objects: [
            { type: 'image', src: 'asset:secret', alt: 'a', frame: { x: 0, y: 0, w: 100, h: 100 } },
          ],
        },
      ],
    };
    const validated = deck.validateDeck(d);
    expect(validated.diagnostics.filter((x) => x.severity === 'error')).toEqual([]);
    const shown = deck.audienceDeck(validated.deck as DeckDocument);
    expect(Object.keys(shown.assets ?? {}).sort()).toEqual(['linked', 'shown']);
  });
});
