import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { patchSpecText } from '../../src/spec/patch-text.js';

// biome-ignore lint/suspicious/noExplicitAny: replies are read loosely.
type Any = any;

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-render-deck-comments-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const NAMES = ['one', 'two', 'three', 'four'];
const slide = (name: string) => `  # about ${name}
  - layout: title-content
    objects:
      - type: text # title of ${name}
        slot: title
        text: Slide ${name} # words of ${name}
`;
const DECK = `kind: deck
version: 1
meta: { title: Talk }
slides:
${NAMES.map(slide).join('')}`;

const run = (args: Record<string, unknown>) =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args) as Promise<Any>;

/** The deck after `ops`, which name slides by their place in the file. */
async function patched(ops: (ids: string[]) => unknown[]): Promise<string> {
  writeFileSync(join(root, 'talk.yaml'), DECK);
  const got = await run({ action: 'get', documentId: 'talk.yaml' });
  const ids = got.outline.filter((e: Any) => e.type === 'slide').map((e: Any) => e.key);
  const reply = await run({
    action: 'patch',
    documentId: got.document.documentId,
    baseRevision: got.document.headRevision,
    ops: ops(ids),
  });
  expect(reply.ok).toBe(true);
  return readFileSync(join(root, 'talk.yaml'), 'utf8');
}

