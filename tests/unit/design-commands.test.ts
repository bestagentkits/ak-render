// biome-ignore-all lint/suspicious/noExplicitAny: these tests reach into nodes and build invalid documents.
import { describe, expect, it } from 'vitest';
import {
  applyCommands,
  type Command,
  createDesignSession,
  type DesignDocument,
  effectiveLocks,
  listRevisions,
  loadDesign,
  recoverDrafts,
  saveDesign,
  saveDraft,
  serializeDesign,
} from '../../src/design/index.js';
import { createMemoryBackend } from '../../src/document/local-history.js';
import { card } from './design-fixture.js';

const set = (id: string, props: Record<string, unknown>): Command => ({ type: 'set', id, props });
const lock = (id: string, ...aspects: string[]): Command => ({
  type: 'setLocks',
  id,
  locks: Object.fromEntries(aspects.map((a) => [a, true])),
});
function edited(doc: DesignDocument, ...commands: Command[]): DesignDocument {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
}
const refusal = (doc: DesignDocument, ...commands: Command[]) => {
  const result = applyCommands(doc, commands);
  return result.ok ? 'applied' : result.code;
};
const actor = { kind: 'person' as const };

describe('atomic commands', () => {
  it('rejects an invalid batch without touching the document', () => {
    const doc = card();
    const bytes = serializeDesign(doc);
    expect(refusal(doc, set('title', { x: 5 }), { type: 'delete', id: 'ghost' })).toBe(
      'INVALID_COMMAND',
    );
    expect(refusal(doc, set('title', { x: 5 }), set('photo', { asset: 'ghost' }))).toBe(
      'INVALID_DOCUMENT',
    );
    expect(refusal(doc, { type: 'delete', id: 'badge' })).toBe('INVALID_DOCUMENT');
    expect(refusal(doc, { type: 'move', id: 'board', parent: 'panel' })).toBe('INVALID_COMMAND');
    expect(refusal(doc, set('title', { id: 'other' }))).toBe('INVALID_COMMAND');
    expect(refusal(doc, set('title', { x: Number.NaN }))).toBe('INVALID_COMMAND');
    expect(refusal(doc, set('title', JSON.parse('{"__proto__": {"a": 1}}')))).not.toBe('applied');
    expect(serializeDesign(doc)).toBe(bytes);
  });

  it('inserts, duplicates, reorders and deletes', () => {
    const doc = card();
    const next = edited(
      doc,
      {
        type: 'insert',
        parent: 'board2',
        index: 0,
        nodes: [{ id: 'n1', type: 'shape', shape: 'ellipse', x: 0, y: 0, width: 5, height: 5 }],
      },
      { type: 'duplicate', id: 'panel' },
      { type: 'move', id: 'chart', parent: 'board', index: 0 },
    );
    expect((next.nodes.board2 as any).children).toEqual(['n1', 'back']);
    expect((next.nodes.board as any).children).toEqual(['chart', 'panel', 'panel-c1', 'use']);
    const gone = edited(next, { type: 'delete', id: 'panel-c1' });
    expect(Object.keys(gone.nodes).filter((id) => id.endsWith('-c1'))).toEqual([]);
  });

  it('refuses a stale write', () => {
    const session = createDesignSession(card());
    const read = session.hash;
    expect(session.apply([set('title', { x: 1 })], { baseHash: read }).ok).toBe(true);
    const stale = session.apply([set('title', { x: 2 })], { baseHash: read });
    expect(!stale.ok && [stale.code, stale.head]).toEqual(['REVISION_CONFLICT', session.hash]);
    expect((session.document.nodes.title as any).x).toBe(1);
  });
});

