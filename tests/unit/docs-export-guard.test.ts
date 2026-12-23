import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { createFileDocumentStore } from '../../src/index.js';
import { describeChanges } from '../../src/studio/docs/docs-actions.js';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-docs-guard-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function cli(...argv: string[]) {
  let stdout = '';
  const code = await run(['docs', ...argv, '--root', root, '--json'], {
    stdout: (text: string) => {
      stdout += text;
    },
    stderr: () => {},
  });
  return { exit: code, ...JSON.parse(stdout) };
}

const source =
  'version: 1\nmeta:\n  title: R\nblocks:\n  - type: text\n    id: a\n    text: Body\n';

describe('export', () => {
  it('never replaces a document or anything in its history, however it is named', async () => {
    writeFileSync(join(root, 'r.yaml'), source);
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub/s.yaml'), source);
    await cli('history', 'r.yaml');
    const record = join(
      root,
      '.ak-docs/r.yaml/revisions',
      readdirSync(join(root, '.ak-docs/r.yaml/revisions'))[0] as string,
    );
    const kept = readFileSync(record, 'utf8');
    symlinkSync(join(root, 'r.yaml'), join(root, 'alias.html'));
    linkSync(join(root, 'r.yaml'), join(root, 'hard.html'));
    symlinkSync(join(root, 'sub'), join(root, 'way'));
    for (const out of [
      'r.yaml',
      'R.YAML',
      'alias.html',
      'hard.html',
      'way/s.yaml',
      'sub/../r.yaml',
      '.ak-docs/r.yaml/x.html',
      '.AK-DOCS/x.html',
      record.slice(root.length + 1),
    ]) {
      const result = await cli('export', 'r.yaml', '--out', `${root}/${out}`);
      expect([out, result.ok, result.code]).toEqual([out, false, 'PATH_NOT_ALLOWED']);
    }
    expect(readFileSync(join(root, 'r.yaml'), 'utf8')).toBe(source);
    expect(readFileSync(join(root, 'sub/s.yaml'), 'utf8')).toBe(source);
    expect(readFileSync(record, 'utf8')).toBe(kept);
    expect(await cli('export', 'r.yaml', '--out', join(root, 'ok.html'))).toMatchObject({
      ok: true,
    });
  });
});

describe('recover', () => {
  it('is an explicit command', async () => {
    const store = createFileDocumentStore({ root });
    const made = await store.create({ path: 'r.yaml', spec: source, actor: { kind: 'person' } });
    if (!made.ok) throw new Error(made.message);
    const revisions = join(root, '.ak-docs/r.yaml/revisions');
    writeFileSync(join(revisions, readdirSync(revisions)[0] as string), '{');
    expect(await cli('recover', 'r.yaml')).toMatchObject({ ok: true, exit: 0 });
    expect(await cli('recover', 'r.yaml')).toMatchObject({ ok: false });
  });
});

describe('changes as a person reads them', () => {
  it('quotes the text of each changed block', () => {
    const spec = (text: string) => ({ version: 1, blocks: [{ type: 'text', id: 'a', text }] });
    expect(describeChanges(spec('Before'), spec('After the edit')).blocks[0]).toMatchObject({
      kind: 'changed',
      excerpt: 'After the edit',
    });
  });
});
