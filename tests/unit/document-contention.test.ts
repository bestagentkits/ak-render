/**
 * Several writers on one folder: a committed write is never reported as
 * failed, a stale write is never answered ok unless the head already holds it,
 * and an id is never given out twice.
 */

import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';

const DOC = `version: 1
meta:
  title: Shared
blocks:
  - type: text
    text: Alpha
  - type: text
    text: Beta
`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-contention-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case-${count}`);
  mkdirSync(root);
  writeFileSync(join(root, 'r.yaml'), DOC);
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run({
    documentId: 'r.yaml',
    ...args,
  });
const keys = async (): Promise<string[]> =>
  (await call({ action: 'get' })).outline.map((block: Reply) => block.key);

describe('processes writing at once', () => {
  let script = '';
  beforeAll(async () => {
    script = join(scratch, 'writer.mjs');
    await build({
      stdin: {
        resolveDir: join(process.cwd(), 'tests/unit'),
        loader: 'ts',
        contents: `
          import { createDocumentWorkspace } from '../../src/document/document-workspace.ts';
          const [root, block, writer, times] = process.argv.slice(2);
          const workspace = createDocumentWorkspace({ root, actor: { kind: 'agent' } });
          const call = (args) => workspace.run({ documentId: 'r.yaml', ...args });
          const failures = [];
          for (let n = 0; n < Number(times); n += 1) {
            const value = writer + '-' + n;
            let base = (await call({ action: 'history', limit: 1 })).headRevision;
            for (;;) {
              const reply = await call({
                action: 'patch',
                baseRevision: base,
                idempotencyKey: value,
                ops: [{ op: 'replace', path: '/blocks/@' + block + '/text', value }],
              }).catch((error) => ({ ok: false, message: String(error) }));
              if (reply.ok) break;
              if (reply.code !== 'DOC_CONFLICT') { failures.push(reply.message); break; }
              base = reply.currentRevision;
            }
            if (writer === 'w0' && n % 4 === 0) {
              const out = await call({ action: 'export', out: 'page-' + n + '.html', confirm: true })
                .catch((error) => ({ ok: false, message: String(error) }));
              if (!out.ok) failures.push(out.message);
            }
          }
          console.log(JSON.stringify(failures));
        `,
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: script,
      banner: {
        js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
      },
      logLevel: 'silent',
    });
  }, 60_000);

  it('report no failure for three writers of forty keyed edits each', async () => {
    const [first] = await keys();
    const results = await Promise.all(
      ['w0', 'w1', 'w2'].map((writer) =>
        promisify(execFile)(process.execPath, [script, root, first as string, writer, '40']),
      ),
    );
    expect(results.flatMap((result) => JSON.parse(result.stdout))).toEqual([]);
    expect((await call({ action: 'history', limit: 1 })).headRevision).toBe(121);
  }, 300_000);
});

describe('temporary files', () => {
  it('are swept only once they are stale', async () => {
    const live = join(root, '.copy.yaml.0123456789ab.tmp');
    const stray = join(root, '.old.yaml.0123456789ab.tmp');
    for (const file of [live, stray]) writeFileSync(file, 'half');
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(stray, old, old);
    await call({ action: 'get' });
    expect(existsSync(live)).toBe(true);
    expect(existsSync(stray)).toBe(false);
  });
});

describe('a stale write with a key', () => {
  const setText = (id: string, value: string) => ({
    op: 'replace',
    path: `/blocks/@${id}/text`,
    value,
  });
  async function personEdits() {
    const [one, two] = await keys();
    await call({ action: 'patch', baseRevision: 1, ops: [setText(one as string, 'Person.')] });
    return [one as string, two as string];
  }

  it('is not answered ok for a restore the head does not hold', async () => {
    await personEdits();
    const restore = { action: 'restore', revision: 1, baseRevision: 1, confirm: true };
    expect(await call({ ...restore, idempotencyKey: 'back' })).toMatchObject({
      code: 'DOC_CONFLICT',
      currentRevision: 2,
    });
  });

  it('is not answered ok for setting the value it first read', async () => {
    const [one] = await personEdits();
    const reply = await call({
      action: 'patch',
      baseRevision: 1,
      idempotencyKey: 'old',
      ops: [setText(one as string, 'Alpha')],
    });
    expect(reply).toMatchObject({ code: 'DOC_CONFLICT', currentRevision: 2 });
  });

  it('is answered ok when the head already holds what it asks', async () => {
    const [one, two] = await personEdits();
    for (const [key, ops] of [
      ['same', [setText(one as string, 'Person.')]],
      ['untouched', [setText(two as string, 'Beta')]],
    ] as const) {
      const reply = await call({ action: 'patch', baseRevision: 1, idempotencyKey: key, ops });
      expect(reply).toMatchObject({ ok: true, unchanged: true, document: { headRevision: 2 } });
    }
  });
});

describe('the id of a removed block', () => {
  async function removedOne() {
    const [, beta] = await keys();
    await call({
      action: 'patch',
      baseRevision: 1,
      ops: [{ op: 'remove', path: `/blocks/@${beta}` }],
    });
    return beta as string;
  }

  it('is not given to a block an operation adds later', async () => {
    const beta = await removedOne();
    await call({
      action: 'patch',
      baseRevision: 2,
      ops: [{ op: 'add', path: '/blocks/-', value: { type: 'text', text: 'Gamma' } }],
    });
    expect(await keys()).not.toContain(beta);
  });

  it('is not given to a block a whole spec adds later', async () => {
    const beta = await removedOne();
    const blocks = ['Alpha', 'Gamma'].map((text) => ({ type: 'text', text }));
    const spec = { version: 1, meta: { title: 'Shared' }, blocks };
    await call({ action: 'patch', baseRevision: 2, confirm: true, spec });
    expect(await keys()).not.toContain(beta);
  });
});

describe('a document whose only record is damaged', () => {
  it('keeps its id through recovery', async () => {
    const spec = { version: 1, meta: { title: 'R' }, blocks: [{ type: 'text', text: 'Body' }] };
    const workspace = () => createDocumentWorkspace({ root, actor: { kind: 'agent' } });
    await workspace().run({ action: 'create', documentId: 'made', spec });
    const revisions = join(root, '.ak-docs/made.yaml/revisions');
    for (const name of readdirSync(revisions)) writeFileSync(join(revisions, name), '{');
    const get = () => workspace().run({ action: 'get', documentId: 'made' }) as Promise<Reply>;
    const refused = await get();
    expect(refused.next).toMatchObject({ action: 'recover', documentId: 'made' });
    const next = { ...(refused.next as object), confirm: true };
    expect(await workspace().run(next)).toMatchObject({ ok: true });
    expect(await get()).toMatchObject({ ok: true, document: { documentId: 'made' } });
    expect(readFileSync(join(root, 'made.yaml'), 'utf8')).toContain('Body');
  });
});

describe('a replayed write', () => {
  it('warns about the layout again', async () => {
    writeFileSync(
      join(root, 'r.yaml'),
      'version: 1\nmeta:\n  title: T\nblocks:\n  - type: text\n    id: first\n    text: &s Same.\n  - type: text\n    id: second\n    text: *s\n',
    );
    const edit = {
      action: 'patch',
      baseRevision: 1,
      idempotencyKey: 'once',
      ops: [{ op: 'replace', path: '/blocks/@first/text', value: 'New.' }],
    };
    const first = await call(edit);
    expect(first.layout).toMatchObject({ preserved: false });
    expect(await call(edit)).toMatchObject({ ok: true, replay: true, layout: first.layout });
  });
});
