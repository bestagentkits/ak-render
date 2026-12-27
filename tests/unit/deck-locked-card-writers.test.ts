/** A geometry lock is kept when slide, slot and drawn box are equal, on every surface. */

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { lockOverrides, lockViolations } from '../../src/deck/agent/scoped-edit.js';
import * as deck from '../../src/deck/index.js';
import type { DeckDocument, DeckObject } from '../../src/deck/types.js';
import { createDocumentService } from '../../src/document/document-service.js';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';
import { patch } from '../../src/spec/patch.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const ROWS = {
  comparison: ['left', 'right'],
  process: ['steps', 'steps'],
  roadmap: ['phases', 'phases'],
} as const;
type Arranged = keyof typeof ROWS;
const ARRANGED = Object.keys(ROWS) as Arranged[];

const words = (n: number) => Array.from({ length: n }, (_, i) => `Another line number ${i}`);

/** `held` is geometry-locked and `other` shares its row. */
function rowDeck(layout: Arranged): DeckDocument {
  const [a, b] = ROWS[layout];
  const objects = [
    { id: 'held', type: 'text', slot: a, items: ['Plan', 'One short line'], locks: ['geometry'] },
    { id: 'other', type: 'text', slot: b, items: ['Build', 'A line'] },
    ...(a === b ? [{ id: 'third', type: 'text', slot: a, items: ['Ship'] }] : []),
  ] as unknown as DeckObject[];
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Cards' },
    slides: [{ id: 's', layout, objects }],
  };
}

const object = (d: Any, id: string) => d.slides[0].objects.find((o: Any) => o.id === id);
const box = (d: unknown, id: string) =>
  deck.resolveDeck(d as DeckDocument).slides[0]?.objects.find((o) => o.id === id)?.frame;
const edited = (d: DeckDocument, edit: (copy: Any) => void): Any => {
  const copy = structuredClone(d);
  edit(copy);
  return copy;
};

const EDITS: [string, (copy: Any) => void][] = [
  ['a neighbour\u2019s words', (d) => (object(d, 'other').items = words(6))],
  ['its own words', (d) => (object(d, 'held').items = words(6))],
  [
    'the theme',
    (d) => (d.theme = { tokens: { 'font-body': 'monospace', 'font-heading': 'monospace' } }),
  ],
];

async function service(spec: unknown) {
  const documents = createDocumentService({
    store: createMemoryDocumentStore(),
    actor: { kind: 'agent' },
  });
  const run = (action: 'create' | 'get' | 'patch' | 'restore' | 'undo', args: object) =>
    documents[action]({ documentId: 'talk', ...args } as never) as Promise<Any>;
  expect(await run('create', { spec })).toMatchObject({ ok: true });
  const current = async () => (await run('get', { includeSpec: true })).spec;
  return { run, current };
}

/** A deck whose words reflow the row, so that keeping the box takes a written frame. */
function longDeck(layout: Arranged): DeckDocument {
  const d = rowDeck(layout);
  (object(d, 'held') as Any).items = [
    'Plan',
    'A line of words that wraps',
    'A line of words that wraps and wraps a second time in wide faces only here',
  ];
  return d;
}

