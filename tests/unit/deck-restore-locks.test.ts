/** A restore never goes past a deck lock without being told to, on any surface. */

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const deck = (title: string, locks = '') =>
  [
    'kind: deck',
    'version: 1',
    'meta: { title: Plan }',
    'slides:',
    '  - id: a',
    '    layout: title-content',
    `    objects: [{ id: a-title, type: text, slot: title, text: ${title}${locks} }]`,
    '',
  ].join('\n');

let root = '';
let file = '';
let first = '';

async function cli(...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await run(['docs', ...argv, '--root', root], {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}
const history = async () =>
  JSON.parse((await cli('history', 'talk.yaml', '--json')).stdout).revisions as { id: string }[];

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-deck-restore-')));
  file = join(root, 'talk.yaml');
  writeFileSync(file, deck('One'));
  first = (await history())[0]?.id as string;
  writeFileSync(file, deck('Two'));
  await history();
  writeFileSync(file, deck('Two', ', locks: [content, geometry]'));
  await history();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('restoring a deck past its locks', () => {
  it('is refused by the command line until --overwrite, naming the locks both times', async () => {
    const held = readFileSync(file, 'utf8');
    const refused = await cli('restore', 'talk.yaml', first, '--json');
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain('the content and geometry lock of \\"a-title\\"');
    expect(refused.stdout).toContain('--overwrite');
    expect(readFileSync(file, 'utf8')).toBe(held);

    const done = await cli('restore', 'talk.yaml', first, '--overwrite');
    expect(done.code).toBe(0);
    expect(done.stdout).toContain('overriding the content and geometry lock of "a-title"');
    expect(readFileSync(file, 'utf8')).toContain('One');
  });

  it('is asked about by Docs Studio before it writes', async () => {
    const head = (await history())[0]?.id as string;
    const held = readFileSync(file, 'utf8');
    const studio = await startDocsStudio({ root });
    try {
      const session = new URL(studio.url).pathname.split('/')[2] as string;
      const list = (await (await fetch(new URL('api/documents', studio.url))).json()) as {
        documents: { id: string; path: string }[];
      };
      const { id, path } = list.documents[0] as { id: string; path: string };
      const post = async (body: object) =>
        (await (
          await fetch(new URL('api/restore', studio.url), {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-ak-docs': session },
            body: JSON.stringify({ id, opened: path, revision: first, base: head, ...body }),
          })
        ).json()) as Record<string, unknown>;

      // Consent for an outside edit is not consent for a lock.
      expect(await post({ overwrite: true })).toMatchObject({
        status: 'locked',
        locks: [{ object: 'a-title', locks: ['content', 'geometry'] }],
      });
      expect(readFileSync(file, 'utf8')).toBe(held);
      expect(await post({ locks: true })).toMatchObject({ status: 'saved' });
      expect(readFileSync(file, 'utf8')).toContain('One');
    } finally {
      await studio.close();
    }
  });
});
