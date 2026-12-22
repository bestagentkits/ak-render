/**
 * Revision-safe edits: a stale write never lands, a conflict names what moved
 * and the next call, and only what the author approved replaces anything.
 */

import { describe, expect, it } from 'vitest';
import {
  createDocumentService,
  type DocAnswer,
  type DocumentService,
} from '../../src/document/document-service.js';
import type { DocumentStore } from '../../src/document/document-types.js';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';

const SPEC = `version: 1
meta:
  title: Quarterly report
datasets:
  revenue:
    - { month: Jan, value: 10 }
    - { month: Feb, value: 12 }
blocks:
  - type: hero
    id: intro
    title: Quarterly report
  - type: chart
    id: revenue-chart
    kind: bar
    title: Revenue
    dataRef: revenue
    x: { field: month }
    y: { field: value }
  - type: text
    id: conclusion
    text: Draft conclusion.
`;

function setup(store: DocumentStore = createMemoryDocumentStore()) {
  const agent = createDocumentService({ store, actor: { kind: 'agent', name: 'mcp' } });
  const person = createDocumentService({ store, actor: { kind: 'person', name: 'studio' } });
  return { store, agent, person };
}

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

async function ok(answer: Promise<DocAnswer>): Promise<Reply> {
  const value = await answer;
  if (!value.ok) throw new Error(`${value.code}: ${value.message}`);
  return value as Reply;
}

async function created(service: DocumentService): Promise<string> {
  const reply = await ok(service.create({ spec: SPEC, documentId: 'report' }));
  return reply.document.documentId;
}

const setTitle = (key: string, value: string) => ({
  op: 'replace',
  path: `/blocks/@${key}/title`,
  value,
});
const conclude = { op: 'replace', path: '/blocks/@conclusion/text', value: 'Approved by Lan.' };

describe('a person edits while an agent holds an older revision', () => {
  it('rejects the stale chart update, then applies only the chart change', async () => {
    const { agent, person } = setup();
    const id = await created(agent);
    const read = await ok(agent.get({ documentId: id }));
    expect(read.outline.map((b: Reply) => [b.key, b.type])).toEqual([
      ['intro', 'hero'],
      ['revenue-chart', 'chart'],
      ['conclusion', 'text'],
    ]);

    await ok(person.patch({ documentId: id, baseRevision: 1, ops: [conclude] }));

    const chart = [setTitle('revenue-chart', 'Revenue, FY26')];
    const stale = await agent.patch({ documentId: id, baseRevision: 1, ops: chart });
    expect(stale).toMatchObject({
      ok: false,
      code: 'DOC_CONFLICT',
      currentRevision: 2,
      changedBlocks: ['conclusion'],
      next: { action: 'get', documentId: id, blocks: ['revenue-chart', 'conclusion'] },
    });
    expect(stale).not.toHaveProperty('overlap');
    expect((await ok(agent.history({ documentId: id }))).headRevision).toBe(2);

    const reread = await ok(agent.get((stale as Reply).next));
    expect(reread.blocks.map((b: Reply) => b.id)).toEqual(['revenue-chart', 'conclusion']);
    expect(reread.datasets.revenue).toHaveLength(2);

    const applied = await ok(
      agent.patch({ documentId: id, baseRevision: 2, ops: chart, summary: 'chart title' }),
    );
    expect(applied.revision).toMatchObject({ revision: 3, changedBlocks: ['revenue-chart'] });

    const diff = await ok(agent.diff({ documentId: id, from: 2, to: 3 }));
    expect(diff.blocks).toEqual([
      { id: 'revenue-chart', type: 'chart', kind: 'changed', fields: ['title'] },
    ]);
    const head = await ok(agent.get({ documentId: id, blocks: ['conclusion'] }));
    expect(head.blocks[0].text).toBe('Approved by Lan.');
    const history = await ok(agent.history({ documentId: id }));
    expect(history.revisions.map((r: Reply) => [r.revision, r.actor.kind])).toEqual([
      [3, 'agent'],
      [2, 'person'],
      [1, 'agent'],
    ]);
  });

  it('flags the overlap when both edited the same block', async () => {
    const { agent, person } = setup();
    const id = await created(agent);
    await ok(person.patch({ documentId: id, baseRevision: 1, ops: [conclude] }));
    const stale = await agent.patch({
      documentId: id,
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@conclusion/text', value: 'Agent wording.' }],
    });
    expect(stale).toMatchObject({ code: 'DOC_CONFLICT', overlap: ['conclusion'] });
    const head = await ok(person.get({ documentId: id, blocks: ['conclusion'] }));
    expect(head.blocks[0].text).toBe('Approved by Lan.');
  });

  it('answers a conflict when another writer lands between read and save', async () => {
    const inner = createMemoryDocumentStore();
    let race: (() => Promise<unknown>) | undefined;
    const { agent, person } = setup({
      ...inner,
      save: async (request) => {
        const first = race;
        race = undefined;
        await first?.();
        return inner.save(request);
      },
    });
    const id = await created(agent);
    race = () => ok(person.patch({ documentId: id, baseRevision: 1, ops: [conclude] }));
    const lost = await agent.patch({
      documentId: id,
      baseRevision: 1,
      ops: [setTitle('intro', 'Raced')],
    });
    expect(lost).toMatchObject({ code: 'DOC_CONFLICT', currentRevision: 2 });
  });
});

