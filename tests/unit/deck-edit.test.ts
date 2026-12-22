import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DeckDocument, Slide } from '../../src/deck/types.js';
import { deck } from '../../src/index.js';

const fixture = readFileSync(new URL('../../fixtures/decks/handoff.yaml', import.meta.url), 'utf8');
const load = (): DeckDocument => deck.validateDeck(fixture).deck as DeckDocument;

const box = (id: string, x: number, y: number, extra: object = {}) => ({
  type: 'shape' as const,
  id,
  shape: 'rect' as const,
  frame: { x, y, w: 100, h: 50 },
  ...extra,
});
const board = (objects: unknown[], extra: Partial<Slide> = {}): DeckDocument => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [{ id: 's', layout: 'blank', objects: objects as never, ...extra }],
});
const frameOf = (d: DeckDocument, id: string) =>
  d.slides.flatMap((s) => s.objects ?? []).find((o) => o.id === id)?.frame;
const rulesOf = (result: { diagnostics: { details?: Record<string, unknown> }[] }) =>
  result.diagnostics.map((d) => d.details?.rule);
const three = () => board([box('a', 0, 0), box('b', 130, 200), box('c', 500, 300)]);

describe('groups, sources and sections', () => {
  const grouped = { id: 'g', members: ['a', 'b'] };

  it.each([
    ['deck/dangling-reference', { groups: [{ id: 'g', members: ['a', 'nope'] }] }],
    ['deck/group-overlap', { groups: [grouped, { id: 'h', members: ['b', 'c'] }] }],
    ['deck/duplicate-id', { groups: [{ id: 'a', members: ['b', 'c'] }] }],
    ['deck/count', { groups: [{ id: 'g', members: ['a'] }] }],
    ['deck/source-reference', { sources: [{ ref: '/etc/notes.md' }] }],
    ['deck/source-reference', { sources: [{ ref: '../outside.md#a' }] }],
    ['deck/source-reference', { sources: [{ ref: 'C:\\notes.md' }] }],
    ['deck/source-reference', { sources: [{ ref: 'https://example.com/a' }] }],
  ])('refuses %s', (rule, extra) => {
    const result = deck.validateDeck({ ...three(), slides: [{ ...three().slides[0], ...extra }] });
    expect(result.ok).toBe(false);
    expect(rulesOf(result)).toContain(rule);
  });

  it('accepts relative sources with anchors and a section', () => {
    const d = board([], {
      section: 'Results',
      sources: [{ ref: 'reports/q4.md#Doanh thu' }, { ref: '#kpi-1', label: 'KPI' }],
    });
    expect(deck.validateDeck(d).ok).toBe(true);
  });

  it('keeps groups consistent through duplicate and remove', () => {
    const d = board([box('a', 0, 0), box('b', 130, 200), box('c', 500, 300)], {
      groups: [grouped],
    });
    const copy = deck.duplicateSlide(d, 's');
    expect(copy.ok).toBe(true);
    const group = copy.deck.slides[1]?.groups?.[0];
    expect(group?.id).toBe('g-copy');
    expect(group?.members).toEqual(['a-copy', 'b-copy']);
    expect(deck.removeObject(d, 'a').deck.slides[0]?.groups).toBeUndefined();
  });

  it('refuses to remove a slide holding any locked object', () => {
    for (const lock of ['content', 'geometry', 'motion']) {
      const result = deck.removeSlide(board([box('a', 0, 0, { locks: [lock] })]), 's');
      expect(rulesOf(result)).toContain('deck/locked');
    }
  });
});

describe('adding and updating', () => {
  it('adds a slide and an object with new ids and leaves every other id alone', () => {
    const d = load();
    const added = deck.addSlide(d, {
      layout: 'title-content',
      objects: [{ type: 'text', text: 'Mới' }],
    });
    expect(added.ok).toBe(true);
    expect(added.created).toHaveLength(2);
    expect(added.deck.slides.slice(0, -1)).toEqual(d.slides);
    const object = deck.addObject(added.deck, added.created[0] as string, box('z', 0, 0));
    expect(object.ok).toBe(true);
    expect(object.created).toEqual(['z']);
    expect(rulesOf(deck.addObject(object.deck, 'cover', box('z', 0, 0)))).toContain(
      'deck/duplicate-id',
    );
  });

  it('sets and clears slide fields, and refuses the others', () => {
    const set = deck.updateSlide(load(), 'cover', { section: 'Mở đầu', notes: null, duration: 90 });
    expect(set.deck.slides[0]).toMatchObject({ section: 'Mở đầu', duration: 90 });
    expect(set.deck.slides[0]?.notes).toBeUndefined();
    for (const changes of [{ layout: 'blank' }, JSON.parse('{"__proto__":{}}')]) {
      expect(rulesOf(deck.updateSlide(load(), 'cover', changes))).toContain('deck/fixed-field');
    }
  });
});

