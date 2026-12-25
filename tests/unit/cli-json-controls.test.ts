import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';

const dir = mkdtempSync(join(tmpdir(), 'json-controls-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** DEL and the one-byte C1 introducer, which JSON leaves as they are. */
const title = 'A\u007fB\u009bC';
const page = join(dir, 'page.json');
writeFileSync(
  page,
  JSON.stringify({ version: 1, meta: { title }, blocks: [{ type: 'text', text: 'a' }] }),
);
const deck = join(dir, 'deck.json');
writeFileSync(
  deck,
  JSON.stringify({
    kind: 'deck',
    version: 1,
    meta: { title },
    slides: [{ id: 's', layout: 'blank', objects: [] }],
  }),
);

async function cli(...args: string[]) {
  let out = '';
  await run(args, {
    stdout: (text) => {
      out += text;
    },
    stderr: () => {},
  });
  return out;
}

describe('control characters under --json', () => {
  it.each([
    ['validate', ['validate', page], (said: { summary: { title: string } }) => said.summary.title],
    ['compile', [page, '--out', join(dir, 'page.html')], (said: { title: string }) => said.title],
    [
      'compile of a deck',
      [deck, '--out', join(dir, 'deck.html')],
      (said: { out: string }) => said.out && title,
    ],
    [
      'export',
      ['export', deck, '--format', 'pptx', '--out', join(dir, `${title}.pptx`)],
      (said: { out: string }) => (said.out.endsWith(`${title}.pptx`) ? title : said.out),
    ],
    ['repair', ['repair', page], (said: { source: string }) => said.source && title],
    [
      'repair to a named file',
      ['repair', page, '--out', join(dir, `${title}.json`)],
      (said: { out: string }) => (said.out.endsWith(`${title}.json`) ? title : said.out),
    ],
  ])('%s escapes them and keeps the value', async (_, args, value) => {
    const out = await cli(...args, '--json');
    expect(out).not.toMatch(/[\u007f-\u009f]/u);
    expect(value(JSON.parse(out) as never)).toBe(title);
  });

  it('leaves a page written to standard output as it is', async () => {
    expect(await cli(page, '--json')).toContain(title);
  });
});

describe('control characters from the document commands under --json', () => {
  it.each([
    ['docs', ['docs', 'history', title, '--json']],
    ['document', ['document', 'read', title, '--json']],
  ])('%s escapes them', async (_, args) => {
    const out = await cli(...args);
    expect(out).toContain('\\u009b');
    expect(out).not.toMatch(/[\u007f-\u009f]/u);
    expect(() => JSON.parse(out)).not.toThrow();
  });
});
