/** What ids and locks promise across patch, replacement, copy, restore and reorder. */
import { describe, expect, it } from 'vitest';
import { reorderObject } from '../../src/deck/operations.js';
import type { DeckDocument } from '../../src/deck/types.js';
import { nameDocumentIds } from '../../src/document/document-kind.js';
import { createDocumentService } from '../../src/document/document-service.js';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';
import { patch } from '../../src/spec/patch.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const OTHER_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmjHgAAAABJRU5ErkJggg==';

const deckOf = (...slides: object[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides,
});
const results = (body: string) => ({
  layout: 'title-content',
  objects: [
    { type: 'text', slot: 'title', text: 'Results' },
    { type: 'text', slot: 'body', text: body },
  ],
});
const same = () => ({
  layout: 'title-content',
  objects: [{ type: 'text', slot: 'title', text: 'Q' }],
});
const box = (id: string, x: number, extra: object = {}) => ({
  id,
  type: 'text',
  text: id,
  frame: { x, y: 0, w: 300, h: 100 },
  ...extra,
});
const blank = (...objects: object[]) => deckOf({ layout: 'blank', objects });
const LOCKED = ['content', 'geometry', 'motion'];

async function service(spec: unknown, store = createMemoryDocumentStore()) {
  const documents = createDocumentService({ store, actor: { kind: 'agent' } });
  const run = (action: 'create' | 'get' | 'patch' | 'restore' | 'undo', args: object) =>
    documents[action]({ documentId: 'talk', ...args } as never) as Promise<Any>;
  expect(await run('create', { spec })).toMatchObject({ ok: true });
  const current = async () => (await run('get', { includeSpec: true })).spec;
  const ops = (baseRevision: number, list: object[]) => run('patch', { baseRevision, ops: list });
  return { run, current, ops };
}

const bodyOf = (slide: Any) => slide.objects[1]?.text;

import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';

describe('slides that share a title', () => {
  const before = deckOf(results('North revenue rose 12 percent'), results('South churn doubled'));
  const named = nameDocumentIds(before as Any) as Any;
  const [north, south] = named.slides.map((slide: Any) => slide.id);

  it('never swaps ids when they are reordered and edited', () => {
    const after = nameDocumentIds(
      deckOf(
        results('South churn doubled in May'),
        results('North revenue rose 13 percent'),
      ) as Any,
      named,
    ) as Any;
    expect(after.slides[0].id).toBe(south);
    expect(after.slides[1].id).not.toBe(south);
    expect(after.slides[1].id).not.toBe(undefined);
  });

  it('does not hand a deleted slide\u2019s neighbour the wrong id', () => {
    const after = nameDocumentIds(
      deckOf(results('South churn doubled in May'), results('West opened two offices')) as Any,
      named,
    ) as Any;
    expect(after.slides.map((slide: Any) => slide.id)).toEqual([south, expect.any(String)]);
    expect([north, south]).not.toContain(after.slides[1].id);
    expect(bodyOf(after.slides[1])).toBe('West opened two offices');
  });

  it('lists the slide whose id could not be kept as removed', async () => {
    const { run } = await service(before);
    const reply = await run('patch', {
      baseRevision: 1,
      confirm: true,
      spec: deckOf(results('South churn doubled in May'), results('North revenue rose 13 percent')),
    });
    expect(reply.revision.removedBlocks).toContain(north);
  });
});

describe('identical slides', () => {
  it('keep their relative order when a slide is inserted above them', () => {
    const named = nameDocumentIds(deckOf(same(), same()) as Any) as Any;
    const after = nameDocumentIds(deckOf(results('New'), same(), same()) as Any, named) as Any;
    expect(after.slides.slice(1).map((slide: Any) => slide.id)).toEqual(
      named.slides.map((slide: Any) => slide.id),
    );
  });
});

