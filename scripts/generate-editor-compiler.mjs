#!/usr/bin/env node
/**
 * Write the editable page's compiler bundle to
 * `dist/editor/editor-compiler.bundle.js`, where `compileEditable` and the
 * CLI's `--editable` read it, and the deck one beside the deck editor. Run by
 * `pnpm build`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCanvasEditor,
  buildDeckEditorCompiler,
  buildEditorCompiler,
} from './editor-compiler-bundle.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
for (const [name, build] of [
  ['dist/editor/editor-compiler.bundle.js', buildEditorCompiler],
  ['dist/canvas/offline/runtime.bundle.js', buildCanvasEditor],
  ['dist/deck/editor/deck-compiler.bundle.js', buildDeckEditorCompiler],
]) {
  const target = join(root, name);
  const code = await build();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, code);
  console.log(`wrote ${target} (${code.length} bytes)`);
}
