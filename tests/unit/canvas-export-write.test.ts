/** The write itself must not replace a file that appears after the check. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeOutput } from '../../src/canvas/io/write-file.js';

vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  // The check sees nothing, as if the file were created right after it.
  return { ...real, lstatSync: () => undefined };
});

let folder = '';
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('canvas output file', () => {
  it('is not replaced without consent, and no temporary file stays', () => {
    folder = mkdtempSync(join(tmpdir(), 'canvas-write-'));
    const path = join(folder, 'a.json');
    writeFileSync(path, 'mine');
    expect(writeOutput(path, Buffer.from('new'), false)).toBe('exists');
    expect(readFileSync(path, 'utf8')).toBe('mine');
    expect(readdirSync(folder)).toEqual(['a.json']);
  });
});
