/**
 * Patch a spec file in place, for the CLI and the local MCP server.
 *
 * The file stays canonical: the edit keeps its comments and layout
 * (`patchSpecText`), lands through a temporary file and a rename so an
 * interrupted write never leaves half a spec, and is refused when the file
 * changed between the read and the write. A patch that adds errors is not
 * written, so a broken edit never replaces a working page; a patch that fixes
 * some of a broken spec's errors is. Only a file that reads as a Page Spec is
 * edited, so the tool cannot be pointed at a package manifest or a CI config.
 */

import { readFileSync } from 'node:fs';
import { isDocumentShape } from '../document/document-kind.js';
import { replaceFile } from '../internal/replace-file.js';
import { readUtf8File } from '../internal/utf8-file.js';
import { parseSpec } from './parse.js';
import type { PatchOptions } from './patch.js';
import { type PatchTextResult, patchSpecText } from './patch-text.js';

export interface PatchFileOptions extends PatchOptions {
  /** Report what the patch would do without writing. */
  dryRun?: boolean;
  /** The text the ops were written against; any other is refused as a conflict. */
  expect?: string;
}

export interface PatchFileResult extends Omit<PatchTextResult, 'spec' | 'text'> {
  written: boolean;
}

const SPEC_FILE = /\.(?:ya?ml|json)$/iu;

/**
 * A Page Spec's or deck's shape. Unknown keys still pass, so a patch can fix a
 * misspelt one.
 */
export function isSpecText(text: string, file: string): boolean {
  let parsed: unknown;
  try {
    parsed = parseSpec(text, { source: file });
  } catch {
    // Unparsable text is reported by the patch itself and never written.
    return true;
  }
  return isDocumentShape(parsed);
}

export function patchSpecFile(
  file: string,
  ops: unknown,
  options: PatchFileOptions = {},
): PatchFileResult {
  if (!SPEC_FILE.test(file)) throw new TypeError('the spec file must end in .yaml, .yml or .json');
  const before = readUtf8File(file);
  if (!isSpecText(before, file)) throw new TypeError(`${file} is not a Page Spec or a deck`);
  const { dryRun = false, expect, ...patchOptions } = options;
  // The byte order mark some editors write is not part of the spec, and stays.
  const bom = before.startsWith('\uFEFF') ? '\uFEFF' : '';
  const {
    spec: _spec,
    text,
    ...result
  } = patchSpecText(before.slice(bom.length), ops, {
    source: file,
    ...patchOptions,
  });
  const conflict: PatchFileResult = {
    ...result,
    ok: false,
    written: false,
    diagnostics: [
      {
        code: 'SPEC_PATCH_CONFLICT',
        severity: 'error',
        message: `${file} changed while it was being patched; patch again`,
        path: '$',
      },
      ...result.diagnostics,
    ],
  };
  if (expect !== undefined && expect !== before) return conflict;
  const write =
    !dryRun && result.applied && result.changes.length > 0 && result.errors <= result.baseErrors;
  if (!write) return { ...result, written: false };

  const changed = new Error('changed');
  try {
    replaceFile(file, text.startsWith(bom) ? text : `${bom}${text}`, () => {
      if (readFileSync(file, 'utf8') !== before) throw changed;
    });
  } catch (error) {
    if (error !== changed) throw error;
    return conflict;
  }
  return { ...result, written: true };
}
