// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into stored records.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  createDesignSession,
  type DesignDocument,
  discardDesignDraft,
  expandNode,
  listRevisions,
  loadDesign,
  parseDesign,
  recoverDrafts,
  saveDesign,
  saveDraft,
  serializeDesign,
} from '../../src/design/index.js';
import { createMemoryBackend, type LocalBackend } from '../../src/document/local-history.js';
import { card } from './design-fixture.js';

const actor = { kind: 'person' as const };
const at = (n: number) => `2026-01-0${n}T00:00:00.000Z`;
const titled = (doc: DesignDocument, text: string) => {
  const result = applyCommands(doc, [{ type: 'set', id: 'title', props: { text, runs: null } }]);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};
const save = (
  backend: LocalBackend,
  doc: DesignDocument,
  baseRevision: string | null,
  n: number,
  extra: { message?: string; draft?: { session: string; location: string } } = {},
) => saveDesign(backend, doc, { baseRevision, actor, at: at(n), ...extra });
async function committed(backend: LocalBackend, doc: DesignDocument, base: string | null, n = 1) {
  const result = await save(backend, doc, base, n);
  if (!result.ok) throw new Error(result.message);
  return result.revision;
}

const open = (value: unknown): DesignDocument => {
  const parsed = parseDesign(JSON.stringify(value));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return parsed.document;
};
const withOverride = (override: object) => {
  const doc = card() as any;
  doc.nodes.use.overrides = { label: override };
  return open(doc);
};

/** Layers drawn when instances show their definitions, ignoring every override. */
function drawn(doc: DesignDocument, id: string): number {
  const node = doc.nodes[id] as any;
  const holder = node.type === 'instance' ? (doc.nodes[node.component] as any) : node;
  return 1 + (holder.children ?? []).reduce((n: number, c: string) => n + drawn(doc, c), 0);
}
const size = (tree: { children: any[] }): number =>
  1 + tree.children.reduce((n, child) => n + size(child), 0);
const expandedSize = (doc: DesignDocument) =>
  doc.children.reduce((n, id) => {
    const result = expandNode(doc, id);
    if (!result.ok) throw new Error(result.message);
    return n + size(result.root);
  }, 0);
const total = (doc: DesignDocument) => doc.children.reduce((n, id) => n + drawn(doc, id), 0);

const move = { type: 'move', id: 'use', parent: 'panel' } as const;