describe('locks', () => {
  it('splits content, style, geometry and motion', () => {
    const edits: Record<string, Command> = {
      content: set('title', { text: 'khác' }),
      style: set('title', { textStyle: { fontSize: 30 } }),
      geometry: set('title', { x: 9 }),
      motion: set('title', { motion: { recipe: 'fade' } }),
    };
    for (const aspect of Object.keys(edits)) {
      const doc = edited(card(), lock('title', aspect));
      for (const [other, edit] of Object.entries(edits))
        expect(refusal(doc, edit), `${aspect} lock, ${other} edit`).toBe(
          other === aspect ? 'LOCKED' : 'applied',
        );
    }
  });

  it('refuses indirect edits to a locked descendant', () => {
    const geometry = edited(card(), lock('title', 'geometry'));
    expect(refusal(geometry, set('panel', { x: 40 }))).toBe('LOCKED');
    expect(refusal(geometry, set('panel', { rotation: 5 }))).toBe('LOCKED');
    expect(refusal(geometry, set('panel', { layout: { mode: 'row' } }))).toBe('LOCKED');
    expect(refusal(geometry, { type: 'move', id: 'panel', parent: 'board2' })).toBe('LOCKED');
    expect(refusal(geometry, { type: 'delete', id: 'board' }, set('back', { links: [] }))).toBe(
      'LOCKED',
    );
    // Moving the whole artboard on the canvas changes nothing inside it.
    expect(refusal(geometry, set('board', { x: 900 }))).toBe('applied');

    const style = edited(card(), lock('mark', 'style'), lock('title', 'style'));
    expect(refusal(style, set('panel', { opacity: 0.5 }))).toBe('LOCKED');
    expect(
      refusal(style, { type: 'setToken', name: 'brand', token: { type: 'color', value: '#fff' } }),
    ).toBe('LOCKED');
    expect(
      refusal(style, { type: 'setToken', name: 'spare', token: { type: 'color', value: '#fff' } }),
    ).toBe('applied');

    // A lock on a container covers what is in it, including adding layers.
    const content = edited(card(), lock('panel', 'content'), lock('use', 'content'));
    expect(effectiveLocks(content, 'title')).toEqual(['content']);
    expect(refusal(content, set('title', { text: 'khác' }))).toBe('LOCKED');
    expect(refusal(content, { type: 'move', id: 'use', parent: 'panel' })).toBe('LOCKED');
    // A definition edit that changes a locked instance.
    expect(refusal(content, set('label', { text: 'Khác' }))).toBe('LOCKED');
  });

  it('cannot be bypassed by unlocking in the same batch, or by a caller without that right', () => {
    const doc = edited(card(), lock('title', 'content'));
    expect(refusal(doc, lock('title'), set('title', { text: 'khác' }))).toBe('LOCKED');
    const session = createDesignSession(doc);
    const result = session.apply([lock('title')], { allowLockChanges: false });
    expect(!result.ok && result.code).toBe('LOCKED');
    expect(session.apply([lock('title')]).ok).toBe(true);
    expect(session.apply([set('title', { text: 'khác' })]).ok).toBe(true);
  });

  it('locks unknown nodes in every aspect but lets their artboard move', () => {
    const doc = structuredClone(card()) as any;
    doc.nodes.back.type = 'sticker';
    expect(refusal(doc, set('back', { x: 1 }))).toBe('INVALID_COMMAND');
    expect(refusal(doc, { type: 'delete', id: 'back' }, set('title', { links: [] }))).toBe(
      'LOCKED',
    );
    expect(refusal(doc, { type: 'delete', id: 'board2' }, set('title', { links: [] }))).toBe(
      'LOCKED',
    );
    expect(refusal(doc, set('board2', { x: 0 }))).toBe('applied');
  });
});

