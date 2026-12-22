/**
 * Listing a folder does not parse a file again while it is unchanged, and never
 * answers from memory for a file that may have changed.
 */

import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import type * as Parse from '../../src/spec/parse.js';

const parses = vi.hoisted(() => ({ count: 0, texts: [] as string[], files: 0 }));

vi.mock('../../src/spec/parse.js', async (original) => {
  const real = await original<typeof Parse>();
  return {
    ...real,
    parseSpec: (...args: Parameters<typeof real.parseSpec>) => {
      parses.count += 1;
      // A file's own text; a parsed value checked again is not a second read.
      if (typeof args[0] === 'string') parses.files += 1;
      parses.texts.push(typeof args[0] === 'string' ? args[0] : JSON.stringify(args[0]));
      return real.parseSpec(...args);
    },
  };
});

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-list-cache-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
});

const yaml = (title: string) =>
  `version: 1\nmeta:\n  title: ${title}\nblocks:\n  - type: text\n    id: body\n    text: Body\n`;
const put = (name: string, text: string) => writeFileSync(join(root, name), text);
/** Look from a minute later, when no stamp is recent. */
const later = () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
};
const folder = () => {
  put('one.yaml', yaml('One'));
  put('two.yaml', yaml('Two'));
  put('bad.yaml', 'version: 1\nblocks:\n  - type: nope\n');
  put('torn.yaml', 'version: 1\nblocks: [\n');
  put('other.yaml', 'just: settings\n');
};
const parsesOf = async (task: () => Promise<unknown>) => {
  parses.count = 0;
  parses.files = 0;
  parses.texts = [];
  await task();
  return parses.count;
};

describe('listing again', () => {
  it('parses nothing in an unchanged folder, and only the file that changed', async () => {
    folder();
    const store = createFileDocumentStore({ root });
    later();
    const first = await store.list();
    expect(await parsesOf(() => store.list())).toBe(0);
    expect(await store.list()).toEqual(first);
    // The same size, so only the other parts of the stamp can tell.
    put('one.yaml', yaml('Uno'));
    expect(await parsesOf(() => store.list())).toBeGreaterThan(0);
    expect(parses.texts.filter((text) => !text.includes('Uno'))).toEqual([]);
    expect((await store.list()).find((item) => item.path === 'one.yaml')?.title).toBe('Uno');
  });

  it('reads the file again for one document, which a write is decided on', async () => {
    folder();
    const store = createFileDocumentStore({ root });
    later();
    await store.list();
    expect(await parsesOf(() => store.find('one.yaml'))).toBeGreaterThan(0);
  });

  it('does not keep what it read from a file changed a moment ago', async () => {
    put('one.yaml', yaml('One'));
    const store = createFileDocumentStore({ root });
    await store.list();
    expect(await parsesOf(() => store.list())).toBeGreaterThan(0);
  });

  it('does not parse recorded documents edited by hand again', async () => {
    const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent' } });
    folder();
    later();
    await workspace.run({ action: 'list' });
    put('one.yaml', 'version: 1\nblocks:\n  - type: nope\n');
    await workspace.run({ action: 'list' });
    await workspace.run({ action: 'list' });
    expect(await parsesOf(() => workspace.run({ action: 'list' }))).toBe(0);
  });

  it('does not parse an unchanged file again while a renamed file is looked for', async () => {
    const store = createFileDocumentStore({ root });
    const saved = await store.create({
      path: 'gone.yaml',
      spec: yaml('Gone'),
      actor: { kind: 'agent' },
    });
    expect(saved.ok).toBe(true);
    rmSync(join(root, 'gone.yaml'));
    folder();
    later();
    await store.list();
    expect(await parsesOf(() => store.list())).toBe(0);
  });
});

describe('looking for renamed files among very many', () => {
  const orphans = 20;
  const others = 240;

  it('parses each new file once at most, cold and warm', async () => {
    const store = createFileDocumentStore({ root });
    const actor = { kind: 'agent' } as const;
    await store.create({ path: 'live.yaml', spec: yaml('Live'), actor });
    for (let n = 0; n < orphans; n += 1) {
      await store.create({ path: `gone-${n}.yaml`, spec: yaml(`Gone${n}`), actor });
      rmSync(join(root, `gone-${n}.yaml`));
    }
    for (let n = 0; n < others; n += 1) {
      put(`data-${n}.json`, `{"row": ${n}}`);
      put(`draft-${n}.yaml`, yaml(`Draft${n}`));
    }
    expect(orphans * others * 2).toBeGreaterThan(4096);
    const cold = createFileDocumentStore({ root });
    await parsesOf(() => cold.load('live.yaml'));
    expect(parses.files).toBe(others * 2);
    expect(await parsesOf(() => cold.load('live.yaml'))).toBe(0);
  });

  it('parses nothing to follow a file renamed without an edit', async () => {
    const store = createFileDocumentStore({ root });
    await store.create({ path: 'a.yaml', spec: yaml('A'), actor: { kind: 'agent' } });
    renameSync(join(root, 'a.yaml'), join(root, 'b.yaml'));
    const cold = createFileDocumentStore({ root });
    expect(await parsesOf(() => cold.load('b.yaml'))).toBe(0);
  });
});
