import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const files = (project: string) =>
  execFileSync(process.execPath, [tsc, '-p', project, '--noEmit', '--listFilesOnly'], {
    encoding: 'utf8',
  }).split('\n');

describe('the published build', () => {
  it('leaves the internal design model out, while the typecheck still covers it', () => {
    const inDesign = (file: string) => file.includes('/src/design/');
    expect(files('tsconfig.build.json').filter(inDesign)).toEqual([]);
    expect(files('tsconfig.json').some(inDesign)).toBe(true);
  }, 120_000);

  it('leaves the internal canvas engine out too', () => {
    const inCanvas = (file: string) =>
      file.includes('/src/canvas/') || file.endsWith('/src/graphemes.ts');
    expect(files('tsconfig.build.json').filter(inCanvas)).toEqual([]);
    expect(files('tsconfig.json').some(inCanvas)).toBe(true);
  }, 120_000);
});
