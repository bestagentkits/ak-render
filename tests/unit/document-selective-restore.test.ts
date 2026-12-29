/**
 * Restoring only some blocks: those come back as they were, everything else
 * stays as it is now, and the local rules (stale base, confirm, locks) hold.
 */

import { describe, expect, it } from 'vitest';
import { restoreBlocks, withBlockIds } from '../../src/document/block-access.js';
import { createDocumentService, type DocAnswer } from '../../src/document/document-service.js';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';
import type { JsonValue } from '../../src/json.js';

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const text = (id: string, value: string) => ({ type: 'text', id, text: value });
const section = (id: string, ...blocks: object[]) => ({ type: 'section', id, title: id, blocks });
const page = (...blocks: object[]) => ({ version: 1, meta: { title: 'Page' }, blocks });
const chart = (id: string) => ({
  type: 'chart',
  id,
  kind: 'bar',
  title: id,
  dataRef: 'sales',
  x: { field: 'month' },
  y: { field: 'value' },
});
const withData = (value: number, ...blocks: object[]) => ({
  ...page(...blocks),
  datasets: { sales: [{ month: 'Jan', value }] },
});

const restored = (head: object, target: object, ids: string[]) => {
  const made = restoreBlocks(head as JsonValue, target as JsonValue, ids);
  if (!made.ok) throw new Error(JSON.stringify(made));
  return made as { spec: Reply; keptDatasets: string[] };
};

describe('restoreBlocks', () => {
  it('changes a nested block and nothing else', () => {
    const target = page(section('s', text('a', 'old a'), text('b', 'old b')), text('c', 'old c'));
    const head = page(section('s', text('a', 'new a'), text('b', 'new b')), text('c', 'new c'));
    expect(restored(head, target, ['b']).spec).toEqual(
      page(section('s', text('a', 'new a'), text('b', 'old b')), text('c', 'new c')),
    );
  });

  it('puts a removed block back beside its old neighbours', () => {
    const target = page(
      text('a', 'a'),
      section('s', text('b', 'b'), text('c', 'c')),
      text('d', 'd'),
    );
    const head = page(text('a', 'a'), section('s', text('c', 'c2')), text('e', 'e'));
    expect(restored(head, target, ['b', 'd']).spec).toEqual(
      page(
        text('a', 'a'),
        section('s', text('b', 'b'), text('c', 'c2')),
        text('d', 'd'),
        text('e', 'e'),
      ),
    );
  });

  it('refuses an unknown id and a block that has moved elsewhere', () => {
    const target = page(section('s', text('a', 'a')), section('t'));
    const head = page(section('s'), section('t', text('a', 'a')));
    expect(restoreBlocks(head as never, target as never, ['zzz'])).toEqual({
      ok: false,
      missing: 'zzz',
    });
    expect(restoreBlocks(head as never, target as never, ['s'])).toMatchObject({
      message: expect.stringContaining('has moved since'),
    });
  });

  it('brings a dataset back only when no other block reads it', () => {
    const alone = restored(withData(2, chart('one')), withData(1, chart('one')), ['one']);
    expect(alone.spec.datasets).toEqual({ sales: [{ month: 'Jan', value: 1 }] });
    const shared = restored(
      withData(2, chart('one'), chart('two')),
      withData(1, chart('one'), chart('two')),
      ['one'],
    );
    expect(shared.spec.datasets).toEqual({ sales: [{ month: 'Jan', value: 2 }] });
    expect(shared.keptDatasets).toEqual(['sales']);
  });

  it('follows id-less blocks by their content and writes no ids into them', () => {
    const plain = (...values: string[]) =>
      page(...values.map((value) => ({ type: 'text', text: value })));
    const target = plain('the plan for spring is ready');
    const head = plain('a new opening paragraph', 'the plan for spring is now ready');
    // The id a read of the head answers with, for its second block.
    const [, read] = (withBlockIds(head as never) as Reply).blocks;
    expect(restored(head, target, [read.id]).spec).toEqual(
      plain('a new opening paragraph', 'the plan for spring is ready'),
    );
  });
});

async function ok(answer: Promise<DocAnswer>): Promise<Reply> {
  const value = await answer;
  if (!value.ok) throw new Error(`${value.code}: ${value.message}`);
  return value as Reply;
}

function setup() {
  return createDocumentService({
    store: createMemoryDocumentStore(),
    actor: { kind: 'agent', name: 'mcp' },
  });
}

const set = (id: string, value: string) => ({
  op: 'replace',
  path: `/blocks/@${id}/text`,
  value,
});

describe('restore with blocks, through the service', () => {
  it('appends a revision that changes only those blocks, under the usual rules', async () => {
    const service = setup();
    await ok(service.create({ spec: page(text('a', 'a1'), text('b', 'b1')), documentId: 'doc' }));
    await ok(
      service.patch({ documentId: 'doc', baseRevision: 1, ops: [set('a', 'a2'), set('b', 'b2')] }),
    );
    const call = { documentId: 'doc', revision: 1, blocks: ['b'], baseRevision: 2 };

    expect(await service.restore(call)).toMatchObject({
      code: 'DOC_FORBIDDEN',
      message: expect.stringContaining('restore of b'),
    });
    expect(await service.restore({ ...call, baseRevision: 1, confirm: true })).toMatchObject({
      code: 'DOC_CONFLICT',
    });
    expect(await service.restore({ ...call, blocks: ['nope'], confirm: true })).toMatchObject({
      code: 'DOC_NOT_FOUND',
      message: expect.stringContaining('"nope"'),
    });
    expect(await service.restore({ ...call, blocks: [], confirm: true })).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });
    expect(await service.undo({ ...call, confirm: true })).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });

    const done = await ok(service.restore({ ...call, confirm: true }));
    expect(done.revision).toMatchObject({
      revision: 3,
      changedBlocks: ['b'],
      summary: 'Restore of b from revision 1',
    });
    const read = await ok(service.get({ documentId: 'doc', includeSpec: true }));
    expect(read.spec.blocks).toEqual([text('a', 'a2'), text('b', 'b1')]);
  });

  it('names a deck lock it would override, and only for the blocks asked for', async () => {
    const service = setup();
    const object = (id: string, value: string, locks?: string[]) => ({
      id,
      type: 'text',
      slot: id === 'head' ? 'title' : 'body',
      text: value,
      ...(locks ? { locks } : {}),
    });
    const deck = (title: object, body: object) => ({
      kind: 'deck',
      version: 1,
      meta: { title: 'Talk' },
      slides: [{ id: 'one', layout: 'title-content', objects: [title, body] }],
    });
    await ok(
      service.create({
        spec: deck(object('head', 'Old title'), object('main', 'Old body')),
        documentId: 'talk',
      }),
    );
    await ok(
      service.patch({
        documentId: 'talk',
        baseRevision: 1,
        confirm: true,
        spec: deck(object('head', 'New title', ['content']), object('main', 'New body')),
      }),
    );
    const call = { documentId: 'talk', revision: 1, baseRevision: 2 };

    const locked = (await service.restore({ ...call, blocks: ['head'] })) as Reply;
    expect(locked.overriddenLocks).toEqual([{ object: 'head', locks: ['content'] }]);
    const free = (await service.restore({ ...call, blocks: ['main'] })) as Reply;
    expect(free.overriddenLocks).toBeUndefined();

    await ok(service.restore({ ...call, blocks: ['main'], confirm: true }));
    const read = await ok(service.get({ documentId: 'talk', blocks: ['head', 'main'] }));
    expect(read.blocks.map((b: Reply) => b.text)).toEqual(['New title', 'Old body']);
  });
});
