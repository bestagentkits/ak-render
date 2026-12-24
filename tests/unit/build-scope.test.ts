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

  it('compiles a pinned design frame with drawing code only, never the tools around it', async () => {
    const compiler = await sources('src/render/render.ts');
    expect(compiler).toContain('src/render/render.ts');
    expect(compiler).toContain('src/canvas/bridge/draw.ts');
    // Of the canvas and the design model only what draws a frame, so that the
    // Studio, libraries, commands and everything that reads or writes files
    // stay out, including files that do not exist yet.
    const drawing = [
      /^src\/canvas\/bridge\/(asset|bridge-error|decompress|detach|draw|drawn-only|font-faces|known-fields|reading-order|same-drawing|snapshot|stored-fonts)\.ts$/u,
      /^src\/canvas\/library\/references\.ts$/u,
      /^src\/canvas\/io\/(diagnostics|export-frame|export-svg|limits|unused-assets)\.ts$/u,
      /^src\/canvas\/(geometry|image|layout|render|vector)\//u,
      /^src\/canvas\/text\/(?!node-fonts)/u,
      /^src\/design\/commands\/(aspects|font-order|locks)\.ts$/u,
      /^src\/design\/[^/]+\.ts$/u,
    ];
    expect(
      compiler.filter(
        (file) => /^src\/(canvas|design)\//u.test(file) && !drawing.some((part) => part.test(file)),
      ),
    ).toEqual([]);
  }, 120_000);
});
