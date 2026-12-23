import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { runDocumentCommand } from '../../src/cli-document.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { LOCAL_DOCUMENT_TOOL } from '../../src/mcp/mcp-document-tool.js';

type Reply = Record<string, any>;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-render-deck-ids-'));
  id = 'talk.yaml';
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const slide = (title: string, body: string) => ({
  layout: 'title-content',
  objects: [
    { type: 'text', slot: 'title', text: title },
    { type: 'text', slot: 'body', text: body },
  ],
});
const deck = (...slides: object[]) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Talk' },
  slides,
});
const file = () => join(root, 'talk.yaml');
const write = (value: object) => writeFileSync(file(), stringify(value));

const tool = async (args: Record<string, unknown>): Promise<Reply> => {
  const documents = { workspace: createDocumentWorkspace({ root, actor: { kind: 'agent' } }) };
  const answer = (await LOCAL_DOCUMENT_TOOL.run(args, { documents } as never)) as Reply;
  return JSON.parse(answer.content[0].text);
};
const cli = async (...argv: string[]): Promise<Reply> => {
  let out = '';
  let err = '';
  const code = await runDocumentCommand([...argv, '--root', root, '--json'], {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  expect({ code, err }).toEqual({ code: 0, err: '' });
  return JSON.parse(out);
};

// By its path at first; the history gives the document its id.
let id = 'talk.yaml';
const read = async () => {
  const answer = await tool({ action: 'get', documentId: id, includeSpec: true });
  id = answer.document.documentId;
  return answer;
};
const idsOf = (spec: Reply): string[][] =>
  spec.slides.map((s: Reply) => [s.id, ...s.objects.map((o: Reply) => o.id)]);
const retitle = (ids: string[], text: string) => [
  { op: 'replace', path: `/slides/@${ids[0]}/objects/@${ids[1]}/text`, value: text },
];

describe('the ids of a deck file that names none', () => {
  it('stay with their slides through a hand insert, a CLI edit and an MCP edit', async () => {
    const first = slide('Results', 'North grew.');
    const second = slide('Results', 'South fell.');
    const third = slide('Plan', 'Hire two.');
    write(deck(first, second, third));
    const before = idsOf((await read()).spec);
    expect(new Set(before.flat()).size).toBe(before.flat().length);

    const typed = parse(readFileSync(file(), 'utf8'));
    typed.slides.splice(1, 0, slide('Results', 'East is new.'));
    write(typed);
    const inserted = await read();
    const ids = idsOf(inserted.spec);
    const others = () => [ids[0], ids[2], ids[3]];
    expect(others()).toEqual(before);
    expect(before.flat()).not.toContain(ids[1]?.[0]);

    const edit = JSON.stringify(retitle(ids[2] as string[], 'South, again'));
    await cli('patch', id, edit, '--base', String(inserted.document.headRevision));
    const edited = await read();
    expect(idsOf(edited.spec)).toEqual(ids);

    const answer = await tool({
      action: 'patch',
      documentId: id,
      baseRevision: edited.document.headRevision,
      ops: retitle(ids[3] as string[], 'Plan, again'),
    });
    expect(answer).toMatchObject({ ok: true });
    const last = (await read()).spec;
    expect(idsOf(last)).toEqual(ids);
    expect(last.slides.map((s: Reply) => s.objects[0].text)).toEqual([
      'Results',
      'Results',
      'South, again',
      'Plan, again',
    ]);
  });

  it('never go to a new slide once a slide that held them is gone', async () => {
    write(deck(slide('One', 'a'), slide('Two', 'b')));
    const start = await read();
    const gone = idsOf(start.spec)[1] as string[];
    const removed = await tool({
      action: 'patch',
      documentId: id,
      baseRevision: start.document.headRevision,
      ops: [{ op: 'remove', path: `/slides/@${gone[0]}` }],
    });
    expect(removed).toEqual(expect.objectContaining({ ok: true }));

    // The store that saved a revision already knows its ids, and a new one reads them.
    const store = createFileDocumentStore({ root });
    expect([...(await store.usedIds(id))]).toEqual(expect.arrayContaining(gone));

    const added = await tool({
      action: 'patch',
      documentId: id,
      baseRevision: removed.revision.revision,
      ops: [{ op: 'add', path: '/slides/-', value: slide('Two', 'b') }],
    });
    expect(added).toMatchObject({ ok: true });
    const after = idsOf((await read()).spec).flat();
    for (const id of gone) expect(after).not.toContain(id);
  });

  it('adds the ids of each save to what one store already holds', async () => {
    write(deck(slide('One', 'a')));
    const store = createFileDocumentStore({ root });
    const loaded = await store.load('talk.yaml');
    if (!loaded.ok) throw new Error(loaded.message);
    const { id: stored } = loaded.document;
    const held = new Set(await store.usedIds(stored));
    expect(held.size).toBe(3);
    const spec = structuredClone(loaded.document.spec) as Reply;
    spec.slides.push({ ...slide('Two', 'b'), id: 'typed-slide' });
    const saved = await store.save({
      id: stored,
      spec: spec as never,
      baseRevision: loaded.document.revision.id,
      actor: { kind: 'agent' },
    });
    expect(saved.ok).toBe(true);
    expect([...(await store.usedIds(stored))]).toEqual(
      expect.arrayContaining([...held, 'typed-slide']),
    );
  });
});
