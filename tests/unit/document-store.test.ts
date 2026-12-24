import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  compile,
  createFileDocumentStore,
  createMemoryDocumentStore,
  DEFAULT_MIGRATION_HOOK,
  type DocumentStore,
  documentIdFrom,
  isDocumentId,
  type JsonValue,
  migrateDocumentSpec,
  prepareDocumentSpec,
  revisionIdOf,
  specHash,
  validate,
  viewStateOf,
} from '../../src/index.js';
import { reportSpec } from './document-fixtures.js';

const person = { kind: 'person', name: 'Lan' } as const;
const agent = { kind: 'agent', name: 'report-bot' } as const;

function clock(): () => string {
  let tick = 0;
  return () => `2026-12-20T10:00:${String(tick++).padStart(2, '0')}Z`;
}

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** Every adapter passes the same contract. */
const ADAPTERS: [string, () => DocumentStore][] = [
  ['memory', () => createMemoryDocumentStore({ clock: clock() })],
  [
    'file',
    () => {
      const root = mkdtempSync(join(tmpdir(), 'ak-docs-contract-'));
      folders.push(root);
      return createFileDocumentStore({ root, clock: clock() });
    },
  ],
];

describe('document identity', () => {
  it('derives the same document id from the same seed', () => {
    const id = documentIdFrom('reports/q3.yaml');
    expect(id).toBe(documentIdFrom('reports/q3.yaml'));
    expect(id).not.toBe(documentIdFrom('reports/q4.yaml'));
    expect(isDocumentId(id)).toBe(true);
    expect(isDocumentId('Bad Id')).toBe(false);
  });

  it('derives a revision id from everything the revision records', () => {
    const fields = { documentId: 'doc', parent: null, hash: 's-1', actor: person, at: 'now' };
    expect(revisionIdOf(fields)).toBe(revisionIdOf({ ...fields }));
    expect(revisionIdOf(fields)).not.toBe(revisionIdOf({ ...fields, actor: agent }));
    expect(revisionIdOf(fields)).not.toBe(revisionIdOf({ ...fields, parent: 'r-x' }));
  });

  it('keeps view state apart from authored state and cleans it', () => {
    expect(
      viewStateOf({
        mode: 'edit',
        focus: 'snippet',
        collapsed: ['a', 7, 'B!'],
        scroll: 12.6,
        x: 1,
      }),
    ).toEqual({ mode: 'edit', focus: 'snippet', collapsed: ['a'], scroll: 13 });
    expect(viewStateOf({ mode: '<script>' })).toEqual({ mode: 'read' });
    expect(viewStateOf(null)).toEqual({ mode: 'read' });
  });
});