/** The slides of the text in order, each with the names its comments give. */
function comments(text: string): { slide: string; said: string[] }[] {
  const chunks = text.slice(text.indexOf('slides:') + 8).split(/(?=^ {2}(?:# about|- ))/mu);
  const out: { slide: string; said: string[] }[] = [];
  let above: string[] = [];
  for (const chunk of chunks) {
    const about = [...chunk.matchAll(/# about (\w+)/gu)].map((m) => m[1] as string);
    const name = /text: Slide (\w+)/u.exec(chunk)?.[1];
    if (name === undefined) above = [...above, ...about];
    else {
      const inline = [...chunk.matchAll(/# (?:title|words) of (\w+)/gu)].map((m) => m[1] as string);
      out.push({ slide: name, said: [...above, ...about, ...inline] });
      above = [];
    }
  }
  return out;
}

const own = (names: string[]) => names.map((name) => ({ slide: name, said: [name, name, name] }));

describe('comments of a hand-written deck with no ids', () => {
  it.each([0, 1, 3])('stay with their slides when slide %i is removed', async (at) => {
    const text = await patched((ids) => [{ op: 'remove', path: `/slides/@${ids[at]}` }]);
    expect(comments(text)).toEqual(own(NAMES.filter((_, i) => i !== at)));
  });

  it.each([0, 1, 4])('stay with their slides when one is inserted at %i', async (at) => {
    const added = {
      layout: 'title-content',
      objects: [{ type: 'text', slot: 'title', text: 'Slide new' }],
    };
    const text = await patched(() => [
      { op: 'add', path: at === 4 ? '/slides/-' : `/slides/${at}`, value: added },
    ]);
    const expected = own(NAMES);
    expected.splice(at, 0, { slide: 'new', said: [] });
    expect(comments(text)).toEqual(expected);
  });

  it.each([
    [2, 0],
    [0, 3],
    [1, 2],
  ])('travel with the slide moved from %i to %i', async (from, to) => {
    const text = await patched((ids) => [
      { op: 'move', from: `/slides/@${ids[from]}`, path: `/slides/${to}` },
    ]);
    const names = [...NAMES];
    names.splice(to, 0, ...names.splice(from, 1));
    expect(comments(text)).toEqual(own(names));
  });

  it.each([1, 2])('stay with the original when a copy of slide two lands at %i', async (to) => {
    const text = await patched((ids) => [
      { op: 'copy', from: `/slides/@${ids[1]}`, path: `/slides/${to}` },
    ]);
    const expected = own(NAMES);
    expected.splice(to, 0, { slide: 'two', said: [] });
    // Which of the two alike slides is the copy shows in where the comments are.
    expect(comments(text).filter((s) => s.said.length > 0)).toEqual(own(NAMES));
    expect(comments(text).map((s) => s.slide)).toEqual(expected.map((s) => s.slide));
    expect(comments(text)[to === 1 ? 2 : 1]).toEqual({ slide: 'two', said: ['two', 'two', 'two'] });
  });

  it('follow a slide that is moved and rewritten in one change', async () => {
    const text = await patched((ids) => [
      { op: 'replace', path: `/slides/@${ids[2]}/objects/0/text`, value: 'Slide three again' },
      { op: 'move', from: `/slides/@${ids[2]}`, path: '/slides/0' },
      { op: 'remove', path: `/slides/@${ids[0]}` },
    ]);
    // The rewritten words drop the comment written on their line, nothing else moves.
    expect(comments(text).map((s) => [s.slide, [...new Set(s.said)]])).toEqual([
      ['three', ['three']],
      ['two', ['two']],
      ['four', ['four']],
    ]);
  });

  it('leave a heading set off by a blank line above the list', async () => {
    writeFileSync(join(root, 'talk.yaml'), DECK.replace('slides:\n', 'slides:\n  # The talk\n\n'));
    const got = await run({ action: 'get', documentId: 'talk.yaml' });
    const first = got.outline.find((e: Any) => e.type === 'slide').key;
    await run({
      action: 'patch',
      documentId: got.document.documentId,
      baseRevision: got.document.headRevision,
      ops: [{ op: 'remove', path: `/slides/@${first}` }],
    });
    const text = readFileSync(join(root, 'talk.yaml'), 'utf8');
    expect(text).toContain('# The talk');
    expect(text).not.toContain('about one');
    expect(text.indexOf('# The talk')).toBeLessThan(text.indexOf('# about two'));
  });
});

describe('a comment that heads a list, or stands on its key line', () => {
  const page = (key: string, heading: string) =>
    `version: 1\nmeta: { title: T }\nblocks:${key}\n${heading}  - type: text\n    text: one\n  # about two\n  - type: text\n    text: two\n`;
  const added = { type: 'text', text: 'new' };
  const ops = [
    ['removing the first item', { op: 'remove', path: '/blocks/0' }],
    ['moving the first item down', { op: 'move', from: '/blocks/0', path: '/blocks/1' }],
    ['inserting at the top', { op: 'add', path: '/blocks/0', value: added }],
  ] as const;

  it.each(ops)('keeps a heading with a blank line at the top: %s, twice over', (_, op) => {
    let text = page('', '  # ===== Part A =====\n\n');
    for (const step of [op, { op: 'add', path: '/blocks/0', value: added }, ops[0][1]]) {
      text = patchSpecText(text, [step]).text;
      expect(text).toMatch(/^blocks:\n {2}# ===== Part A =====\n/mu);
    }
  });

  it.each(ops)('keeps a comment on the key line there: %s', (_, op) => {
    const text = patchSpecText(page(' # keep: below', ''), [op]).text;
    expect(text).toMatch(/^blocks: # keep: below$/mu);
  });

  it('does both for a nested list', () => {
    const list =
      'version: 1\nmeta: { title: T }\nblocks:\n  - type: list\n    items: # keys\n      # Group\n\n      - a\n      - b\n';
    const text = patchSpecText(list, [{ op: 'remove', path: '/blocks/0/items/0' }]).text;
    expect(text).toContain('items: # keys\n      # Group\n');
  });

  it('does both for a saved deck, over two saves', async () => {
    writeFileSync(
      join(root, 'talk.yaml'),
      'kind: deck\nversion: 1\nmeta: { title: Talk }\nslides: # keep: note\n  # ===== Part A =====\n\n' +
        NAMES.map((name) => slide(name).replace(`  # about ${name}\n`, '')).join(''),
    );
    for (let save = 0; save < 2; save += 1) {
      const got = await run({ action: 'get', documentId: 'talk.yaml' });
      const first = got.outline.find((e: Any) => e.type === 'slide').key;
      const reply = await run({
        action: 'patch',
        documentId: got.document.documentId,
        baseRevision: got.document.headRevision,
        ops: [{ op: 'remove', path: `/slides/@${first}` }],
      });
      expect(reply.ok).toBe(true);
      expect(readFileSync(join(root, 'talk.yaml'), 'utf8')).toMatch(
        /slides: # keep: note\n {2}# ===== Part A =====\n/u,
      );
    }
  });
});
