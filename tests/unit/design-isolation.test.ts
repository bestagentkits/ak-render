import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const src = resolve(__dirname, '../../src');

describe('design module boundary', () => {
  it('bundles for a browser with no Node built-ins', async () => {
    const result = await build({
      entryPoints: [join(src, 'design/index.ts')],
      bundle: true,
      write: false,
      platform: 'browser',
      format: 'esm',
      metafile: true,
      logLevel: 'silent',
    });
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.filter((path) => /render\/|compose|icons|theme/.test(path))).toEqual([]);
  });

  it('is imported by nothing outside src/design, so ordinary pages carry none of it', () => {
    const importers = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.startsWith('design'))
      .filter((file) =>
        /from '[^']*\/design\/|import\('[^']*\/design\//.test(
          readFileSync(join(src, file), 'utf8'),
        ),
      )
      .map((file) => relative(src, join(src, file)));
    expect(importers).toEqual([]);
  });
});
