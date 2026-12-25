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

/** Statements that import or re-export only types, which load nothing. */
const TYPES_ONLY = /\b(?:import|export)\s+type\s[^;'"`]*\bfrom\s*(['"`])[^'"`]*\1/g;

/** Whether `file` loads the `canvas` MCP tool, by any kind of import. */
function loadsCanvasTool(file: string, source: string): boolean {
  return [...source.replace(TYPES_ONLY, '').matchAll(SPECIFIER)].some(
    (match) =>
      posix.join(posix.dirname(file), match[2] as string).replace(/\.[jt]s$/, '') ===
      'mcp/mcp-canvas-tool',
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

  const sources = () =>
    readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .map((file) => file.replaceAll('\\', '/'))
      .map((file) => [file, readFileSync(join(src, file), 'utf8')] as const);

  it('is imported from outside only by the entries that offer it, never by a page', () => {
    const importers = sources()
      .filter(([file, source]) => crossesBoundary(file, source))
      .map(([file]) => file);
    // The CLI and library offer `canvas` commands and exports, the local MCP
    // server the `canvas` tool; a pinned design frame draws with the design
    // model, through one module. Nothing else may.
    expect(importers.sort()).toEqual([
      'blocks/canvas/drawing.ts',
      'cli.ts',
      'index.ts',
      'mcp/mcp-canvas-tool.ts',
    ]);
  });

  it('keeps the canvas tool to the local MCP server', () => {
    const importers = sources()
      .filter(([file, source]) => loadsCanvasTool(file, source))
      .map(([file]) => file);
    expect(importers).toEqual(['mcp/mcp-stdio-transport.ts']);
  });

  it('sees every kind of import of the canvas tool', () => {
    for (const source of [
      "import { x } from './mcp-canvas-tool.js';",
      "import './mcp-canvas-tool.js';",
      "export { x } from './mcp-canvas-tool.js';",
      "export * from './mcp-canvas-tool.js';",
      "const m = await import('./mcp-canvas-tool.js');",
      'const m = await import(\n  `./mcp-canvas-tool.js`\n);',
      "import type { A } from './a.js';\nexport * from './mcp-canvas-tool.js';",
    ])
      expect(loadsCanvasTool('mcp/mcp-http-transport.ts', source), source).toBe(true);
    expect(loadsCanvasTool('index.ts', "export * from './mcp/mcp-canvas-tool.js';")).toBe(true);
    for (const source of [
      "import type { X } from './mcp-canvas-tool.js';",
      "export type { X } from './mcp-canvas-tool.js';",
      "import { x } from './mcp-canvas-tools-list.js';",
    ])
      expect(loadsCanvasTool('mcp/mcp-local-tools.ts', source), source).toBe(false);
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