describe('a patch copy', () => {
  it('never takes an id an earlier revision used', async () => {
    const { ops, current } = await service(blank(box('a', 0), box('z', 400)));
    const copy = { op: 'copy', from: '/slides/0/objects/0', path: '/slides/0/objects/-' };
    expect(await ops(1, [copy])).toMatchObject({ ok: true });
    const first = (await current()).slides[0].objects[2].id;
    await ops(2, [{ op: 'remove', path: `/slides/0/objects/2` }]);
    expect(await ops(3, [copy])).toMatchObject({ ok: true });
    expect((await current()).slides[0].objects[2].id).not.toBe(first);
  });

  it('does the same for a block of a page', async () => {
    const page = {
      version: 1,
      meta: { title: 't' },
      blocks: [{ type: 'heading', id: 'h', text: 'a' }],
    };
    const { ops, current } = await service(page);
    const copy = { op: 'copy', from: '/blocks/0', path: '/blocks/-' };
    await ops(1, [copy]);
    const first = (await current()).blocks[1].id;
    await ops(2, [{ op: 'remove', path: '/blocks/1' }]);
    await ops(3, [copy]);
    expect((await current()).blocks[1].id).not.toBe(first);
  });

  it('gives a copied slide, and everything in it, fresh ids', () => {
    const spec = deckOf({
      id: 's',
      layout: 'blank',
      objects: [
        box('a', 0),
        box('b', 400),
        {
          id: 'w',
          type: 'block',
          frame: { x: 0, y: 200, w: 300, h: 100 },
          block: { type: 'heading', id: 'h', text: 'x' },
        },
      ],
      groups: [{ id: 'g', members: ['a', 'b'] }],
      readingOrder: ['b', 'a', 'w'],
    });
    const result = patch(spec, [{ op: 'copy', from: '/slides/0', path: '/slides/-' }], {
      stableIds: true,
    });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const copy = (result.spec as Any).slides[1];
    const ids = [
      copy.id,
      ...copy.objects.map((o: Any) => o.id),
      copy.groups[0].id,
      copy.objects[2].block.id,
    ];
    for (const id of ['s', 'a', 'b', 'w', 'g', 'h']) expect(ids).not.toContain(id);
    expect(copy.groups[0].members).toEqual([copy.objects[0].id, copy.objects[1].id]);
    expect(copy.readingOrder).toEqual([copy.objects[1].id, copy.objects[0].id, copy.objects[2].id]);
  });

  it('gives a copied shape a fresh id', () => {
    const shape = { id: 'r', type: 'shape', shape: 'rect', frame: { x: 0, y: 0, w: 10, h: 10 } };
    const result = patch(
      blank(shape),
      [{ op: 'copy', from: '/slides/0/objects/0', path: '/slides/0/objects/-' }],
      { stableIds: true },
    );
    expect(result.ok).toBe(true);
    expect((result.spec as Any).slides[0].objects[1].id).not.toBe('r');
  });
});

describe('a replacement that drops a lock', () => {
  const locked = blank(box('a', 0, { locks: LOCKED }));
  const bare = blank(box('a', 0));

  it('is refused as a whole replacement', async () => {
    const { run, current } = await service(locked);
    const reply = await run('patch', { baseRevision: 1, confirm: true, spec: bare });
    expect(reply).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect((await current()).slides[0].objects[0].locks).toEqual(LOCKED);
  });

  it.each([
    ['/slides/0/objects/0', box('a', 0)],
    ['/slides/0/objects', [box('a', 0)]],
    ['/slides/0', { layout: 'blank', objects: [box('a', 0)] }],
    ['/slides', [{ layout: 'blank', objects: [box('a', 0)] }]],
  ])('is refused as a replace of %s', (path, value) => {
    const result = patch(locked, [{ op: 'replace', path, value }], { stableIds: true });
    expect(result.ok).toBe(false);
  });

  it.each([
    [{ op: 'remove', path: '/slides/0/objects/0/locks' }],
    [{ op: 'replace', path: '/slides/0/objects/0/locks', value: ['content'] }],
    [{ op: 'remove', path: '/slides/0/objects/@a/locks/0' }],
  ])('still unlocks through an operation on locks: %j', (op) => {
    expect(patch(locked, [op], { stableIds: true }).ok).toBe(true);
    expect(patch(locked, [op]).ok).toBe(true);
  });
});