describe('a whole document that leaves a locked card where it is', () => {
  for (const layout of ARRANGED) {
    it.each(EDITS)(`is accepted for new %s on a ${layout} slide`, async (name, edit) => {
      const before = name === 'the theme' ? longDeck(layout) : rowDeck(layout);
      const { run, current } = await service(before);
      const out = await run('patch', {
        baseRevision: 1,
        spec: edited(before, edit),
        confirm: true,
      });
      expect(out).toMatchObject({ ok: true });
      const after = await current();
      expect(box(after, 'held')).toEqual(box(before, 'held'));
      expect(lockViolations(before, after)).toEqual([]);
    });
  }

  it('is accepted when it writes the slot the order gave', async () => {
    const before = rowDeck('comparison');
    const title = { id: 'title', type: 'text', text: 'Ways' } as DeckObject;
    before.slides[0]?.objects?.unshift(title);
    for (const o of before.slides[0]?.objects ?? []) delete o.slot;
    expect(box(before, 'held')).toEqual(box(rowDeck('comparison'), 'held'));
    const { run, current } = await service(before);
    const spec = edited(before, (d) => {
      object(d, 'title').slot = 'title';
      object(d, 'held').slot = 'left';
      object(d, 'other').slot = 'right';
      object(d, 'other').items = words(6);
    });
    expect(await run('patch', { baseRevision: 1, spec, confirm: true })).toMatchObject({
      ok: true,
    });
    expect(box(await current(), 'held')).toEqual(box(before, 'held'));
  });

  it.each([
    ['a 1px move', (d: Any, f: Any) => (object(d, 'held').frame = { ...f, x: f.x + 1 })],
    ['a 1px resize', (d: Any, f: Any) => (object(d, 'held').frame = { ...f, h: f.h + 1 })],
    ['a partial frame', (d: Any, f: Any) => (object(d, 'held').frame = { y: f.y + 1 })],
    ['a slot change', (d: Any) => (object(d, 'held').slot = 'right')],
    ['a layout change', (d: Any) => (d.slides[0].layout = 'title-content')],
    [
      'an unlock and a move',
      (d: Any, f: Any) => {
        delete object(d, 'held').locks;
        object(d, 'held').frame = { ...f, x: f.x + 1 };
      },
    ],
  ])('is still refused for %s', async (_, edit) => {
    const before = rowDeck('comparison');
    const { run } = await service(before);
    const frame = box(before, 'held') as object;
    const spec = edited(before, (d) => edit(d, frame));
    expect(await run('patch', { baseRevision: 1, spec, confirm: true })).toMatchObject({
      ok: false,
      code: 'DOC_REJECTED',
    });
  });

  it('is saved by Docs Studio with the box written', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-deck-save-')));
    const file = join(root, 'talk.yaml');
    const before = rowDeck('process');
    writeFileSync(file, stringify(before));
    const studio = await startDocsStudio({ root });
    try {
      const session = new URL(studio.url).pathname.split('/')[2] as string;
      const list = (await (await fetch(new URL('api/documents', studio.url))).json()) as Any;
      const { id, path } = list.documents[0];
      const opened = (await (
        await fetch(new URL(`api/document?id=${encodeURIComponent(id)}`, studio.url))
      ).json()) as Any;
      const spec = edited(before, EDITS[0]?.[1] as (copy: Any) => void);
      const reply = await (
        await fetch(new URL('api/save', studio.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-ak-docs': session },
          body: JSON.stringify({ id, opened: path, base: opened.revision.id, spec }),
        })
      ).json();
      expect(reply).toMatchObject({ status: 'saved' });
      expect(box(parse(readFileSync(file, 'utf8')), 'held')).toEqual(box(before, 'held'));
    } finally {
      await studio.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('taking back an edit that did not move a locked card', () => {
  for (const layout of ARRANGED) {
    it.each(EDITS)(`names no lock for %s on a ${layout} slide`, async (name, edit) => {
      const before = name === 'the theme' ? longDeck(layout) : rowDeck(layout);
      const after = patch(before, [{ op: 'replace', path: '', value: edited(before, edit) }]).spec;
      expect(lockOverrides(after, before)).toEqual([]);
    });

    it.each([
      ['undo', { baseRevision: 2 }],
      ['restore', { baseRevision: 2, revision: 1 }],
    ] as const)(`%s names no lock on a ${layout} slide`, async (action, args) => {
      const before = rowDeck(layout);
      const { run } = await service(before);
      const ops = [{ op: 'replace', path: '/slides/0/objects/1/items', value: words(6) }];
      expect(await run('patch', { baseRevision: 1, ops })).toMatchObject({ ok: true });
      const asked = await run(action, args);
      expect(asked.overriddenLocks).toBeUndefined();
      const done = await run(action, { ...args, confirm: true });
      expect(done).toMatchObject({ ok: true });
      expect(done.overriddenLocks).toBeUndefined();
    });
  }

  it('still names the lock when the card really moves', () => {
    const before = rowDeck('comparison');
    const frame = box(before, 'held') as { x: number };
    const moved = edited(before, (d) => (object(d, 'held').frame = { ...frame, x: frame.x + 1 }));
    expect(lockOverrides(moved, before)).toEqual([{ object: 'held', locks: ['geometry'] }]);
    expect(lockOverrides(before, moved)).toEqual([{ object: 'held', locks: ['geometry'] }]);
  });
});

describe('a patch that takes a card out of a shared row', () => {
  for (const layout of ['process', 'roadmap'] as const) {
    it.each([
      ['hides a neighbour', { op: 'add', path: '/slides/0/objects/1/hidden', value: true }],
      [
        'hides a position-locked card',
        { op: 'add', path: '/slides/0/objects/0/hidden', value: true },
      ],
      ['removes a neighbour', { op: 'remove', path: '/slides/0/objects/1' }],
    ])(`%s and keeps the box on a ${layout} slide`, (_, op) => {
      const before = rowDeck(layout);
      const out = patch(before, [op]);
      expect(out.ok).toBe(true);
      expect(box(out.spec, 'held')).toEqual(box(before, 'held'));
      expect(lockViolations(before, out.spec)).toEqual([]);
    });
  }
});

describe('a locked figure that shares a slot', () => {
  const figures = (): DeckDocument => ({
    kind: 'deck',
    version: 1,
    meta: { title: 'Figures' },
    slides: [
      {
        id: 's',
        layout: 'title-content',
        objects: [
          { id: 'other', type: 'shape', slot: 'body', shape: 'rect' },
          { id: 'held', type: 'shape', shape: 'ellipse', locks: ['geometry'] },
        ],
      },
    ],
  });
  it.each([
    ['hides', { op: 'add', path: '/slides/0/objects/0/hidden', value: true }],
    ['removes', { op: 'remove', path: '/slides/0/objects/0' }],
  ])('%s a neighbour and keeps the drawn box and slot', (_, op) => {
    const before = figures();
    const out = patch(before, [op]);
    expect(out.ok).toBe(true);
    expect(object(out.spec, 'held')).toMatchObject({ frame: box(before, 'held'), slot: 'body' });
    expect(lockViolations(before, out.spec)).toEqual([]);
    expect(lockOverrides(out.spec, before)).toEqual([]);
  });

  it('keeps the box on whole document replacement without accepting a deliberate move', async () => {
    const before = figures();
    const { run, current } = await service(before);
    const spec = edited(before, (d) => d.slides[0].objects.shift());
    const moved = edited(spec, (d) => (object(d, 'held').frame = { x: 0 }));
    for (const candidate of [moved, edited(spec, (d) => (d.slides[0].layout = 'architecture'))]) {
      expect(await run('patch', { baseRevision: 1, spec: candidate, confirm: true })).toMatchObject(
        { ok: false, code: 'DOC_REJECTED' },
      );
    }
    expect(await run('patch', { baseRevision: 1, spec, confirm: true })).toMatchObject({
      ok: true,
    });
    expect(box(await current(), 'held')).toEqual(box(before, 'held'));
  });
});
