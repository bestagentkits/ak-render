/**
 * What no export may replace: a history folder and any document of the root,
 * however its name is spelled. Shared by both export commands.
 */

import { statSync } from 'node:fs';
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
 * `history`, or the path of the document it would replace. Names are compared
 * without case, and the file itself by device and inode.
 */
export async function exportRefusal(
  store: FileDocumentStore,
  target: string,
): Promise<{ history: true } | { document: string } | undefined> {
  if (target.split(sep).some((part) => part.toLowerCase() === '.ak-docs')) return { history: true };
  const mine = identity(target);
  const source = (await store.list()).find((item) => {
    const path = join(store.root, item.path);
    return (
      path.toLowerCase() === target.toLowerCase() || (mine !== undefined && identity(path) === mine)
    );
  });
  return source === undefined ? undefined : { document: source.path };
}
