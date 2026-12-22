import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const files = (project: string) =>
  execFileSync(process.execPath, [tsc, '-p', project, '--noEmit', '--listFilesOnly'], {
    encoding: 'utf8',
  }).split('\n');

/** Every source file an entry point pulls in at run time. */
const sources = async (entry: string) =>
  Object.keys(
    (
      await build({
        entryPoints: [entry],
        bundle: true,
        write: false,
        metafile: true,
        platform: 'node',
        format: 'esm',
        packages: 'external',
        logLevel: 'silent',
      })
    ).metafile.inputs,
  );

describe('the published build', () => {
  it('ships the design model and the canvas engine, and the studio client only as a string', () => {
    const built = files('tsconfig.build.json');
    for (const part of ['/src/design/', '/src/canvas/studio/studio-server.ts'])
      expect(
        built.some((file) => file.includes(part)),
        part,
      ).toBe(true);
    expect(built.filter((file) => file.includes('/src/canvas/studio/client/'))).toEqual([]);
    expect(files('tsconfig.json').some((file) => file.includes('/studio/client/'))).toBe(true);
  }, 120_000);

  it('keeps canvas, design and editor code out of what compiles a page', async () => {
    const compiler = await sources('src/render/render.ts');
    expect(compiler).toContain('src/render/render.ts');
    expect(compiler.filter((file) => /^src\/(canvas|design)\//u.test(file))).toEqual([]);
  }, 120_000);
});