describe('instance overrides replace only the fields an override may replace', () => {
  it('ignores a child list that would recurse, and still answers commands', () => {
    const doc = withOverride({ children: ['label'] }) as any;
    doc.nodes.use.locks = { style: true, geometry: true };
    const locked = open(doc);
    expect(expandedSize(locked)).toBe(total(locked));
    expect(applyCommands(locked, [move]).ok).toBe(false);
    expect((locked.nodes.use as any).overrides.label.children).toEqual(['label']);
  });

  it('keeps the type, place and size of the definition layer', () => {
    const doc = withOverride({
      type: 'group',
      id: 'other',
      width: 999,
      x: 5,
      component: 'badge',
      children: ['title', 'title'],
    });
    const result = expandNode(doc, 'use');
    expect(result.ok && result.root.children[0]?.node).toEqual(doc.nodes.label);
    expect(expandedSize(doc)).toBe(total(doc));
  });

  it('holds for random unknown keys on any document that opens', () => {
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const keys = [
      'children',
      'type',
      'component',
      'id',
      'width',
      'x',
      '__proto__',
      'overrides',
      'locks',
      'constructor',
      'layout',
      'zz',
    ];
    const values = [
      ['label'],
      ['use'],
      ['badge'],
      ['label', 'label'],
      'instance',
      'badge',
      'label',
      9999,
      null,
      { label: { children: ['label'] } },
      { content: true },
    ];
    let opened = 0;
    for (let round = 0; round < 500; round += 1) {
      const entries = Array.from(
        { length: 1 + next(4) },
        () =>
          `${JSON.stringify(keys[next(keys.length)])}:${JSON.stringify(values[next(values.length)])}`,
      );
      const source = JSON.stringify(card()).replace(
        '"component":"badge"',
        `"component":"badge","overrides":{"label":{${entries.join(',')}}}`,
      );
      const parsed = parseDesign(source);
      if (!parsed.ok) continue;
      opened += 1;
      const doc = parsed.document;
      expect(expandedSize(doc), source).toBe(total(doc));
      expect(() => applyCommands(doc, [move]), source).not.toThrow();
      const locked = structuredClone(doc) as any;
      locked.nodes.board.locks = { content: true, style: true, geometry: true, motion: true };
      expect(() => applyCommands(locked, [move]), source).not.toThrow();
    }
    expect(opened).toBeGreaterThan(200);
  });

  it('stops expanding a document validation never saw', () => {
    const loop = structuredClone(card()) as any;
    loop.nodes.panel.children = ['panel'];
    expect(expandNode(loop, 'panel')).toMatchObject({ ok: false, code: 'DESIGN_BOUNDS' });
    loop.nodes.panel.children = ['panel', 'panel'];
    expect(expandNode(loop, 'panel')).toMatchObject({ ok: false, code: 'DESIGN_BOUNDS' });
    expect(expandNode(card(), 'nothing')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });
});

describe('a lock on looks or content ignores a plain frame around a layer', () => {
  it('lets a layer move between the top level and a plain frame', () => {
    for (const aspect of ['content', 'style', 'motion']) {
      const doc = card() as any;
      doc.nodes.back.locks = { [aspect]: true };
      const into = applyCommands(open(doc), [{ type: 'move', id: 'back', parent: null }]);
      expect(into, aspect).toMatchObject({ ok: true });
      if (!into.ok) continue;
      expect(
        applyCommands(into.document, [{ type: 'move', id: 'back', parent: 'panel' }]),
        aspect,
      ).toMatchObject({ ok: true });
    }
  });
});

const own = { session: 's1', location: '/a' };
const draftsOf = (backend: LocalBackend) => backend.list('drafts', '');
const draft = (backend: LocalBackend, doc: DesignDocument, n: number) =>
  saveDraft(backend, doc, { ...own, base: card(), savedAt: at(n) });

describe('the draft a save removes', () => {
  it('keeps work written between a save and its retry', async () => {
    const backend = createMemoryBackend();
    const one = await committed(backend, card(), null);
    const next = titled(card(), 'saved');
    await committed(backend, next, one.id, 2);
    await draft(backend, titled(card(), 'typed since'), 3);
    expect((await save(backend, next, one.id, 4, { draft: own })).ok).toBe(true);
    expect(await draftsOf(backend)).toHaveLength(1);
  });

  it('keeps different work when there is nothing new to save', async () => {
    const backend = createMemoryBackend();
    const one = await committed(backend, card(), null);
    await draft(backend, titled(card(), 'unsaved'), 2);
    expect(await save(backend, card(), one.id, 3, { draft: own })).toMatchObject({
      unchanged: true,
    });
    expect(await draftsOf(backend)).toHaveLength(1);
    await draft(backend, card(), 8);
    await save(backend, card(), one.id, 3, { draft: own });
    expect(await draftsOf(backend)).toHaveLength(0);
  });
});

describe('discarding a shown draft', () => {
  it('keeps a draft rewritten after it was shown', async () => {
    const backend = createMemoryBackend();
    await draft(backend, titled(card(), 'shown'), 1);
    const here = { location: '/a', session: 's2' };
    const [shown] = (await recoverDrafts(backend, card(), here)).drafts;
    if (!shown) throw new Error('no draft');
    await draft(backend, titled(card(), 'rewritten'), 1);
    expect(await discardDesignDraft(backend, shown.key, shown.hash)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
    expect(await discardDesignDraft(backend, shown.key)).toMatchObject({ ok: false });
    const [now] = (await recoverDrafts(backend, card(), here)).drafts;
    expect(await discardDesignDraft(backend, shown.key, now?.hash)).toEqual({ ok: true });
    expect(await draftsOf(backend)).toHaveLength(0);
  });

  it('removes an unreadable draft without a hash', async () => {
    const backend = createMemoryBackend();
    await backend.put('drafts', 'akdesign:doc-card|/a|s1', { junk: true });
    expect(await discardDesignDraft(backend, 'akdesign:doc-card|/a|s1')).toEqual({ ok: true });
    expect(await draftsOf(backend)).toHaveLength(0);
  });
});

describe('a history with a lost commit record', () => {
  it('is damaged, not shorter, when the head pointer has to be rebuilt', async () => {
    for (const lost of ['first', 'middle'])
      for (const cache of ['damaged', 'deleted']) {
        const backend = createMemoryBackend();
        const one = await committed(backend, card(), null);
        const two = await committed(backend, titled(card(), 'two'), one.id, 2);
        await committed(backend, titled(card(), 'three'), two.id, 3);
        const parent = lost === 'first' ? '~' : one.id;
        await backend.delete('snapshots', `akdesign-next|doc-card|${parent}`);
        const head = 'akdesign-head|doc-card';
        if (cache === 'damaged') await backend.put('snapshots', head, 'junk');
        else await backend.delete('snapshots', head);
        const name = `${lost} ${cache}`;
        expect(await loadDesign(backend, 'doc-card'), name).toMatchObject({ code: 'CORRUPT' });
        const base = lost === 'first' ? null : one.id;
        expect(await save(backend, titled(card(), 'fork'), base, 4), name).toMatchObject({
          code: 'CORRUPT',
        });
      }
  });
});

describe('a save that reports success', () => {
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(4096, 5)]);
  const big = () => {
    const result = applyCommands(card(), [
      {
        type: 'setAsset',
        id: 'big',
        asset: {
          mime: 'image/png',
          sha256: createHash('sha256').update(bytes).digest('hex'),
          size: bytes.length,
          data: bytes.toString('base64'),
        },
      },
    ]);
    if (!result.ok) throw new Error(result.message);
    return result.document;
  };

  it('loads even when stored media were lost or damaged', async () => {
    for (const damage of ['deleted', 'junk']) {
      const backend = createMemoryBackend();
      const one = await committed(backend, big(), null);
      for (const { key } of await backend.list('assets', ''))
        if (damage === 'junk') await backend.put('assets', key, { junk: 1 });
        else await backend.delete('assets', key);
      const two = await committed(backend, titled(big(), 'two'), one.id, 2);
      expect((await loadDesign(backend, 'doc-card', two.id)).ok, damage).toBe(true);
    }
  });

  it('gives writes that differ only in their message their own records', async () => {
    const shared = createMemoryBackend();
    const tab = (): LocalBackend => {
      const { exclusive: _exclusive, ...rest } = shared;
      return { ...rest, sharedLock: false };
    };
    const one = await committed(shared, card(), null);
    const next = titled(card(), 'same');
    const results = await Promise.all(
      ['mine', 'theirs'].map((message) => save(tab(), next, one.id, 2, { message })),
    );
    const winner = results.find((r) => r.ok);
    if (!winner?.ok) throw new Error('nobody won');
    const loaded = await loadDesign(shared, 'doc-card');
    expect(loaded.ok && loaded.revision).toEqual(winner.revision);
  });
});