describe.each(ADAPTERS)('%s document store', (_name, store) => {
  it('creates a document and loads it back with its revision metadata', async () => {
    const documents = store();
    const saved = await documents.save({
      id: 'q3',
      spec: reportSpec(),
      baseRevision: null,
      actor: agent,
      message: 'first draft',
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.unchanged).toBe(false);
    expect(saved.document.revision).toMatchObject({
      documentId: 'q3',
      parent: null,
      hash: specHash(reportSpec()),
      specVersion: 1,
      actor: agent,
      at: '2026-12-20T10:00:00Z',
      message: 'first draft',
    });
    const loaded = await documents.load('q3');
    expect(loaded.ok && loaded.document.spec).toEqual(reportSpec());
    expect(loaded.ok && loaded.document.revision).toEqual(saved.document.revision);
  });

  it('round-trips spans, nested lists, code, Unicode, datasets and widget references', async () => {
    const documents = store();
    await documents.save({ id: 'q3', spec: reportSpec(), baseRevision: null, actor: agent });
    const loaded = await documents.load('q3');
    if (!loaded.ok) throw new Error(loaded.message);
    // Deep-equal, not flattened: spans stay spans, nested blocks stay nested.
    expect(loaded.document.spec).toEqual(reportSpec());
    const blocks = (loaded.document.spec as { blocks: JsonValue[] }).blocks;
    expect((blocks[1] as { blocks: { text: JsonValue }[] }).blocks[0]?.text).toEqual(
      (reportSpec() as { blocks: { blocks: { text: JsonValue }[] }[] }).blocks[1]?.blocks[0]?.text,
    );
    // Deterministic compilation: identical bytes before and after storage.
    expect(compile(loaded.document.spec).html).toBe(compile(reportSpec()).html);
    expect(compile(loaded.document.spec).html).toBe(compile(loaded.document.spec).html);
  });

  it('accepts YAML text and stores the parsed spec', async () => {
    const documents = store();
    const yaml =
      'version: 1\nmeta: { title: "Ghi chú" }\nblocks:\n  - type: text\n    text: Xin chào\n';
    const saved = await documents.save({
      id: 'note',
      spec: yaml,
      baseRevision: null,
      actor: person,
    });
    expect(saved.ok && saved.document.spec).toEqual({
      version: 1,
      meta: { title: 'Ghi chú' },
      blocks: [{ type: 'text', text: 'Xin chào' }],
    });
  });

  it('chains revisions and lists them newest first, with paging', async () => {
    const documents = store();
    const first = await documents.save({
      id: 'q3',
      spec: reportSpec(),
      baseRevision: null,
      actor: agent,
    });
    if (!first.ok) throw new Error(first.message);
    const edited = reportSpec() as { meta: { title: string } };
    edited.meta.title = 'Báo cáo quý 3 (đã sửa)';
    const second = await documents.save({
      id: 'q3',
      spec: edited,
      baseRevision: first.document.revision.id,
      actor: person,
    });
    if (!second.ok) throw new Error(second.message);
    expect(second.document.revision.parent).toBe(first.document.revision.id);

    const listed = await documents.revisions('q3');
    expect(listed.ok && listed.revisions.map((revision) => revision.id)).toEqual([
      second.document.revision.id,
      first.document.revision.id,
    ]);
    const page = await documents.revisions('q3', { limit: 1, before: second.document.revision.id });
    expect(page.ok && page.revisions.map((revision) => revision.id)).toEqual([
      first.document.revision.id,
    ]);
    const old = await documents.load('q3', { revision: first.document.revision.id });
    expect(old.ok && old.document.spec).toEqual(reportSpec());
  });

  it('refuses a save on a stale base revision with a typed conflict', async () => {
    const documents = store();
    const first = await documents.save({
      id: 'q3',
      spec: reportSpec(),
      baseRevision: null,
      actor: agent,
    });
    if (!first.ok) throw new Error(first.message);
    const humanEdit = reportSpec() as { meta: { title: string } };
    humanEdit.meta.title = 'Bản của người';
    const human = await documents.save({
      id: 'q3',
      spec: humanEdit,
      baseRevision: first.document.revision.id,
      actor: person,
    });
    if (!human.ok) throw new Error(human.message);
    const agentEdit = reportSpec() as { meta: { title: string } };
    agentEdit.meta.title = 'Bản của agent';
    const stale = await documents.save({
      id: 'q3',
      spec: agentEdit,
      baseRevision: first.document.revision.id,
      actor: agent,
    });
    expect(stale).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    expect(!stale.ok && stale.head?.id).toBe(human.document.revision.id);
    const head = await documents.load('q3');
    expect(head.ok && (head.document.spec as { meta: { title: string } }).meta.title).toBe(
      'Bản của người',
    );
    const again = await documents.save({
      id: 'q3',
      spec: reportSpec(),
      baseRevision: null,
      actor: agent,
    });
    expect(again).toMatchObject({ ok: false, code: 'REVISION_CONFLICT' });
    const missing = await documents.save({
      id: 'nope',
      spec: reportSpec(),
      baseRevision: 'r-x',
      actor: agent,
    });
    expect(missing).toMatchObject({ ok: false, code: 'DOCUMENT_NOT_FOUND' });
  });

  it('writes no revision when the content equals the head, whatever the key order', async () => {
    const documents = store();
    const first = await documents.save({
      id: 'q3',
      spec: reportSpec(),
      baseRevision: null,
      actor: agent,
    });
    if (!first.ok) throw new Error(first.message);
    const reordered = Object.fromEntries(Object.entries(reportSpec() as object).reverse());
    const same = await documents.save({
      id: 'q3',
      spec: reordered,
      baseRevision: first.document.revision.id,
      actor: person,
    });
    expect(same.ok && same.unchanged).toBe(true);
    const listed = await documents.revisions('q3');
    expect(listed.ok && listed.revisions).toHaveLength(1);
  });

  it('rejects invalid input with actionable paths and stores nothing', async () => {
    const documents = store();
    const bad = reportSpec() as { blocks: Record<string, JsonValue>[] };
    bad.blocks.push({ type: 'heading', level: 9, text: 'Quá sâu' });
    bad.blocks.push({ type: 'text', text: [{ text: 'x', marks: ['blink'] }] });
    bad.blocks.push({
      type: 'button',
      label: 'Mở',
      on: { click: [{ action: 'copy', target: 'gone' }] },
    });
    const saved = await documents.save({ id: 'q3', spec: bad, baseRevision: null, actor: agent });
    expect(saved).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' });
    const paths = saved.ok
      ? []
      : saved.diagnostics.filter((d) => d.severity === 'error').map((d) => d.path);
    expect(paths).toContain('$.blocks[10].level');
    expect(paths.some((path) => path.startsWith('$.blocks[11].text[0].marks'))).toBe(true);
    expect(paths).toContain('$.blocks[12].on.click[0].target');
    expect((await documents.load('q3')).ok).toBe(false);

    const html = await documents.save({
      id: 'q3',
      spec: {
        version: 1,
        meta: { title: 'x' },
        blocks: [{ type: 'text', text: 'a', html: '<b>' }],
      },
      baseRevision: null,
      actor: agent,
    });
    expect(html.ok).toBe(false);
    const id = await documents.save({
      id: 'Bad Id',
      spec: reportSpec(),
      baseRevision: null,
      actor: agent,
    });
    expect(id).toMatchObject({ ok: false, code: 'INVALID_DOCUMENT' });
  });

  it('keeps stored history immune to later mutation of inputs and results', async () => {
    const documents = store();
    const spec = reportSpec() as { meta: { title: string } };
    const saved = await documents.save({ id: 'q3', spec, baseRevision: null, actor: agent });
    spec.meta.title = 'mutated';
    if (saved.ok) (saved.document.spec as { meta: { title: string } }).meta.title = 'mutated too';
    const loaded = await documents.load('q3');
    expect(loaded.ok && loaded.document.spec).toEqual(reportSpec());
  });
});

describe.each(ADAPTERS)('%s schema migration hook', (_name, store) => {
  it('migrates a version 0 block array on save and records where it came from', async () => {
    const documents = store();
    const saved = await documents.save({
      id: 'legacy',
      spec: [{ type: 'text', text: 'Cũ' }],
      baseRevision: null,
      actor: agent,
    });
    expect(saved.ok && saved.document.revision.specVersion).toBe(1);
    expect(saved.ok && saved.document.revision.migratedFrom).toBe(0);
    expect(saved.ok && validate(saved.document.spec).ok).toBe(true);
  });

  it('runs a custom hook and refuses versions it cannot reach', () => {
    const hook = {
      currentVersion: 2,
      migrations: [
        {
          from: 1,
          to: 2,
          description: 'rename meta.title to meta.headline',
          apply: (document: Record<string, unknown>) => ({ ...document, version: 2 }),
        },
      ],
      validate: () => [],
    };
    const migrated = migrateDocumentSpec({ version: 1, blocks: [] }, hook);
    expect(migrated).toMatchObject({ from: 1, to: 2, applied: ['v1->v2'] });
    const missing = migrateDocumentSpec({ version: 0, blocks: [] }, hook);
    expect(missing).toMatchObject({ diagnostics: [{ path: '$.version' }] });
    const newer = migrateDocumentSpec({ version: 3, blocks: [] }, hook);
    expect('diagnostics' in newer).toBe(true);
    expect(prepareDocumentSpec({ version: 1, blocks: [] }, hook)).toMatchObject({
      ok: true,
      to: 2,
      applied: ['v1->v2'],
    });
  });

  it('upgrades a revision written under an older schema when it loads', async () => {
    const hook = { ...DEFAULT_MIGRATION_HOOK, migrations: [...DEFAULT_MIGRATION_HOOK.migrations] };
    const documents = createMemoryDocumentStore({ clock: clock(), migration: hook });
    await documents.save({ id: 'doc', spec: reportSpec(), baseRevision: null, actor: agent });
    // The same history, read after the schema moved on to version 2.
    hook.currentVersion = 2;
    hook.migrations.push({
      from: 1,
      to: 2,
      description: 'test-only version 2',
      apply: (document) => ({ ...document, version: 2 }),
    });
    const loaded = await documents.load('doc');
    expect(loaded.ok && loaded.migrated).toEqual(['v1->v2']);
    expect(loaded.ok && (loaded.document.spec as { version: number }).version).toBe(2);
    // History itself is not rewritten.
    expect(loaded.ok && loaded.document.revision.specVersion).toBe(1);
    // `hash` describes the spec as returned; `revision.hash` the spec as stored.
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.hash).toBe(specHash(loaded.document.spec));
    expect(loaded.hash).not.toBe(loaded.document.revision.hash);
  });

  it('returns the stored hash when nothing migrated on load', async () => {
    const documents = store();
    await documents.save({ id: 'doc', spec: reportSpec(), baseRevision: null, actor: agent });
    const loaded = await documents.load('doc');
    if (!loaded.ok) throw new Error(loaded.message);
    expect(loaded.migrated).toEqual([]);
    expect(loaded.hash).toBe(loaded.document.revision.hash);
  });

  it.each([
    [{}, '$.version'],
    [{ title: 'no version, no blocks' }, '$.version'],
    [{ version: '1', blocks: [] }, '$.version'],
    [{ version: 1.5, blocks: [] }, '$.version'],
    [{ version: 99, blocks: [] }, '$.version'],
    [42, '$'],
  ])('refuses %j with the same diagnostics as validate', (input, path) => {
    const migrated = migrateDocumentSpec(input);
    if (!('diagnostics' in migrated)) throw new Error('expected a refusal');
    const compiler = validate(input).diagnostics.filter((d) => d.severity === 'error');
    expect(migrated.diagnostics[0]?.path).toBe(path);
    expect(migrated.diagnostics).toEqual(compiler);
  });
});

describe.each(ADAPTERS)('%s revisions limit', (_name, store) => {
  it.each([
    [Number.NaN, 3],
    [Number.POSITIVE_INFINITY, 3],
    [0, 1],
    [-4, 1],
    [1.9, 1],
    [10000, 3],
  ])('limit %s lists %i of 3 revisions', async (limit, count) => {
    const documents = store();
    let base: string | null = null;
    for (const title of ['A', 'B', 'C']) {
      const saved = await documents.save({
        id: 'doc',
        spec: { ...(reportSpec() as Record<string, JsonValue>), meta: { title } },
        baseRevision: base,
        actor: agent,
      });
      if (!saved.ok) throw new Error(saved.message);
      base = saved.document.revision.id;
    }
    const listed = await documents.revisions('doc', { limit });
    expect(listed.ok && listed.revisions).toHaveLength(count);
  });
});
