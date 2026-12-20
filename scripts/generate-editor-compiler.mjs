#!/usr/bin/env node
/**
 * Write the editable page's compiler bundle to
 * `dist/editor/editor-compiler.bundle.js`, where `compileEditable` and the
 * CLI's `--editable` read it. Run by `pnpm build`.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEditorCompiler } from './editor-compiler-bundle.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'dist/editor/editor-compiler.bundle.js');
const code = await buildEditorCompiler();
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, code);
console.log(`wrote ${target} (${code.length} bytes)`);