describe('restore and undo over a lock', () => {
  async function locked() {
    const run = await service(blank(box('a', 0, { text: 'draft' })));
    await run.ops(1, [{ op: 'replace', path: '/slides/0/objects/0/text', value: 'approved' }]);
    await run.ops(2, [{ op: 'add', path: '/slides/0/objects/0/locks', value: ['content'] }]);
    return run;
  }

  it.each([
    ['undo', { baseRevision: 3 }],
    ['restore', { baseRevision: 3, revision: 1 }],
  ] as const)('%s names the lock when asking and when done', async (action, args) => {
    const { run } = await locked();
    const asked = await run(action, args);
    expect(asked).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(asked.error ?? asked.message).toMatch(/content lock.*"a"|"a".*content/);
    const done = await run(action, { ...args, confirm: true });
    expect(done).toMatchObject({
      ok: true,
      overriddenLocks: [{ object: 'a', locks: ['content'] }],
    });
  });
});

describe('a content lock', () => {
  const image = {
    id: 'i',
    type: 'image',
    src: 'asset:p',
    alt: 'x',
    locks: ['content'],
    frame: { x: 0, y: 0, w: 10, h: 10 },
  };
  const widget = {
    id: 'w',
    type: 'block',
    locks: ['content'],
    frame: { x: 0, y: 0, w: 300, h: 200 },
    block: { type: 'image', id: 'h', src: 'asset:p', alt: 'x' },
  };

  it.each([image, widget])('covers the bytes of the pictures $type uses', (object) => {
    const spec = { ...blank(object), assets: { p: { type: 'image/png', data: PNG } } };
    const result = patch(spec, [{ op: 'replace', path: '/assets/p/data', value: OTHER_PNG }]);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]).toMatchObject({
      nodeId: object.id,
      details: { rule: 'deck/locked' },
    });
  });
});

describe('paint order and a geometry lock', () => {
  const a = box('a', 0, { locks: ['geometry'] });
  const apart = () => blank(a, box('b', 400), box('c', 800));
  const over = () => blank(a, box('b', 100), box('c', 800));
  const under = { op: 'move', from: '/slides/0/objects/1', path: '/slides/0/objects/0' };
  const readd = [
    { op: 'remove', path: '/slides/0/objects/1' },
    { op: 'add', path: '/slides/0/objects/0', value: box('b2', 100, { text: 'b' }) },
  ];

  it('lets an object that does not overlap move past it, however it is done', () => {
    expect(patch(apart(), [under]).ok).toBe(true);
    expect(reorderObject(apart() as unknown as DeckDocument, 'b', 0).ok).toBe(true);
    expect(reorderObject(apart() as unknown as DeckDocument, 'a', 2).ok).toBe(true);
  });

  it.each([
    ['a move', [under]],
    ['a remove and add', readd],
  ])('refuses %s that changes what overlaps it, naming the moved object', (_, ops) => {
    const result = patch(over(), ops);
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.message).toMatch(/"b2?".*paints over or under "a"/);
    expect(result.diagnostics[0]?.message).not.toContain('remove it from locks');
  });

  it('refuses the same through reorderObject, for either object', () => {
    for (const [id, to] of [
      ['b', 0],
      ['a', 2],
    ] as const) {
      const result = reorderObject(over() as unknown as DeckDocument, id, to);
      expect(result.ok).toBe(false);
      expect(result.diagnostics[0]?.message).toContain('paints over or under "a"');
    }
  });
});

describe('the ids reserved for a write', () => {
  it('are asked for by the document id, not by the reference used to find it', async () => {
    const memory = createMemoryDocumentStore();
    const asked: string[] = [];
    const id = (given: string) => (given === 'files/talk.yaml' ? 'talk' : given);
    const store: typeof memory = {
      ...memory,
      load: (given, options) => memory.load(id(given), options),
      revisions: (given, options) => memory.revisions(id(given), options),
      save: (input) => memory.save({ ...input, id: id(input.id) }),
      usedIds: async (given) => {
        asked.push(given);
        return new Set<string>();
      },
    };
    const { run } = await service(blank(box('a', 0)), store);
    const ops = [{ op: 'replace', path: '/slides/0/objects/0/text', value: 'n' }];
    await run('patch', { documentId: 'files/talk.yaml', baseRevision: 1, ops, dryRun: true });
    const written = await run('patch', { documentId: 'files/talk.yaml', baseRevision: 1, ops });
    expect(written).toMatchObject({ ok: true });
    expect(asked).toEqual(['talk', 'talk']);
  });
});

