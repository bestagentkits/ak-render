/**
 * The file-system side of the missing-local-asset warning (Node only).
 *
 * `createLocalAssetCheck(baseDir)` answers whether a local image or media
 * reference names a regular file relative to the spec's directory, the way a
 * page opened beside the spec resolves it. It only stats the path; it never
 * reads, copies or inlines the file, so the compiled bytes do not depend on it.
 *
 * This module touches the file system, so it must never be imported by the
 * Worker or the browser runtime.
 */

import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LocalAssetCheck } from '../spec/local-asset-references.js';

/** A check that resolves each reference against `baseDir`, ignoring any query or fragment. */
export function createLocalAssetCheck(baseDir: string): LocalAssetCheck {
  const root = resolve(baseDir);
  return (reference) => {
    const bare = reference.trim().replace(/[?#].*$/su, '');
    let decoded = bare;
    try {
      decoded = decodeURIComponent(bare);
    } catch {
      // A malformed escape is checked as written.
    }
    try {
      return statSync(resolve(root, decoded)).isFile();
    } catch {
      return false;
    }
  };
}
