/**
 * Entry of the compiler bundle an editable page carries
 * (`scripts/generate-editor-compiler.mjs`). It exposes `compile` on
 * `globalThis.akRenderCompiler`, so Save and both exports rebuild the page
 * from the current spec offline, with the same code as the CLI, and
 * `themeCatalog`, which adds the presets the page carries (`themes` in
 * `#ak-edit-document`: theme files, user and project presets, as typed data)
 * to the built-in ones, each validated like a preset file.
 */

import { compile } from '../render/render.js';
import {
  builtinThemeCatalog,
  parsePresetDocument,
  type ThemeCatalog,
} from '../theme/theme-catalog.js';

function themeCatalog(presets: unknown): ThemeCatalog {
  const catalog = builtinThemeCatalog();
  if (!Array.isArray(presets)) return catalog;
  for (const preset of presets) {
    const entry = parsePresetDocument(preset, { origin: 'file' });
    catalog.entries[entry.name] = entry;
    catalog.sources.push({ name: entry.name, origin: entry.origin });
  }
  return catalog;
}

Object.defineProperty(globalThis, 'akRenderCompiler', {
  value: Object.freeze({ compile, themeCatalog }),
  configurable: false,
});
