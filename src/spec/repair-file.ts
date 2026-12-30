/**
 * Repair a spec file in place, for the local MCP server.
 *
 * The fixes are spliced into the file's own text, which keeps comments and
 * layout; a file they cannot be spliced into is left alone. The edit lands
 * through a temporary file and a rename, and is refused when the file changed
 * between the read and the write. Only a file that reads as a Page Spec is
 * touched, and `repair` itself never adds an error.
 */

import { readFileSync } from 'node:fs';
import { replaceFile } from '../internal/replace-file.js';
import { readUtf8File } from '../internal/utf8-file.js';
import { isPlainObject } from '../json.js';
import { parseSpec } from './parse.js';
import { isSpecText } from './patch-file.js';
import { type RepairResult, repair } from './repair.js';

export interface RepairFileResult extends Omit<RepairResult, 'spec' | 'text'> {
  written: boolean;
}

/** A patchable spec, or a page that has not declared its `version` yet. */
function isRepairable(text: string, file: string): boolean {
  if (isSpecText(text, file)) return true;
  const parsed: unknown = parseSpec(text, { source: file });
  return isPlainObject(parsed) && isPlainObject(parsed.meta) && Array.isArray(parsed.blocks);
}

export function repairSpecFile(file: string): RepairFileResult {
  const before = readUtf8File(file);
  if (!isRepairable(before, file)) throw new TypeError(`${file} is not a Page Spec`);
  const format = /\.json$/iu.test(file) ? 'json' : 'yaml';
  const {
    spec: _spec,
    text,
    ...report
  } = repair(before, {
    source: file,
    format,
    inPlace: true,
  });
  if (text === undefined) return { ...report, written: false };
  replaceFile(file, text, () => {
    if (readFileSync(file, 'utf8') !== before) {
      throw new TypeError(`${file} changed while it was being repaired; repair again`);
    }
  });
  return { ...report, written: true };
}
