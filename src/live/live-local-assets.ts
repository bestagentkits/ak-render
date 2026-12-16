/**
 * The local live server's file reader (Node only): serves a session's local
 * image and media files from the MCP server's working directory to its own
 * preview frame (`live-media.ts` owns which paths and types qualify).
 *
 * Confinement is the same as the missing-asset check
 * (`createLocalAssetCheck`): a path must be a regular file inside the
 * directory, and a symlink is followed only while it stays inside. The real
 * path is checked again before opening. Nothing is copied or uploaded; the
 * bytes go only to the loopback viewer that asked for them.
 *
 * This module touches the file system, so the Worker never imports it.
 */

import { closeSync, createReadStream, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { createLocalAssetCheck } from '../assets/local-asset-check.js';
import { inside } from '../assets/model-assets.js';
import type { LiveAssetFile, LiveAssetReader } from './live-media.js';

const HEAD_BYTES = 512;

/** A reader confined to `baseDir`. */
export function createLiveAssetReader(baseDir: string): LiveAssetReader {
  const check = createLocalAssetCheck(baseDir);
  return async (path) => {
    if (check(path) !== 'found') return undefined;
    let real: string;
    let root: string;
    try {
      root = realpathSync(resolve(baseDir));
      real = realpathSync(resolve(root, path));
    } catch {
      return undefined;
    }
    if (!inside(root, real)) return undefined;
    let size: number;
    const head = new Uint8Array(HEAD_BYTES);
    let read = 0;
    try {
      const stats = statSync(real);
      if (!stats.isFile()) return undefined;
      size = stats.size;
      const fd = openSync(real, 'r');
      try {
        read = readSync(fd, head, 0, HEAD_BYTES, 0);
      } finally {
        closeSync(fd);
      }
    } catch {
      return undefined;
    }
    const file: LiveAssetFile = {
      size,
      head: head.slice(0, read),
      stream: (start, end) =>
        Readable.toWeb(createReadStream(real, { start, end })) as ReadableStream<Uint8Array>,
    };
    return file;
  };
}
