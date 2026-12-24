/**
 * What no export may replace: a history folder, any document of the root
 * however its name is spelled, and, for an HTML export, any existing YAML or
 * JSON file. Shared by both export commands.
 */

import { existsSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { FileDocumentStore } from './file-store.js';

function identity(path: string): string | undefined {
  try {
    const found = statSync(path, { bigint: true });
    return `${found.dev}:${found.ino}`;
  } catch {
    return undefined;
  }
}

/**
 * Why `target`, an absolute path with its links resolved, may not be written:
 * `history`, the path of the document it would replace, or `source` for a page
 * that would overwrite a YAML or JSON file, a document yet or not. Names are
 * compared without case, and the file itself by device and inode.
 */
export async function exportRefusal(
  store: FileDocumentStore,
  target: string,
  page: boolean,
): Promise<
  { history: true } | { document: string; missing: boolean } | { source: true } | undefined
> {
  if (target.split(sep).some((part) => part.toLowerCase() === '.ak-docs')) return { history: true };
  const mine = identity(target);
  const source = (await store.list()).find((item) => {
    // A copy that was only ever exported, and is gone, is in no one's way.
    if (item.spentCopy) return false;
    const path = join(store.root, item.path);
    return (
      path.toLowerCase() === target.toLowerCase() || (mine !== undefined && identity(path) === mine)
    );
  });
  if (source !== undefined) {
    return { document: source.path, missing: source.status === 'missing' };
  }
  return page && /\.(?:ya?ml|json)$/iu.test(target) && existsSync(target)
    ? { source: true }
    : undefined;
}
