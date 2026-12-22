/**
 * What stops a file in the folder from validating. The document list asks for
 * every file on each refresh, so the answer is kept until the file changes.
 */

import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Diagnostic } from '../../diagnostics.js';
import { prepareDocumentSpec } from '../../document/document-spec.js';

export function createProblemCache(root: string): (path: string) => readonly Diagnostic[] {
  const known = new Map<string, { stamp: string; problems: readonly Diagnostic[] }>();
  return (path) => {
    try {
      const file = join(root, path);
      const { mtimeMs, size } = statSync(file);
      const stamp = `${mtimeMs}:${size}`;
      const cached = known.get(path);
      if (cached?.stamp === stamp) return cached.problems;
      const checked = prepareDocumentSpec(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
      const problems = checked.ok
        ? []
        : checked.diagnostics.filter((item) => item.severity === 'error');
      known.set(path, { stamp, problems });
      return problems;
    } catch {
      // Gone or unreadable since it was listed; the store reports that itself.
      return [];
    }
  };
}
