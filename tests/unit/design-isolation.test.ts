import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';

const src = resolve(__dirname, '../../src');

/**
 * The folders that make up the canvas. They may import each other (the layout and
 * text engines read the design model); nothing else may import them, so ordinary
 * pages carry neither. A Studio entry point will need its own allowance here.
 */
const CANVAS_FOLDERS = new Set(['design', 'canvas']);

/** Static, side-effect, type-only, re-export and dynamic specifiers. */
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)(['"`])(\.[^'"`]*)\1/g;

/** Whether `file` (relative to src, with `/`) imports a canvas folder from outside them. */
function crossesBoundary(file: string, source: string): boolean {
  const inside = (path: string) => CANVAS_FOLDERS.has(path.split('/')[0] as string);
  if (inside(file)) return false;
  return [...source.matchAll(SPECIFIER)].some((match) =>
    inside(posix.join(posix.dirname(file), match[2] as string)),
  );
}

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

  it('is imported from outside only by the CLI and library entries, never by a page', () => {
    const importers = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .map((file) => file.replaceAll('\\', '/'))
      .filter((file) => crossesBoundary(file, readFileSync(join(src, file), 'utf8')));
    // The two entry points offer `canvas` commands and exports; nothing else may.
    // A pinned design frame is the one block that draws with the design model.
    expect(importers.sort()).toEqual([
      'blocks/canvas/canvas-frame.ts',
      'blocks/canvas/styles.ts',
      'cli.ts',
      'index.ts',
    ]);
  });

  it('refuses every kind of import from outside, matching whole folder names', () => {
    for (const source of [
      "import { x } from './design/index.js';",
      "import type { X } from './canvas/text/types.js';",
      "import './canvas/register.js';",
      "export * from './design/index.js';",
      "const m = await import('./canvas/index.js');",
      'const m = await import(\n  `./design/index.js`\n);',
      "import x from './design';",
    ])
      expect(crossesBoundary('index.ts', source), source).toBe(true);
    expect(crossesBoundary('design-x.ts', "import './design/a.js';")).toBe(true);
    expect(crossesBoundary('canvas-tools/a.ts', "import '../canvas/a.js';")).toBe(true);
    expect(crossesBoundary('render/a.ts', "export { x } from '../design/a.js';")).toBe(true);
    expect(crossesBoundary('canvas/text/a.ts', "import '../../design/types.js';")).toBe(false);
    expect(crossesBoundary('design/a.ts', "import '../canvas/a.js';")).toBe(false);
    expect(crossesBoundary('index.ts', "import './design-x.js';")).toBe(false);
    expect(crossesBoundary('index.ts', "import './canvassing/a.js';")).toBe(false);
    expect(crossesBoundary('render/a.ts', "import './design/a.js';")).toBe(false);
  });
});
