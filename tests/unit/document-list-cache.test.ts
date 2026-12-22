/**
 * Listing a folder does not parse a file again while it is unchanged, and never
 * answers from memory for a file that may have changed.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import type * as Parse from '../../src/spec/parse.js';

const parses = vi.hoisted(() => ({ count: 0, texts: [] as string[] }));

vi.mock('../../src/spec/parse.js', async (original) => {
  const real = await original<typeof Parse>();
  return {
    ...real,
    parseSpec: (...args: Parameters<typeof real.parseSpec>) => {
      parses.count += 1;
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
