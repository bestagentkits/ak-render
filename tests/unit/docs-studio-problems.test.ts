/**
 * What the studio says about files it cannot open: bounded, never stale, and
 * found without holding up the rest of the studio.
 */

// biome-ignore-all lint/suspicious/noExplicitAny: replies are read loosely.
import { existsSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

let workerDir: string;
let worker: URL;
let root: string;
let studio: DocsStudio | undefined;

beforeAll(async () => {
  workerDir = mkdtempSync(join(process.cwd(), 'node_modules/.ak-worker-'));
  const outfile = join(workerDir, 'problems-worker.mjs');
  await build({
    entryPoints: ['src/studio/docs/docs-problems-worker.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    outfile,
  });
  worker = new URL(`file://${outfile}`);
  return () => rmSync(workerDir, { recursive: true, force: true });
}, 60_000);
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-docs-problems-'));
});
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  rmSync(root, { recursive: true, force: true });
});

const start = async () => {
  studio = await startDocsStudio({ root, problemWorker: worker });
  return studio;
};
const get = async (route: string) => (await fetch(`${studio?.url}${route}`)).json() as Promise<any>;
/** The listing once every file has been read: until then it does not say what a slow one holds. */
const listChecked = async () => {
  await get('api/documents');
  while ((await get('api/checks')).checking);
  return get('api/documents');
};
const post = async (route: string, body: unknown) =>
  (
    await fetch(`${studio?.url}${route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-ak-docs': studio?.url.split('/').at(-2) as string,
      },
      body: JSON.stringify(body),
    })
  ).json() as Promise<any>;
const spec = (blocks: string) => `version: 1\nmeta: { title: T }\nblocks:\n${blocks}`;
const bad = (count: number) => spec('  - type: nope\n'.repeat(count));
const good = spec('  - { type: text, id: body, text: fine }\n');

describe('problems of a file that does not validate', () => {
  it('sends the first twenty and the total', async () => {
    writeFileSync(join(root, 'bad.yaml'), bad(500));
    await start();
    const [found] = (await get('api/documents')).documents;
    const info = await get(`api/document?id=${found.id}`);
    expect(info.problems).toHaveLength(20);
    expect(info.total).toBeGreaterThanOrEqual(500);
  });

  it('lists and answers about other files while a huge one is still being read', async () => {
    for (let n = 0; n < 20; n += 1) writeFileSync(join(root, `ok-${n}.yaml`), good);
    writeFileSync(join(root, 'huge.yaml'), bad(40_000));
    await start();
    const first = await get('api/documents');
    expect(first.documents).toHaveLength(21);
    expect(first.checking).toBe(true);
    writeFileSync(join(root, 'small.yaml'), bad(1));
    const small = await get('api/document?id=small.yaml');
    expect(small).toMatchObject({ status: 'invalid', total: 1 });
    expect((await get('api/documents')).checking).toBe(true);

    while ((await get('api/checks')).checking);
    const settled = await get('api/documents');
    expect(settled.checking).toBe(false);
    expect(settled.documents.find((d: any) => d.path === 'huge.yaml').status).toBe('invalid');
  }, 120_000);

  it('notices a rewrite of the same size with its modification time put back', async () => {
    const file = join(root, 'a.yaml');
    writeFileSync(file, good.replace('type: text', 'type: texx'));
    const at = new Date('2026-01-02T03:04:05Z');
    utimesSync(file, at, at);
    await start();
    expect((await listChecked()).documents[0].status).toBe('invalid');
    writeFileSync(file, good);
    utimesSync(file, at, at);
    expect(statSync(file).mtime).toEqual(at);
    expect((await listChecked()).documents[0].status).toBe('untracked');
  });
});

describe('a file too large to be parsed by the server thread', () => {
  const large = (title: string) =>
    `version: 1\nmeta: { title: ${title} }\nblocks:\n${`  - { type: text, text: ${'fine '.repeat(120)} }\n`.repeat(150)}`;

  it('is titled, opened and changed once a worker has read it', async () => {
    writeFileSync(join(root, 'big.yaml'), large('Big'));
    await start();
    await get('api/documents');
    while ((await get('api/checks')).checking);
    const [found] = (await get('api/documents')).documents;
    expect(found).toMatchObject({ status: 'untracked', title: 'Big' });
    const view = await fetch(`${studio?.url}api/view?id=${found.id}`);
    expect(view.status).toBe(200);
  }, 120_000);

  it('keeps its history and refuses export when edited into something invalid', async () => {
    writeFileSync(join(root, 'big.yaml'), large('Big'));
    await start();
    const [found] = (await get('api/documents')).documents;
    const first = (await get(`api/history?id=${found.id}`)).revisions;
    expect(first).toHaveLength(1);
    writeFileSync(join(root, 'big.yaml'), bad(8000));
    expect(await get(`api/document?id=${found.id}`)).toMatchObject({ status: 'invalid' });
    expect((await get(`api/history?id=${found.id}`)).revisions).toEqual(first);
    const refused = await get(`api/export?id=${found.id}&path=big.yaml&kind=published`);
    expect(refused.code).toBe('DOC_FILE_INVALID');
    expect(refused.message).toContain(first[0].id);
  }, 120_000);
});

describe('names and exports', () => {
  it('refuses a name nested deeper than the list looks, before making it', async () => {
    await start();
    const deep = 'a/b/c/d/e/f/g/h';
    expect(await post('api/create', { path: `${deep}/ok.yaml` })).toMatchObject({
      status: 'saved',
    });
    const refused = await post('api/create', { path: `${deep}/i/no.yaml` });
    expect(refused).toMatchObject({ status: 'error', code: 'TOO_DEEP' });
    expect(existsSync(join(root, deep, 'i'))).toBe(false);
    const [made] = (await get('api/documents')).documents;
    expect(made.path).toBe(`${deep}/ok.yaml`);
    expect(
      await post('api/rename', { id: made.id, opened: made.path, path: `${deep}/i/no.yaml` }),
    ).toMatchObject({ code: 'TOO_DEEP' });
  });
});
