/**
 * `compileEditable`: an editable page that can save and export itself.
 *
 * It is `compile(spec, { editable: true })` plus the browser bundle of the
 * compiler (`scripts/editor-compiler-bundle.mjs`), carried inert by the page,
 * so Save, Save As and both exports rebuild the page from the current spec
 * offline with the same code as this compiler. The bundle is read from
 * `dist/editor/editor-compiler.bundle.js` (written by `pnpm build`) only when
 * this function runs, so importing the library costs nothing.
 */

import { readFileSync } from 'node:fs';
import { RenderError } from '../errors.js';
import { type CompileResult, compile, type RenderOptions } from '../render/render.js';

const CANDIDATES = [
  // Next to this module in the published package (dist/editor/).
  './editor-compiler.bundle.js',
  // From the source tree, after `pnpm build`.
  '../../dist/editor/editor-compiler.bundle.js',
];

let cached: string | undefined;

/** The compiler bundle an editable page carries, or undefined when it was not built. */
export function editorCompilerBundle(): string | undefined {
  if (cached !== undefined) return cached;
  for (const candidate of CANDIDATES) {
    try {
      cached = readFileSync(new URL(candidate, import.meta.url), 'utf8');
      return cached;
    } catch {
      // Try the next location.
    }
  }
  return undefined;
}

export type CompileEditableOptions = Omit<RenderOptions, 'editable' | 'editorRuntime'>;

/** Compile an editable page that carries its own compiler. */
export function compileEditable(
  spec: unknown,
  options: CompileEditableOptions = {},
): CompileResult {
  const editorCompiler = options.editorCompiler ?? editorCompilerBundle();
  if (editorCompiler === undefined) {
    throw new RenderError(
      'INTERNAL_ERROR',
      'the editor compiler bundle is missing; run pnpm build (it writes dist/editor/editor-compiler.bundle.js)',
    );
  }
  return compile(spec, { ...options, editable: true, editorCompiler });
}
