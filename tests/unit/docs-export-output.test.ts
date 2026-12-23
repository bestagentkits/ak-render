import { execFileSync, spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const call = async (args: string[]) => {
  let stderr = '';
  const code = await run(args, {
    stdout: () => {},
    stderr: (t) => {
      stderr += t;
    },
  });
  return { code, stderr };
};

describe.skipIf(process.platform === 'win32')('a document export into a pipe', () => {
  it('writes into it and leaves it a pipe', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ak-docs-pipe-'));
    made.push(root);
    writeFileSync(
      join(root, 'note.yaml'),
      'version: 1\nmeta:\n  title: Note\nblocks:\n  - type: text\n    id: a\n    text: Hello\n',
    );
    const pipe = join(root, 'out.html');
    const copy = join(root, 'copy.html');
    execFileSync('mkfifo', [pipe]);
    const reader = spawn('sh', ['-c', 'cat "$1" > "$2"', 'sh', pipe, copy]);
    const done = new Promise((resolve) => reader.on('close', resolve));
    try {
      const result = await call(['docs', 'export', 'note.yaml', '--root', root, '--out', pipe]);
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(lstatSync(pipe).isFIFO()).toBe(true);
      await done;
      expect(readFileSync(copy, 'utf8')).toContain('Hello');
    } finally {
      reader.kill();
    }
  });
});