describe('history', () => {
  it('makes one drag one undo step, then redoes it', () => {
    const session = createDesignSession(card());
    const start = serializeDesign(session.document);
    for (let x = 1; x <= 25; x += 1) session.apply([set('mark', { x })], { gesture: 'drag-1' });
    session.endGesture();
    session.apply([set('mark', { x: 90 })], { gesture: 'drag-1' });
    expect(session.undoStack).toHaveLength(2);
    session.undo();
    expect((session.document.nodes.mark as any).x).toBe(25);
    session.undo();
    expect(serializeDesign(session.document)).toBe(start);
    session.redo();
    expect((session.document.nodes.mark as any).x).toBe(25);
    expect(session.undo()?.ok).toBe(true);
    expect(session.undo()).toBeUndefined();
  });

  it('undoes structural, token and asset edits exactly', () => {
    const session = createDesignSession(card());
    const start = serializeDesign(session.document);
    const result = session.apply([
      { type: 'delete', id: 'panel' },
      { type: 'duplicate', id: 'board2' },
      { type: 'setToken', name: 'body', token: null },
      { type: 'setAsset', id: 'img', asset: null },
      { type: 'setName', name: 'Bản mới' },
    ]);
    expect(result.ok).toBe(true);
    session.undo();
    expect(serializeDesign(session.document)).toBe(start);
  });

  it('restores an earlier version as a new edit and respects locks', () => {
    const version = card();
    const session = createDesignSession(version);
    session.apply([set('title', { text: 'bản hai' }), lock('title', 'content')]);
    const refused = session.restore(version);
    expect(!refused.ok && refused.code).toBe('LOCKED');
    expect(session.restore(version, { overrideLocks: true }).ok).toBe(true);
    expect(serializeDesign(session.document)).toBe(serializeDesign(version));
    session.undo();
    expect((session.document.nodes.title as any).text).toBe('bản hai');
  });

  it('refuses to restore something that is not a valid version of this design', () => {
    const session = createDesignSession(card());
    const other = session.restore({ ...card(), id: 'another' });
    expect(!other.ok && other.code).toBe('INVALID_DOCUMENT');
    const broken = session.restore({ ...card(), children: ['ghost'] });
    expect(!broken.ok && broken.code).toBe('INVALID_DOCUMENT');
  });

  it('resets one aspect of a subtree and leaves the rest', () => {
    const base = card();
    const session = createDesignSession(base);
    session.apply([set('title', { x: 50, text: 'mới' }), set('mark', { y: 0, opacity: 0.2 })]);
    session.reset('panel', 'geometry', base);
    const { title, mark } = session.document.nodes as any;
    expect([title.x, title.text, mark.y, mark.opacity]).toEqual([0, 'mới', 60, 0.2]);
  });
});

describe('persistence', () => {
  const at = (n: number) => `2026-01-0${n}T00:00:00.000Z`;

  it('saves, reopens equal and refuses the second of two writers', async () => {
    const backend = createMemoryBackend();
    const doc = card();
    const first = await saveDesign(backend, doc, { baseRevision: null, actor, at: at(1) });
    if (!first.ok) throw new Error(first.message);
    const loaded = await loadDesign(backend, doc.id);
    expect(loaded.ok && serializeDesign(loaded.document)).toBe(serializeDesign(doc));

    const mine = edited(doc, set('title', { x: 1 }));
    const theirs = edited(doc, set('title', { x: 2 }));
    const base = { baseRevision: first.revision.id, actor };
    const [a, b] = await Promise.all([
      saveDesign(backend, mine, { ...base, at: at(2) }),
      saveDesign(backend, theirs, { ...base, at: at(3) }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, false]);
    expect(!b.ok && b.code).toBe('REVISION_CONFLICT');

    // Restore as a new revision: the old content, on top of the current head.
    const old = await loadDesign(backend, doc.id, first.revision.id);
    if (!old.ok || !a.ok) throw new Error('load failed');
    const restored = await saveDesign(backend, old.document, {
      baseRevision: a.revision.id,
      actor,
      at: at(4),
      message: 'restore',
    });
    expect(restored.ok && restored.revision.parent).toBe(a.revision.id);
    expect(await listRevisions(backend, doc.id)).toHaveLength(3);
  });

  it('keeps the previous head when a save is interrupted, and recovers the draft', async () => {
    const backend = createMemoryBackend();
    const doc = card();
    const first = await saveDesign(backend, doc, { baseRevision: null, actor, at: at(1) });
    if (!first.ok) throw new Error(first.message);
    const next = edited(doc, set('title', { text: 'chưa lưu' }));
    await saveDraft(backend, next, {
      session: 'tab-1',
      location: '/a',
      base: doc,
      savedAt: at(2),
    });

    const failing = {
      ...backend,
      put: async (store: Parameters<typeof backend.put>[0], key: string, value: unknown) => {
        if (key.startsWith('akdesign-head'))
          throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
        await backend.put(store, key, value);
      },
    };
    const failed = await saveDesign(failing, next, {
      baseRevision: first.revision.id,
      actor,
      at: at(3),
    });
    expect(!failed.ok && [failed.code, failed.reason]).toEqual(['STORAGE', 'quota']);
    const head = await loadDesign(backend, doc.id);
    expect(head.ok && head.revision.id).toBe(first.revision.id);

    const { drafts, unreadable } = await recoverDrafts(backend, doc, {
      location: '/a',
      session: 'tab-2',
    });
    expect(unreadable).toEqual([]);
    expect(drafts[0]?.current).toBe(true);
    expect(drafts.map((d) => serializeDesign(d.document))).toEqual([serializeDesign(next)]);
  });
});
