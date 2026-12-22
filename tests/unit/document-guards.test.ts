/**
 * The guards a stale or careless writer must meet: stable revision numbers
 * over damaged history, conflicts that name datasets and nested blocks,
 * nothing created by a refusal, consent for a whole replacement, and a next
 * command that can be pasted.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';

const SPEC = `version: 1
meta:
  title: Guarded
datasets:
  revenue:
    - { month: Jan, value: 10 }
blocks:
  - type: section
    id: sec
    title: Numbers
    blocks:
      - type: text
        id: kid
        text: Draft.
  - type: chart
    id: chart
    kind: bar
    title: Revenue
    dataRef: revenue
    x: { field: month }
    y: { field: value }
  - type: kpi
    id: kpis
    items:
      - label: Latest
        cite: { dataRef: revenue, field: value }
`;

const scratch = mkdtempSync(join(tmpdir(), 'ak-render-guards-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

let root: string;
let count = 0;
beforeEach(() => {
  count += 1;
  root = join(scratch, `case ${count} o'brien`);
  mkdirSync(root);
  writeFileSync(join(root, 'my report.yaml'), SPEC);
});

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
type Reply = Record<string, any>;

const call = (args: Record<string, unknown>): Promise<Reply> =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run({
    documentId: 'my report.yaml',
    ...args,
  });

const setText = (value: string) => ({ op: 'replace', path: '/blocks/@kid/text', value });
const edit = (baseRevision: number, value: string) =>
  call({ action: 'patch', baseRevision, ops: [setText(value)] });

function revisionFile(number: number): string {
  const folder = join(root, '.ak-docs', 'my report.yaml', 'revisions');
  const name = readdirSync(folder).find((entry) => Number(entry.slice(0, 8)) === number);
  return join(folder, name as string);
}

describe('damaged history keeps its numbers', () => {
  it.each([1, 2])('still refuses a stale base after revision %i is corrupted', async (broken) => {
    await edit(1, 'Two.');
    await edit(2, 'Three.');
    writeFileSync(revisionFile(broken), '{');
    expect(await edit(2, 'Stale.')).toMatchObject({
      ok: false,
      code: 'DOC_CONFLICT',
      currentRevision: 3,
    });
    const history = await call({ action: 'history' });
    expect(history.headRevision).toBe(3);
    expect(history.revisions.map((r: Reply) => r.revision)).toEqual(
      [3, 2, 1].filter((number) => number !== broken),
    );
  });

  it('never accepts the old head number after the head record is corrupted', async () => {
    await edit(1, 'Two.');
    await edit(2, 'Three.');
    writeFileSync(revisionFile(3), '{');
    expect((await edit(2, 'Stale.')).ok).toBe(false);
    expect((await edit(3, 'Stale.')).ok).toBe(false);
  });
});

describe('conflicts name what moved', () => {
  it('lists a changed dataset and the blocks that read it', async () => {
    await call({
      action: 'patch',
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/datasets/revenue/0/value', value: 20 }],
    });
    const stale = await call({
      action: 'patch',
      baseRevision: 1,
      ops: [{ op: 'replace', path: '/blocks/@chart/title', value: 'FY26' }],
    });
    expect(stale).toMatchObject({
      code: 'DOC_CONFLICT',
      changedDatasets: ['revenue'],
      changedBlocks: ['chart', 'kpis'],
      overlap: ['chart'],
      next: { action: 'get', blocks: ['chart', 'kpis'] },
    });
  });

  it.each([
    ['/blocks/@sec/blocks/@kid/text'],
    ['/blocks/@sec/blocks/0/text'],
    ['/blocks/0/blocks/0/text'],
    ['/blocks/@sec'],
  ])('reports the overlap of a stale write to %s', async (path) => {
    await edit(1, 'Person.');
    const stale = await call({
      action: 'patch',
      baseRevision: 1,
      ops: [{ op: 'replace', path, value: 'Agent.' }],
    });
    expect(stale).toMatchObject({ code: 'DOC_CONFLICT', overlap: ['kid'] });
  });
});

describe('consent and refusals', () => {
  it('creates nothing when an export is refused', async () => {
    for (const extra of [
      { out: 'share/deep/report.html' },
      { out: 'share/deep/copy.yaml', revision: 9 },
      { out: 'share/deep/report.txt', confirm: true },
    ]) {
      expect((await call({ action: 'export', ...extra })).ok).toBe(false);
      expect(existsSync(join(root, 'share'))).toBe(false);
    }
  });

  const whole = {
    version: 1,
    meta: { title: 'Replaced' },
    blocks: [{ type: 'text', id: 'only', text: 'New.' }],
  };
  it.each([
    ['spec', { spec: whole }],
    ['a root operation', { ops: [{ op: 'replace', path: '', value: whole }] }],
    ['all blocks', { ops: [{ op: 'replace', path: '/blocks', value: whole.blocks }] }],
  ])('needs confirm to replace the document by %s', async (_, change) => {
    const request = { action: 'patch', baseRevision: 1, ...change };
    const refused = await call(request);
    expect(refused).toMatchObject({
      code: 'DOC_FORBIDDEN',
      next: { action: 'patch', baseRevision: 1, confirm: true },
    });
    expect(JSON.stringify(refused)).not.toContain('Replaced');
    expect((await call({ action: 'history' })).headRevision).toBe(1);
    expect(await call({ ...request, confirm: true })).toMatchObject({ ok: true });
  });
});

describe('the next command', () => {
  async function cli(args: string[]) {
    let stderr = '';
    const code = await run(['document', ...args], {
      stdout: () => {},
      stderr: (text) => {
        stderr += text;
      },
    });
    return { code, stderr };
  }

  /** What a shell hands `ak-render` when the printed line is pasted into it. */
  function pasted(stderr: string): string[] {
    const line = /^next: ak-render document ([^\n]+)$/mu.exec(stderr)?.[1] as string;
    return execFileSync('sh', ['-c', `printf '%s\\0' ${line}`], { encoding: 'utf8' })
      .split('\0')
      .slice(0, -1);
  }

  const ops = JSON.stringify([setText("It's here.")]);

  it.skipIf(process.platform === 'win32')('works after a conflict', async () => {
    await cli(['patch', 'my report.yaml', ops, '--base', '1', '--root', root]);
    const stale = await cli(['patch', 'my report.yaml', ops, '--base', '1', '--root', root]);
    const again = await cli(pasted(stale.stderr));
    expect(again.code, again.stderr).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('works after a consent refusal', async () => {
    const replace = JSON.stringify([{ op: 'replace', path: '/blocks', value: [] }]);
    for (const args of [
      ['export', 'my report.yaml', '--out', "o'k report.html"],
      ['patch', 'my report.yaml', replace, '--base', '1'],
    ]) {
      const refused = await cli([...args, '--root', root]);
      expect(refused.stderr).toContain('DOC_FORBIDDEN');
      const argv = pasted(refused.stderr);
      expect(argv).toContain('--confirm');
      expect(argv).toContain(root);
    }
  });
});