describe('a locked object on a slide that took another\u2019s place', () => {
  const footer = () => ({
    type: 'text',
    frame: { x: 0, y: 600, w: 300, h: 60 },
    text: 'ACME confidential',
    locks: ['content', 'geometry'],
  });
  const page = (...bodies: string[]) =>
    deckOf(
      ...bodies.map((body) => ({
        ...results(body),
        objects: [...results(body).objects, footer()],
      })),
    );

  it('stays itself when a number on a slide with a shared title changes', async () => {
    const { run, current } = await service(page('North rose 12 percent', 'South fell'));
    const kept = (await current()).slides[0].objects[2].id;
    const reply = await run('patch', {
      baseRevision: 1,
      confirm: true,
      spec: page('North rose 13 percent', 'South fell'),
    });
    expect(reply).toMatchObject({ ok: true });
    expect((await current()).slides[0].objects[2].id).toBe(kept);
  });

  it('stays itself when the only slide is rewritten', async () => {
    const logo = (title: string, body: string) =>
      deckOf({
        layout: 'title-content',
        objects: [
          { type: 'text', slot: 'title', text: title },
          { type: 'text', slot: 'body', text: body },
          footer(),
        ],
      });
    const { run } = await service(logo('Before', 'one two three'));
    const reply = await run('patch', {
      baseRevision: 1,
      confirm: true,
      spec: logo('After', 'four five six'),
    });
    expect(reply).toMatchObject({ ok: true });
  });

  it('asks for the ids, not an unlock, when it cannot tell which slide is which', async () => {
    const { run } = await service(page('North rose 12 percent', 'South fell 3 percent'));
    const reply = await run('patch', {
      baseRevision: 1,
      confirm: true,
      spec: page('North rose 13 percent', 'South fell 4 percent'),
    });
    expect(reply).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    const [first] = reply.diagnostics;
    expect(first.message).toContain('send the slide and object ids');
    expect(first.message).toContain("removing the lock is the user's choice");
    expect(first.message).not.toContain('remove it from locks');
  });
});