describe('arranging', () => {
  it('groups and ungroups, and moves a group as one unit', () => {
    const made = deck.groupObjects(three(), ['a', 'b'], { name: 'pair' });
    expect(made.ok).toBe(true);
    const id = made.created[0] as string;
    const moved = deck.nudgeObjects(made.deck, [id], 10, 5).deck;
    expect(frameOf(moved, 'a')).toMatchObject({ x: 10, y: 5 });
    expect(frameOf(moved, 'b')).toMatchObject({ x: 140, y: 205 });
    expect(frameOf(moved, 'c')).toMatchObject({ x: 500, y: 300 });
    expect(rulesOf(deck.groupObjects(made.deck, ['a', 'c']))).toContain('deck/group-overlap');
    expect(deck.ungroupObjects(made.deck, id).deck.slides[0]?.groups).toBeUndefined();
  });

  it('stops a nudge at the stage edge without changing relative positions', () => {
    const moved = deck.nudgeObjects(three(), ['a', 'b'], -50, 0).deck;
    expect(frameOf(moved, 'a')?.x).toBe(0);
    expect(frameOf(moved, 'b')?.x).toBe(130);
  });

  it.each([
    ['left', 'x', [0, 0, 0]],
    ['right', 'x', [500, 500, 500]],
    ['top', 'y', [0, 0, 0]],
    ['middle', 'y', [150, 150, 150]],
  ] as const)('aligns %s', (edge, axis, expected) => {
    const aligned = deck.alignObjects(three(), ['a', 'b', 'c'], edge).deck;
    expect(['a', 'b', 'c'].map((id) => frameOf(aligned, id)?.[axis])).toEqual(expected);
  });

  it('distributes with equal gaps and keeps the outer two', () => {
    const d = deck.distributeObjects(three(), ['c', 'a', 'b'], 'horizontal').deck;
    expect(['a', 'b', 'c'].map((id) => frameOf(d, id)?.x)).toEqual([0, 250, 500]);
  });

  it('refuses to move a geometry-locked object, and does nothing else', () => {
    const d = board([box('a', 0, 0), box('b', 130, 200, { locks: ['geometry'] })]);
    const result = deck.alignObjects(d, ['a', 'b'], 'left');
    expect(rulesOf(result)).toContain('deck/locked');
    expect(result.deck).toBe(d);
  });

  it('returns objects to the layout, keeping free and locked ones', () => {
    const d = load();
    const moved = deck.moveObject(d, 'story-body', { frame: { x: 10 } }).deck;
    expect(deck.resetObject(moved, 'story-body').deck).toEqual(d);
    expect(deck.resetSlide(moved, 'story').deck).toEqual(d);
    const free = board([box('a', 5, 5), box('b', 130, 200, { locks: ['geometry'] })]);
    expect(deck.resetSlide(free, 's').deck).toEqual(free);
    expect(rulesOf(deck.resetObject(free, 'a'))).toContain('deck/no-layout-position');
  });
});

describe('audience allowlist', () => {
  it('has a visibility for every field of the schema', () => {
    const schema = deck.DECK_JSON_SCHEMA;
    const slide = schema.properties?.slides?.items;
    const shapes = {
      deck: schema,
      meta: schema.properties?.meta,
      slide,
      group: slide?.properties?.groups?.items,
      ...deck.DECK_OBJECT_SCHEMAS,
    };
    const unclassified = Object.entries(shapes).flatMap(([kind, shape]) =>
      Object.keys(shape?.properties ?? {})
        .filter((field) => deck.DECK_FIELD_VISIBILITY[kind]?.[field] === undefined)
        .map((field) => `${kind}.${field}`),
    );
    expect(unclassified).toEqual([]);
  });

  it('drops a field nobody classified', () => {
    const d = load();
    (d.slides[0] as unknown as Record<string, unknown>).internalCost = 'secret-cost';
    expect(JSON.stringify(deck.audienceDeck(d))).not.toContain('secret-cost');
  });

  it('drops sources, sections and group names but keeps the grouping', () => {
    const d = board([box('a', 0, 0), box('b', 0, 100), box('c', 0, 200, { hidden: true })], {
      section: 'private-section',
      sources: [{ ref: 'private/source.md' }],
      groups: [{ id: 'g', members: ['a', 'b', 'c'], name: 'private-name' }],
    });
    const shown = deck.audienceDeck(d);
    expect(JSON.stringify(shown)).not.toContain('private');
    expect(shown.slides[0]?.groups).toEqual([{ id: 'g', members: ['a', 'b'] }]);
    expect(deck.validateDeck(shown).ok).toBe(true);
  });
});

describe('diffDecks', () => {
  it('reports nothing for equal decks', () => {
    expect(deck.diffDecks(load(), load()).same).toBe(true);
  });

  it('reports added, removed, changed and moved items by id', () => {
    const d = load();
    let next = deck.moveSlide(d, 'plan', 0).deck;
    next = deck.updateObject(next, 'story-body', { fontSize: 22 }).deck;
    next = deck.removeObject(next, 'plan-badge').deck;
    next = deck.addObject(next, 'cover', box('mark', 0, 0)).deck;
    next.meta.title = 'Khác';
    const diff = deck.diffDecks(d, next);
    expect(diff.blocks).toEqual([
      { id: 'plan', type: 'slide', kind: 'moved' },
      { id: 'mark', type: 'shape', kind: 'added' },
      { id: 'story-body', type: 'text', kind: 'changed', fields: ['fontSize'] },
      { id: 'plan-badge', type: 'shape', kind: 'removed' },
    ]);
    expect(diff.document).toEqual(['meta']);
  });

  it('reports one object moved to another slide', () => {
    const d = load();
    const next = deck.moveObject(d, 'plan-badge', { slide: 'cover' }).deck;
    expect(deck.diffDecks(d, next).blocks).toEqual([
      { id: 'plan-badge', type: 'shape', kind: 'moved' },
    ]);
  });
});
