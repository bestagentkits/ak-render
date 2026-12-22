import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const src = resolve(__dirname, '../../src');

describe('canvas layout boundary', () => {
  it('bundles for a browser with no Node built-ins and nothing from the page compiler', async () => {
    const result = await build({
      entryPoints: [join(src, 'canvas/layout/index.ts'), join(src, 'canvas/geometry/index.ts')],
      bundle: true,
      write: false,
      outdir: 'unused',
      platform: 'browser',
      format: 'esm',
      metafile: true,
      logLevel: 'silent',
    });
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.filter((path) => /render\/|compose|icons|theme/.test(path))).toEqual([]);
  });

  it('is not imported by the page compiler', () => {
    const importers = readdirSync(join(src, 'render'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => readFileSync(join(src, 'render', file), 'utf8').includes('/canvas/'));
    expect(importers).toEqual([]);
  });
});