describe('root fields named like object members', () => {
  it('restores, undoes and redoes them byte for byte', () => {
    const plain = card();
    const named = open({ ...plain, toString: 'newer', valueOf: 1, hasOwnProperty: [] });
    for (const [from, to] of [
      [plain, named],
      [named, plain],
    ] as const) {
      const session = createDesignSession(from);
      expect(session.restore(to)).toMatchObject({ ok: true });
      expect(serializeDesign(session.document)).toBe(serializeDesign(to));
      expect(session.undo()).toMatchObject({ ok: true });
      expect(serializeDesign(session.document)).toBe(serializeDesign(from));
      expect(session.redo()).toMatchObject({ ok: true });
      expect(serializeDesign(session.document)).toBe(serializeDesign(to));
    }
  });
});

describe('listed revisions', () => {
  it('follow the history, not the clock', async () => {
    const backend = createMemoryBackend();
    const saved: string[] = [];
    for (const [index, time] of [5, 5, 5, 2, 2, 1].entries())
      saved.push(
        (await committed(backend, titled(card(), `v${index}`), saved.at(-1) ?? null, time)).id,
      );
    const listed = await listRevisions(backend, 'doc-card');
    expect(listed.revisions.map((r) => r.id)).toEqual(saved);
  });
});

describe('a head cache that looks right and is not', () => {
  it('is rebuilt, and its id is refused as a base', async () => {
    const backend = createMemoryBackend();
    const one = await committed(backend, card(), null);
    const two = await committed(backend, titled(card(), 'two'), one.id, 2);
    const key = 'akdesign-head|doc-card';
    const forged = { ...two, id: 'r-bogus' };
    await backend.put('snapshots', key, forged);
    expect(await save(backend, titled(card(), 'on bogus'), 'r-bogus', 3)).toMatchObject({
      code: 'REVISION_CONFLICT',
      head: two,
    });
    await backend.put('snapshots', key, forged);
    expect(await loadDesign(backend, 'doc-card')).toMatchObject({ ok: true, revision: two });
    await backend.put('snapshots', key, forged);
    expect((await save(backend, titled(card(), 'three'), two.id, 3)).ok).toBe(true);
    expect((await listRevisions(backend, 'doc-card')).revisions).toHaveLength(3);
  });
});

describe('a draft another tab rewrites while it is being discarded', () => {
  it('is kept', async () => {
    const shared = createMemoryBackend();
    const { exclusive: _exclusive, ...unlocked } = shared;
    await draft(shared, titled(card(), 'shown'), 1);
    const here = { location: '/a', session: 's2' };
    const [shown] = (await recoverDrafts(shared, card(), here)).drafts;
    if (!shown) throw new Error('no draft');
    let raced = false;
    const tab: LocalBackend = {
      ...unlocked,
      sharedLock: false,
      get: async (store, key) => {
        const found = await shared.get(store, key);
        if (store === 'drafts' && !raced) {
          raced = true;
          await draft(shared, titled(card(), 'newer'), 2);
        }
        return found;
      },
    };
    expect(await discardDesignDraft(tab, shown.key, shown.hash)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
    });
    expect(await draftsOf(shared)).toHaveLength(1);
  });
});
