/** What the Docs Studio deck panel lists for a folder that cannot be written. */

import { execFileSync } from 'node:child_process';
import type * as NodeFs from 'node:fs';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { run } from '../../src/cli.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const denied = vi.hoisted(() => ({ folders: [] as string[] }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const { refuseEntries } = await import('./read-only-folder.js');
  return {
    ...fs,
    ...refuseEntries(fs, () => denied.folders),
    accessSync: (...args: Parameters<typeof fs.accessSync>) => {
      if (denied.folders.includes(String(args[0]))) {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      }
      return fs.accessSync(...args);
    },
  };
});

const deck = [
  'kind: deck',
  'version: 1',
  'meta: { title: Plan }',
  'slides:',
  '  - id: a',
  '    layout: title-content',
  '    objects: [{ id: a-title, type: text, slot: title, text: One }]',
  '',
].join('\n');

let root = '';
afterEach(() => {
  denied.folders = [];
  rmSync(root, { recursive: true, force: true });
});

describe('a deck in a folder that cannot be written', () => {
  it('is listed only commands that run there', async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'ak-deck-sealed-')));
    writeFileSync(join(root, 'talk.yaml'), deck);
    denied.folders = [root];
    const studio = await startDocsStudio({ root });
    try {
      const get = async (path: string) =>
        // biome-ignore lint/suspicious/noExplicitAny: replies are read loosely.
        (await (await fetch(new URL(path, studio.url))).json()) as any;
      const { documents } = await get('api/documents');
      const { commands } = await get(`api/document?id=${encodeURIComponent(documents[0].id)}`);
      expect(commands.length).toBeGreaterThan(0);
      for (const command of commands as string[]) {
        // Quoting differs by platform, so a real shell splits the words.
        const split = execFileSync('sh', ['-c', `printf '%s\\0' ${command}`], { encoding: 'utf8' });
        const words = split.split('\0').slice(0, -1);
        let err = '';
        const code = await run(words.slice(1), {
          stdout: () => {},
          stderr: (text) => {
            err += text;
          },
        });
        expect({ command, code, err }).toMatchObject({ code: 0 });
      }
      // An export would write here too, so the refusal names no command for it.
      let refused = '';
      await run(['docs', 'export', 'talk.yaml', '--out', join(root, 'x.html'), '--root', root], {
        stdout: () => {},
        stderr: (text) => {
          refused += text;
        },
      });
      expect(refused).toContain('cannot be written');
      expect(refused).not.toContain('`ak-render');
    } finally {
      await studio.close();
    }
  });
});
