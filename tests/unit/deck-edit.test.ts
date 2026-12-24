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
  type Node = import('../../src/deck/schema.js').Schema;

  it('has a visibility for every field of the schema, at any depth', () => {
    const root = deck.DECK_JSON_SCHEMA;
    const slide = root.properties?.slides?.items as Node;
    const textItem = deck.DECK_OBJECT_SCHEMAS.text.properties?.items?.items?.anyOf?.[0] as Node;
    const kinds = new Map<Node, string>(
      Object.entries({
        deck: root,
        meta: root.properties?.meta,
        slide,
        group: deck.DECK_GROUP_SCHEMA,
        ...deck.DECK_OBJECT_SCHEMAS,
        frame: deck.DECK_OBJECT_SCHEMAS.text.properties?.frame,
        listItem: textItem,
        series: deck.DECK_OBJECT_SCHEMAS.chart.properties?.series?.items,
        animation: deck.ANIMATION_SCHEMA,
        keyframe: deck.KEYFRAME_SCHEMA,
        pathPoint: deck.PATH_POINT_SCHEMA,
        controlPoint: deck.CONTROL_POINT_SCHEMA,
        transition: deck.TRANSITION_SCHEMA,
        morphPair: deck.MORPH_PAIR_SCHEMA,
        layout: deck.LAYOUT_SCHEMA,
        slot: deck.SLOT_SCHEMA,
        box: deck.SLOT_BOX_SCHEMA,
        slotTextStyle: deck.SLOT_TEXT_STYLE_SCHEMA,
      }).map(([kind, node]) => [node as Node, kind]),
    );
    const unclassified: string[] = [];
    const walk = (node: Node, path: string): void => {
      // Spans are rendered text, validated as a whole by the inline-text schema.
      if (node.$ref === '#/$defs/inlineSpan') return;
      if (node.$ref !== undefined) {
        walk(root.$defs?.[node.$ref.slice('#/$defs/'.length)] as Node, path);
        return;
      }
      for (const child of [node.items, ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) {
        if (child !== undefined) walk(child, path);
      }
      if (node.properties === undefined) return;
      const kind = kinds.get(node);
      for (const [field, child] of Object.entries(node.properties)) {
        const visibility = deck.DECK_FIELD_VISIBILITY[kind ?? '']?.[field];
        if (visibility === undefined) unclassified.push(`${path}.${field}`);
        // What is dropped needs no rule for its contents.
        if (visibility === 'public') walk(child, `${path}.${field}`);
      }
    };
    walk(root, 'deck');
    expect([...new Set(unclassified)]).toEqual([]);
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

describe('motion, narration and design fields', () => {
  const sound = { type: 'audio/mpeg', data: 'SUQzBAAAAAAAAA==' };
  const palette = Object.fromEntries(deck.COLOR_ROLES.map((role) => [role, '#112233']));
  const track = {
    id: 'in',
    kind: 'entrance' as const,
    trigger: 'click' as const,
    delayMs: 0,
    durationMs: 400,
    easing: 'enter' as const,
  };
  const rich = (): DeckDocument => {
    const source = load();
    return {
      ...source,
      assets: { ...source.assets, voice: sound, music: sound },
      brand: {
        name: 'private-brand',
        palette: { light: palette, dark: palette } as never,
        heading: 'Geist',
        body: 'Geist',
        logos: ['harbour'],
        approved: true,
      },
      layouts: [
        {
          name: 'two-up',
          slots: [
            { name: 'a', box: { x: 0, y: 0, w: 640, h: 720 }, accepts: ['text'], flow: 'row' },
          ],
        },
      ],
      captions: { mode: 'sidecar' },
      audio: { src: 'asset:music' },
      slides: [
        { id: 'one', layout: 'blank', objects: [box('a', 0, 0, { animation: [track] })] },
        {
          id: 'two',
          layout: 'blank',
          objects: [box('b', 0, 0), box('gone', 200, 0, { hidden: true })],
          transition: {
            kind: 'morph',
            durationMs: 300,
            easing: 'standard',
            map: [{ from: 'a', to: ['b', 'gone'] }],
          },
          narration: {
            audio: 'asset:voice',
            captions: [{ startMs: 0, endMs: 900, text: 'private-script' }],
          },
        },
      ],
    };
  };

  it('validates them', () => {
    expect(deck.validateDeck(rich()).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  // Deliberately invalid edits of a valid deck.
  // biome-ignore lint/suspicious/noExplicitAny: each case writes what the types forbid.
  type Broken = any;

  it.each([
    ['deck/unknown-field', (d: Broken) => (d.slides[0].objects[0].animation[0].css = 'x')],
    ['deck/enum', (d: Broken) => (d.slides[0].objects[0].animation[0].easing = 'linear')],
    ['deck/duplicate-id', (d: Broken) => d.slides[0].objects[0].animation.push({ ...track })],
    [
      'deck/keyframe-order',
      (d: Broken) =>
        (d.slides[0].objects[0].animation[0].keyframes = [{ offset: 1 }, { offset: 0 }]),
    ],
    ['deck/dangling-reference', (d: Broken) => (d.slides[1].narration.audio = 'asset:harbour')],
    ['deck/remote-media', (d: Broken) => (d.audio.src = 'https://example.com/a.mp3')],
    ['deck/time-order', (d: Broken) => (d.slides[1].narration.trimEndMs = 0)],
    ['deck/dangling-reference', (d: Broken) => (d.brand.logos = ['nope'])],
    ['deck/const', (d: Broken) => (d.brand.approved = false)],
    ['deck/duplicate-id', (d: Broken) => (d.layouts[0].name = 'cover')],
    ['deck/bounds', (d: Broken) => (d.layouts[0].slots[0].box.x = 1000)],
  ])('refuses %s', (rule, break_) => {
    const d = structuredClone(rich());
    break_(d);
    const result = deck.validateDeck(d);
    expect(result.ok).toBe(false);
    expect(rulesOf(result)).toContain(rule);
  });

  it('only warns about a morph pair that no longer matches', () => {
    const result = deck.validateDeck(deck.removeObject(rich(), 'a').deck);
    expect(result.ok).toBe(true);
    expect(rulesOf(result)).toContain('deck/unmatched-morph');
  });

  it('keeps brand, narration and soundtrack out of the audience copy', () => {
    const shown = deck.audienceDeck(rich());
    const text = JSON.stringify(shown);
    expect(text).not.toMatch(/private-|voice|music|captions|narration|brand/u);
    expect(shown.slides[1]?.transition?.map).toEqual([{ from: 'a', to: ['b'] }]);
    expect(shown.slides[0]?.objects?.[0]?.animation).toEqual([track]);
    expect(deck.validateDeck(shown).ok).toBe(true);
  });

  it('keeps narration and soundtrack only when asked', () => {
    const shown = deck.audienceDeck(rich(), { narration: true });
    expect(shown.slides[1]?.narration?.audio).toBe('asset:voice');
    expect(Object.keys(shown.assets ?? {}).sort()).toEqual(
      ['harbour', 'music', 'voice'].filter(
        (id) => id !== 'harbour' || shown.assets?.harbour !== undefined,
      ),
    );
    expect(shown.brand).toBeUndefined();
    expect(deck.validateDeck(shown).ok).toBe(true);
  });

  it('applies the motion lock to tracks and transitions', () => {
    const d = board([box('a', 0, 0, { locks: ['motion'] })]);
    const transition = { kind: 'fade', durationMs: 1, easing: 'exit' };
    expect(rulesOf(deck.updateSlide(d, 's', { transition }))).toContain('deck/locked');
    expect(rulesOf(deck.updateObject(d, 'a', { animation: [track] }))).toContain('deck/locked');
    expect(deck.updateSlide(d, 's', { notes: 'ok' }).ok).toBe(true);
  });

  it('gives copied tracks new ids and drops the copied morph pairs', () => {
    const object = deck.duplicateObject(rich(), 'a');
    expect(object.deck.slides[0]?.objects?.[1]?.animation?.[0]?.id).toBe('in-copy');
    expect(deck.validateDeck(object.deck).ok).toBe(true);
    expect(deck.duplicateSlide(rich(), 'two').deck.slides[2]?.transition?.map).toBeUndefined();
  });
});
