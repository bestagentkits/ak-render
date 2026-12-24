/**
 * A write refused during a read may only be a scanner holding a file for a
 * moment. It is tried again, and only a lasting refusal means the folder cannot
 * be written. Faults are counted, not timed.
 */

import type * as NodeFs from 'node:fs';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { createFileDocumentStore } from '../../src/document/file-store.js';

const fault = vi.hoisted(() => ({ at: '' as '' | 'record' | 'lock', code: 'EPERM', left: 0 }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const refuse = (at: 'record' | 'lock', path: unknown) => {
    const text = String(path).replaceAll('\\', '/');
    const hit =
      at === 'record'
        ? text.includes('/revisions/')
        : /\.ak-docs\/lock(?:\.wait-[^/]*)?$/u.test(text);
    if (fault.at !== at || !hit || fault.left <= 0) return;
    fault.left -= 1;
    throw Object.assign(new Error(`${fault.code}: injected`), { code: fault.code });
  };
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      refuse('record', to);
      fs.renameSync(from, to);
    },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      refuse('lock', args[0]);
      fs.writeFileSync(...args);
    },
  };
});

let root: string;
const file = () => join(root, 'page.yaml');
const source = (body: string) =>
  `version: 1\nmeta:\n  title: Page\nblocks:\n  - type: text\n    id: intro\n    text: ${body}\n`;
const run = (args: Record<string, unknown>) =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args) as Promise<
    Record<string, unknown>
  >;
const inject = (at: typeof fault.at, code: string, left: number) =>
  Object.assign(fault, { at, code, left });

/** Recorded once, then edited outside: the next read has a revision to write. */
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-docs-passing-')));
  writeFileSync(file(), source('Body'));
  await run({ action: 'get', documentId: 'page.yaml' });
  writeFileSync(file(), source('Outside'));
});
afterEach(() => {
  inject('', 'EPERM', 0);
  rmSync(root, { recursive: true, force: true });
});

const change = [{ op: 'replace', path: '/blocks/@intro/text', value: 'Changed' }];
const calls: [string, () => Record<string, unknown>, object][] = [
  ['get', () => ({ action: 'get', documentId: 'page.yaml' }), { document: { headRevision: 2 } }],
  ['history', () => ({ action: 'history', documentId: 'page.yaml' }), { headRevision: 2 }],
  ['diff', () => ({ action: 'diff', documentId: 'page.yaml' }), { from: 1, to: 2 }],
  [
    'patch',
    () => ({ action: 'patch', documentId: 'page.yaml', ops: change, baseRevision: 2 }),
    { document: { headRevision: 3 } },
  ],
  ['list', () => ({ action: 'list' }), { documents: [{ headRevision: 2 }] }],
  [
    'export',
    () => ({ action: 'export', documentId: 'page.yaml', out: 'copy.yaml' }),
    { revision: 2 },
  ],
];

describe.each(['EPERM', 'EACCES', 'EBUSY'])('a write refused with %s', (code) => {
  describe.each(['record', 'lock'] as const)('of the %s', (at) => {
    it.each(calls)('once or twice does not show in %s', async (_name, args, expected) => {
      for (const times of [1, 2]) {
        writeFileSync(file(), source(`Outside${times === 1 ? '' : ' again'}`));
        rmSync(join(root, '.ak-docs'), { recursive: true, force: true });
        rmSync(join(root, 'copy.yaml'), { force: true });
        writeFileSync(file(), source('Body'));
        await run({ action: 'get', documentId: 'page.yaml' });
        writeFileSync(file(), source('Outside'));
        inject(at, code, times);
        expect(await run(args())).toMatchObject({ ok: true, ...expected });
        expect(fault.left).toBe(0);
      }
    });
  });
});

describe.each(['record', 'lock'] as const)('a lasting refusal of the %s', (at) => {
  it.each(['EPERM', 'EACCES'])('with %s is a folder that cannot be written', async (code) => {
    inject(at, code, Number.POSITIVE_INFINITY);
    for (const [name, args] of calls) {
      // A copy of a page needs no record, unlike a copy of the spec.
      const call = name === 'export' ? { ...args(), out: 'copy.html', confirm: true } : args();
      const answer = await run(call);
      const text = JSON.stringify(answer);
      expect([name, text]).not.toEqual([name, expect.stringMatching(/damaged|baseRevision 0/u)]);
      if (name === 'patch') {
        expect(answer).toMatchObject({ ok: false, code: 'DOC_REJECTED' });
        expect(answer.message).toMatch(/not writable; nothing was written/u);
      } else {
        expect([name, answer.ok]).toEqual([name, true]);
      }
    }
    expect(await run({ action: 'get', documentId: 'page.yaml' })).toMatchObject({
      document: { headRevision: 0 },
    });
    inject('', code, 0);
    expect(await run({ action: 'get', documentId: 'page.yaml' })).toMatchObject({
      document: { headRevision: 2 },
    });
  });

  it('with EBUSY says to try again', async () => {
    inject(at, 'EBUSY', Number.POSITIVE_INFINITY);
    for (const [name, args] of calls) {
      const text = JSON.stringify(await run(args()));
      expect([name, text]).toEqual([name, expect.stringContaining('try again')]);
      expect(text).not.toMatch(/damaged|not writable|cannot be written/u);
    }
  });
});

it('reads what was shown unrecorded after the folder turned writable', async () => {
  const store = createFileDocumentStore({ root });
  inject('record', 'EPERM', Number.POSITIVE_INFINITY);
  const shown = await store.load('page.yaml');
  if (!shown.ok) throw new Error(shown.message);
  expect(shown.document.revision.unrecorded).toBe(true);
  inject('', 'EPERM', 0);
  const after = await store.load('page.yaml', { revision: shown.document.revision.id });
  expect(after.ok && after.document.spec).toEqual(shown.document.spec);
});

it('takes numbering and history from one look at the folder', async () => {
  const store = createFileDocumentStore({ root });
  inject('record', 'EPERM', Number.POSITIVE_INFINITY);
  const shot = await store.snapshot('page.yaml');
  expect(shot.list.ok && shot.list.revisions.map((meta) => shot.sequences.get(meta.id))).toEqual([
    0, 1,
  ]);
});