describe('rollback', () => {
  it.each([
    ['a missing target', [setTitle('revenue-chart', 'New'), setTitle('nope', 'x')]],
    [
      'a spec that no longer validates',
      [
        setTitle('revenue-chart', 'New'),
        { op: 'replace', path: '/blocks/@revenue-chart/kind', value: 'nope' },
      ],
    ],
  ])('writes nothing for %s', async (_, ops) => {
    const { agent } = setup();
    const id = await created(agent);
    const before = await ok(agent.get({ documentId: id, includeSpec: true }));
    const reply = await agent.patch({ documentId: id, baseRevision: 1, ops });
    expect(reply).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
    expect((reply as Reply).diagnostics.length).toBeGreaterThan(0);
    expect(await ok(agent.get({ documentId: id, includeSpec: true }))).toEqual(before);
  });
});

describe('idempotency', () => {
  it('replays a retried write and refuses a reused key', async () => {
    const { agent } = setup();
    const id = await created(agent);
    const call = {
      documentId: id,
      baseRevision: 1,
      ops: [setTitle('intro', 'Once')],
      idempotencyKey: 'k1',
    };
    const first = await agent.patch(call);
    expect(await agent.patch(call)).toEqual(first);
    expect((await ok(agent.history({ documentId: id }))).headRevision).toBe(2);
    expect(await agent.patch({ ...call, ops: [setTitle('intro', 'Other')] })).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });
  });
});

describe('restore and undo', () => {
  it('need confirm, append a revision and keep history', async () => {
    const { agent } = setup();
    const id = await created(agent);
    await ok(agent.patch({ documentId: id, baseRevision: 1, ops: [conclude] }));
    const refused = await agent.restore({ documentId: id, baseRevision: 2, revision: 1 });
    expect(refused).toMatchObject({ code: 'DOC_FORBIDDEN', next: { action: 'history' } });
    expect(await agent.undo({ documentId: id, baseRevision: 2 })).toMatchObject({
      code: 'DOC_FORBIDDEN',
    });
    expect((await ok(agent.history({ documentId: id }))).headRevision).toBe(2);

    const undone = await ok(agent.undo({ documentId: id, baseRevision: 2, confirm: true }));
    expect(undone.revision).toMatchObject({ revision: 3, changedBlocks: ['conclusion'] });
    const restored = await ok(
      agent.restore({ documentId: id, baseRevision: 3, revision: 2, confirm: true }),
    );
    expect(restored.revision.summary).toBe('Restore revision 2');
    expect(
      await agent.restore({ documentId: id, baseRevision: 2, revision: 1, confirm: true }),
    ).toMatchObject({ code: 'DOC_CONFLICT' });
  });
});

describe('compact answers', () => {
  it('gives every block an id and never returns HTML', async () => {
    const { agent } = setup();
    const reply = await ok(
      agent.create({
        spec: {
          version: 1,
          meta: { title: 'No ids' },
          blocks: [{ type: 'section', title: 'S', blocks: [{ type: 'text', text: 'Nested' }] }],
        },
      }),
    );
    expect(reply.outline).toHaveLength(2);
    expect(reply.outline[1]).toMatchObject({ type: 'text', in: reply.outline[0].key });
    expect(JSON.stringify(reply)).not.toContain('<');
  });

  it('refuses an unknown block, id or revision', async () => {
    const { agent } = setup();
    const id = await created(agent);
    expect(await agent.get({ documentId: id, blocks: ['zzz'] })).toMatchObject({
      code: 'DOC_NOT_FOUND',
    });
    expect(await agent.get({ documentId: 'missing' })).toMatchObject({ code: 'DOC_NOT_FOUND' });
    expect(await agent.get({ documentId: '' })).toMatchObject({ code: 'DOC_BAD_REQUEST' });
    expect(await agent.patch({ documentId: id, baseRevision: 9, ops: [] })).toMatchObject({
      code: 'DOC_BAD_REQUEST',
    });
  });
});