describe('ids inside a copy', () => {
  const at = { x: 0, y: 0, w: 300, h: 200 };

  it('gives animations ids free on the slide the copy goes to', () => {
    const track = {
      id: 'fade',
      kind: 'entrance',
      trigger: 'click',
      delayMs: 0,
      durationMs: 400,
      easing: 'enter',
    };
    const moving = box('x', 0, { animation: [track] });
    const spec = deckOf({ layout: 'blank', objects: [moving] }, { layout: 'blank', objects: [] });
    const copy = { op: 'copy', from: '/slides/0/objects/0', path: '/slides/1/objects/-' };
    const result = patch(spec, [copy, copy], { stableIds: true });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('never hands a removed widget block id to another copy', async () => {
    const widget = {
      id: 'w',
      type: 'block',
      frame: at,
      block: { type: 'heading', id: 'inner', text: 'a' },
    };
    const { ops, current } = await service(blank(widget));
    const copy = { op: 'copy', from: '/slides/0/objects/0', path: '/slides/0/objects/-' };
    expect(await ops(1, [copy])).toMatchObject({ ok: true });
    const first = (await current()).slides[0].objects[1].block.id;
    await ops(2, [{ op: 'remove', path: '/slides/0/objects/1' }]);
    expect(await ops(3, [copy])).toMatchObject({ ok: true });
    expect((await current()).slides[0].objects[1].block.id).not.toBe(first);
  });

  it('copies a block nested in a widget twice', () => {
    const card = {
      id: 'w',
      type: 'block',
      frame: at,
      block: {
        type: 'card',
        id: 'c',
        title: 't',
        blocks: [{ type: 'callout', id: 'inner', title: 't', text: 'a' }],
      },
    };
    const copy = {
      op: 'copy',
      from: '/slides/0/objects/0/block/blocks/0',
      path: '/slides/0/objects/0/block/blocks/-',
    };
    const result = patch(blank(card), [copy, copy], { stableIds: true });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});

describe('a restore answered again from the revisions', () => {
  it('still names the locks it overrode', async () => {
    const memory = createMemoryDocumentStore();
    const keys = new Map<string, Any>();
    const documents = () =>
      createDocumentService({
        store: {
          ...memory,
          save: async (input: Any) => {
            const saved = await memory.save(input);
            if (saved.ok && input.idempotency !== undefined) {
              keys.set(input.idempotency.key, {
                fingerprint: input.idempotency.fingerprint,
                revision: saved.document.revision,
                sequence: keys.size + 4,
              });
            }
            return saved;
          },
        },
        actor: { kind: 'agent' },
        findKey: async (_: string, key: string) => keys.get(key),
      });
    const first = documents();
    const run = (service: Any, action: string, args: object) =>
      service[action]({ documentId: 'talk', ...args }) as Promise<Any>;
    await run(first, 'create', { spec: blank(box('a', 0, { text: 'draft' })) });
    await run(first, 'patch', {
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/slides/0/objects/0/text', value: 'approved' }],
    });
    await run(first, 'patch', {
      baseRevision: 2,
      ops: [{ op: 'add', path: '/slides/0/objects/0/locks', value: ['content'] }],
    });
    const call = { baseRevision: 3, revision: 1, confirm: true, idempotencyKey: 'r1' };
    const done = await run(first, 'restore', call);
    expect(done.overriddenLocks).toEqual([{ object: 'a', locks: ['content'] }]);
    const again = await run(documents(), 'restore', call);
    expect(again).toMatchObject({ ok: true, replay: true, overriddenLocks: done.overriddenLocks });
  });
});

describe('a whole replacement that only changes notes', () => {
  const report = ['Where we are', 'What broke', 'Plan']
    .map((title) => `## ${title}\n\nThe ${title} story is long enough to tell.`)
    .join('\n\n');
  const composed = () => (composeDeckOutline({ report }) as Any).spec;
  const bare = (spec: Any, note: (slide: Any, i: number) => unknown) => ({
    ...spec,
    slides: spec.slides.map(({ id: _, objects, ...slide }: Any, i: number) => ({
      ...slide,
      notes: note(slide, i),
      objects: objects.map(({ id: __, ...object }: Any) => ({
        ...object,
        locks: ['content'],
      })),
    })),
  });
  const ids = (spec: Any) =>
    spec.slides.map((s: Any) => [s.id, ...s.objects.map((o: Any) => o.id)]);
  const locked = () => {
    const spec = composed();
    for (const slide of spec.slides) for (const o of slide.objects) o.locks = ['content'];
    return spec;
  };

  it.each([
    ['one', [0]],
    ['two adjacent', [2, 3]],
    ['every', [0, 1, 2, 3, 4, 5]],
  ])('keeps every id when %s slide gets a new note', async (_, changed) => {
    const { run, current } = await service(locked());
    const then = ids(await current());
    const next = bare(composed(), (slide, i) => (changed.includes(i) ? 'Say this.' : slide.notes));
    for (const slide of next.slides) if (slide.notes === undefined) delete slide.notes;
    const reply = await run('patch', { baseRevision: 1, confirm: true, spec: next });
    expect(reply).toMatchObject({ ok: true });
    expect(ids(await current())).toEqual(then);
  });
});

describe('identical slides, one of them edited without ids', () => {
  const slide = (body: string) => ({
    layout: 'title-content',
    objects: [
      { type: 'text', slot: 'title', text: 'Results', locks: ['content'] },
      { type: 'text', slot: 'body', text: body },
    ],
  });

  it.each([0, 1])('keeps the ids of the one not edited (%i edited)', async (edited) => {
    const { run, current } = await service(deckOf(slide('same'), slide('same')));
    const kept = (await current()).slides[1 - edited];
    const slides = [slide('same'), slide('same')];
    slides[edited] = slide('edited');
    const reply = await run('patch', { baseRevision: 1, confirm: true, spec: deckOf(...slides) });
    expect(reply).toMatchObject({ ok: true });
    expect((await current()).slides[1 - edited]).toEqual(kept);
  });
});
