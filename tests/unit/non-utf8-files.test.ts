/** A file that is not UTF-8 is refused: decoding it as text and writing it back destroys its bytes. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { nodeIo, readDesignFile } from '../../src/canvas/studio/studio-files.js';
import { saveDesignFile } from '../../src/canvas/studio/studio-save.js';
import { run as runCli } from '../../src/cli.js';
import { emptyDesign } from '../../src/design/create.js';
import { parseDesign } from '../../src/design/parse.js';
import { serializeDesign } from '../../src/design/serialize.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/index.js';
import { startMotionStudio } from '../../src/motion/studio/studio-server.js';
import { patchSpecFile } from '../../src/spec/patch-file.js';
import { repairSpecFile } from '../../src/spec/repair-file.js';

// "# café" in Latin-1: the é is the single byte 0xE9.
const SPEC = 'version: 1\nmeta: {title: T}\nblocks:\n  - {type: badge, text: Hi, tone: INFO}\n';
const latin1 = (spec: string) => Buffer.from(spec.replace('meta:', '# caf\xe9\nmeta:'), 'latin1');
const LATIN1 = latin1(SPEC);
// The same page with nothing to repair: the store and the studios open only a valid one.
const VALID = SPEC.replace('INFO', 'info');
const VALID_LATIN1 = latin1(VALID);

const scratch = mkdtempSync(join(tmpdir(), 'ak-latin1-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(scratch, 'case-'));
  file = join(root, 'page.yaml');
  writeFileSync(file, LATIN1);
});
const bytes = () => readFileSync(file);
const RETITLE = [{ op: 'replace' as const, path: '/meta/title', value: 'U' }];

describe('spec files', () => {
  it('is refused by repair of a file', () => {
    expect(() => repairSpecFile(file)).toThrow(/is not UTF-8 text/u);
    expect(bytes().equals(LATIN1)).toBe(true);
  });

  it('is refused by patch of a file', () => {
    expect(() => patchSpecFile(file, RETITLE)).toThrow(/is not UTF-8 text/u);
    expect(bytes().equals(LATIN1)).toBe(true);
  });

  it.each([
    ['patch', (path: string) => patchSpecFile(path, RETITLE)],
    ['repair', (path: string) => repairSpecFile(path)],
  ])('keeps the byte order mark through a %s', (_, edit) => {
    writeFileSync(file, `\uFEFF# kept\n${SPEC}`);
    expect(edit(file).written).toBe(true);
    const written = readFileSync(file, 'utf8');
    expect(written.startsWith('\uFEFF# kept\n')).toBe(true);
    expect(written.lastIndexOf('\uFEFF')).toBe(0);
  });

  it.each([
    ['repair', () => ['repair', file, '--out', file]],
    ['patch', () => ['patch', file, JSON.stringify(RETITLE)]],
  ])('is refused by the CLI %s', async (_, args) => {
    let log = '';
    const write = (chunk: unknown) => {
      log += String(chunk);
    };
    expect(await runCli(args(), { stdout: write, stderr: write })).toBe(2);
    expect(log).toContain('is not UTF-8 text');
    expect(bytes().equals(LATIN1)).toBe(true);
  });
});

describe('the document store', () => {
  const run = async (args: Record<string, unknown>) =>
    (await createDocumentWorkspace({ root, actor: { kind: 'person' } }).run(
      args,
    )) as unknown as Record<string, unknown>;
  const patch = { action: 'patch', documentId: 'page.yaml', baseRevision: 1, ops: RETITLE };

  it('neither opens nor writes a file it has no history of', async () => {
    writeFileSync(file, VALID_LATIN1);
    const listed = await run({ action: 'list' });
    expect(JSON.stringify(listed)).toContain('not UTF-8 text');
    const patched = await run(patch);
    expect(patched.ok).toBe(false);
    expect(bytes().equals(VALID_LATIN1)).toBe(true);
  });

  it('does not edit a file another program saved in another encoding', async () => {
    writeFileSync(file, VALID);
    await run({ action: 'get', documentId: 'page.yaml' });
    writeFileSync(file, VALID_LATIN1);
    const patched = await run(patch);
    expect(patched.ok).toBe(false);
    expect(bytes().equals(VALID_LATIN1)).toBe(true);
  });

  it('says why a tracked file in another encoding cannot be used', async () => {
    writeFileSync(file, VALID);
    await run({ action: 'get', documentId: 'page.yaml' });
    writeFileSync(file, VALID_LATIN1);
    const got = await run({ action: 'get', documentId: 'page.yaml' });
    expect(got.warning).toContain('not UTF-8 text');
    expect((await run(patch)).message).toContain('not UTF-8 text');
    const store = createFileDocumentStore({ root });
    const [found] = await store.list();
    const { id } = found as { id: string };
    const head = (await store.load(id)) as unknown as {
      document: { spec: never; revision: { id: string } };
    };
    const saved = await store.save({
      id,
      spec: head.document.spec,
      baseRevision: head.document.revision.id,
      actor: { kind: 'person' },
    });
    expect(saved).toMatchObject({
      ok: false,
      message: expect.stringContaining('not UTF-8 text'),
      diagnostics: [{ message: expect.stringContaining('not UTF-8 text') }],
    });
    expect(bytes().equals(VALID_LATIN1)).toBe(true);
  });

  it('keeps the exact bytes aside when told to write over them', async () => {
    writeFileSync(file, VALID);
    await run({ action: 'get', documentId: 'page.yaml' });
    const store = createFileDocumentStore({ root });
    const [found] = await store.list();
    const { id } = found as { id: string };
    const head = (await store.load(id)) as unknown as {
      document: { spec: { meta: { title: string } }; revision: { id: string } };
    };
    writeFileSync(file, VALID_LATIN1);
    const spec = structuredClone(head.document.spec);
    spec.meta.title = 'U';
    const saved = (await store.save({
      id,
      spec: spec as never,
      baseRevision: head.document.revision.id,
      actor: { kind: 'person' },
      overwriteExternal: true,
    })) as unknown as { ok: boolean; backup?: string };
    expect(saved.ok).toBe(true);
    expect(bytes().toString('utf8')).toContain('title: U');
    expect(bytes().toString('utf8')).not.toContain('\uFFFD');
    expect(readFileSync(join(root, saved.backup as string)).equals(VALID_LATIN1)).toBe(true);
  });
});

describe('motion and canvas studios', () => {
  it('the motion studio does not open such a page', async () => {
    writeFileSync(file, VALID_LATIN1);
    await expect(startMotionStudio({ file }).then((studio) => studio.close())).rejects.toThrow(
      /is not UTF-8 text/u,
    );
    expect(bytes().equals(VALID_LATIN1)).toBe(true);
  });

  it('a design file is neither read nor saved over', () => {
    const design = join(root, 'a.akdesign');
    const latin1 = Buffer.from(serializeDesign(emptyDesign('design-one', 'Caf\xe9')), 'latin1');
    writeFileSync(design, latin1);
    expect(() => readDesignFile(design)).toThrow(/not UTF-8 text/u);
    expect(() =>
      saveDesignFile(nodeIo, {
        path: design,
        baseRevision: 'any',
        parse: (source) => {
          const parsed = parseDesign(source);
          if (!parsed.ok) throw new Error('unreadable');
          return parsed.document;
        },
        next: (current) => current,
      }),
    ).toThrow(/not UTF-8 text/u);
    expect(readFileSync(design).equals(latin1)).toBe(true);
  });
});
