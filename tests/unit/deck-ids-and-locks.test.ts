import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { documentIdsOf, nameDocumentIds } from '../../src/document/document-kind.js';
import { createDocumentService } from '../../src/document/document-service.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';
import { patch } from '../../src/spec/patch.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const rooms: string[] = [];
afterEach(() => {
  for (const dir of rooms.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const body = (text: string, extra: object = {}) => ({
  layout: 'title-content',
  ...extra,
  objects: [{ type: 'text', slot: 'body', text }],
});
const titled = (title: string) => ({
  layout: 'title-content',
  objects: [{ type: 'text', slot: 'title', text: title }],
});
const deckOf = (...slides: object[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides,
});

async function workspace(spec: unknown) {
  const root = mkdtempSync(join(tmpdir(), 'deck-ids-'));
  rooms.push(root);
  const space = createDocumentWorkspace({ root, actor: { kind: 'agent' } });
  const call = (args: Record<string, unknown>) =>
    space.run({ documentId: 'talk', ...args }) as Promise<Any>;
  expect(await call({ action: 'create', spec })).toMatchObject({ ok: true });
  const current = async () => (await call({ action: 'get', includeSpec: true })).spec;
  return { call, current };
}

/** The in-memory service, whose store tracks every id it has held. */
async function service(spec: unknown) {
  const documents = createDocumentService({
    store: createMemoryDocumentStore(),
    actor: { kind: 'agent' },
  });
  const run = (action: 'create' | 'get' | 'patch', args: object) =>
    documents[action]({ documentId: 'talk', ...args } as never) as Promise<Any>;
  expect(await run('create', { spec })).toMatchObject({ ok: true });
  const current = async () => (await run('get', { includeSpec: true })).spec;
  return { run, current };
}

const ids = (spec: Any) =>
  spec.slides.flatMap((s: Any) => [s.id, ...s.objects.map((o: Any) => o.id)]);

describe('naming a document from its previous revision', () => {
  it('keeps deck ids when a slide is inserted outside the tool', () => {
    const before = nameDocumentIds(deckOf(titled('Ship in May'), titled('Churn')) as Any) as Any;
    const after = nameDocumentIds(
      deckOf(titled('Do not touch'), titled('Ship in May'), titled('Churn')) as Any,
      before,
    ) as Any;
    expect(ids(after).slice(2)).toEqual(ids(before));
    expect(ids(before)).not.toContain(after.slides[0].id);
  });

  it('keeps block ids of a page the same way', () => {
    const page = (...texts: string[]) => ({
      version: 1,
      meta: { title: 't' },
      blocks: texts.map((text) => ({ type: 'heading', text: text })),
    });
    const before = nameDocumentIds(page('Ship in May', 'Churn')) as Any;
    const after = nameDocumentIds(page('Do not touch', 'Ship in May', 'Churn'), before) as Any;
    expect(after.blocks.slice(1).map((b: Any) => b.id)).toEqual(
      before.blocks.map((b: Any) => b.id),
    );
  });

  it('lists the ids of both kinds', () => {
    const deck = nameDocumentIds(deckOf(titled('A')) as Any) as Any;
    expect(documentIdsOf(deck)).toEqual(ids(deck));
    const page = nameDocumentIds({
      version: 1,
      meta: { title: 't' },
      blocks: [{ type: 'heading', text: 'x' }],
    }) as Any;
    expect(documentIdsOf(page)).toEqual([page.blocks[0].id]);
  });
});

describe('which slide a replacement keeps', () => {
  it.each([{ section: 'Results' }, { sources: [{ ref: 'report.md#results' }] }])(
    'does not treat %j alone as evidence',
    async (label) => {
      const deck = await workspace(
        deckOf(titled('Intro'), body('Revenue rose 12 percent in March', label)),
      );
      const before = (await deck.current()).slides[1].id;
      const done = await deck.call({
        action: 'patch',
        baseRevision: 1,
        confirm: true,
        spec: deckOf(titled('Intro'), body('Customer complaints doubled after the outage', label)),
      });
      expect((await deck.current()).slides[1].id).not.toBe(before);
      expect(done.revision.removedBlocks).toContain(before);
    },
  );

  it('gives a slide added by an operation a fresh id', async () => {
    const deck = await workspace(deckOf(titled('A'), body('Revenue rose', { section: 'R' })));
    const before = (await deck.current()).slides[1];
    const done = await deck.call({
      action: 'patch',
      baseRevision: 1,
      ops: [
        { op: 'remove', path: '/slides/1' },
        { op: 'add', path: '/slides/0', value: body('Revenue rose', { section: 'R' }) },
      ],
    });
    const added = (await deck.current()).slides[0];
    expect(added.id).not.toBe(before.id);
    expect(added.objects[0].id).not.toBe(before.objects[0].id);
    expect(done.revision.removedBlocks).toEqual(
      expect.arrayContaining([before.id, before.objects[0].id]),
    );
  });

  it('keeps the ids of the slide that was duplicated, locks and all', async () => {
    const locked = () => ({
      layout: 'title-content',
      objects: [{ type: 'text', slot: 'body', text: 'Locked claim', locks: ['content'] }],
    });
    const deck = await workspace(deckOf(locked(), titled('B')));
    const before = ids(await deck.current());
    const done = await deck.call({
      action: 'patch',
      baseRevision: 1,
      confirm: true,
      spec: deckOf(locked(), locked(), titled('B')),
    });
    expect(done).toMatchObject({ ok: true });
    const after = ids(await deck.current());
    expect([...after.slice(0, 2), ...after.slice(4)]).toEqual(before);
    expect(new Set(after).size).toBe(6);
  });
});

describe('ids an earlier revision used', () => {
  it('are never given to a new slide', async () => {
    const deck = await service(deckOf(titled('A'), titled('Secret')));
    const gone = ids(await deck.current()).slice(2);
    await deck.run('patch', { baseRevision: 1, ops: [{ op: 'remove', path: '/slides/1' }] });
    await deck.run('patch', {
      baseRevision: 2,
      ops: [{ op: 'add', path: '/slides/-', value: titled('Unrelated') }],
    });
    const added = ids(await deck.current()).slice(2);
    expect(added).toHaveLength(2);
    for (const id of added) expect(gone).not.toContain(id);
  });

  it('are never given to a new block', async () => {
    const page = {
      version: 1,
      meta: { title: 't' },
      blocks: [
        { type: 'heading', text: 'A' },
        { type: 'heading', text: 'Secret' },
      ],
    };
    const doc = await service(page);
    const gone = (await doc.current()).blocks[1].id;
    await doc.run('patch', { baseRevision: 1, ops: [{ op: 'remove', path: '/blocks/1' }] });
    await doc.run('patch', {
      baseRevision: 2,
      ops: [{ op: 'add', path: '/blocks/-', value: { type: 'heading', text: 'Unrelated' } }],
    });
    expect((await doc.current()).blocks[1].id).not.toBe(gone);
  });
});

describe('a geometry lock and paint order', () => {
  const box = (id: string, extra: object = {}) => ({
    id,
    type: 'text',
    text: id,
    frame: { x: 100, y: 100, w: 400, h: 200 },
    ...extra,
  });
  const stack = {
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    slides: [
      {
        id: 's',
        layout: 'blank',
        objects: [box('a', { locks: ['geometry'] }), box('b'), box('c')],
      },
    ],
  };

  it('refuses moving the locked object', () => {
    const result = patch(
      stack,
      [{ op: 'move', from: '/slides/0/objects/0', path: '/slides/0/objects/1' }],
      { stableIds: true },
    );
    expect(result).toMatchObject({ ok: false, applied: false });
    expect(result.diagnostics[0]?.message).toContain('geometry lock');
  });

  it('allows reordering the others among themselves, and removing one', () => {
    const swap = [{ op: 'move', from: '/slides/0/objects/1', path: '/slides/0/objects/2' }];
    expect(patch(stack, swap, { stableIds: true })).toMatchObject({ ok: true, applied: true });
    const drop = [{ op: 'remove', path: '/slides/0/objects/1' }];
    expect(patch(stack, drop, { stableIds: true })).toMatchObject({ ok: true, applied: true });
  });
});
