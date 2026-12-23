/** Where hard links are refused, the output is still never there in part. */
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeOutput } from '../../src/canvas/io/write-file.js';

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    linkSync: () => {
      throw Object.assign(new Error('no links'), { code: 'EPERM' });
    },
    // A copy cut off half way, as a kill would leave it.
    copyFileSync: (_: string, to: string) => {
      real.writeFileSync(to, 'ne');
      throw new Error('killed');
    },
  };
});

let folder = '';
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('canvas output without hard links', () => {
  it('writes the whole file, and still replaces nothing without consent', () => {
    folder = fs.mkdtempSync(join(tmpdir(), 'canvas-write-'));
    const path = join(folder, 'a.json');
    expect(writeOutput(path, Buffer.from('new'), false)).toBeUndefined();
    expect(fs.readFileSync(path, 'utf8')).toBe('new');
    expect(writeOutput(path, Buffer.from('other'), false)).toBe('exists');
    expect(fs.readFileSync(path, 'utf8')).toBe('new');
    expect(fs.readdirSync(folder)).toEqual(['a.json']);
  });
});
