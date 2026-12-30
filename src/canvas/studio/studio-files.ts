/**
 * Reading and writing design files under one approved folder. Nothing outside
 * it is reachable: paths are relative, `..` is refused and a symlink that
 * leaves the folder is refused after it is resolved. A new file is created
 * exclusively, so saving under a name never replaces what is already there.
 */
import { isUtf8 } from 'node:buffer';
import {
  accessSync,
  closeSync,
  constants,
  type Dirent,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { replaceFile } from '../../internal/replace-file.js';
import { DESIGN_EXTENSION } from './model/protocol.js';

export class StudioFileError extends Error {
  constructor(
    readonly code:
      | 'PATH_REFUSED'
      | 'NOT_FOUND'
      | 'NO_FOLDER'
      | 'EXISTS'
      | 'TOO_LARGE'
      | 'READ_ONLY'
      | 'IO',
    message: string,
  ) {
    super(message);
  }
}

/** The writes, replaceable so that a failing disk can be tested. */
export interface StudioIo {
  /** Replace an existing file; `check` runs just before the rename. */
  replace(file: string, text: string, check: () => void): void;
  /** Write a file that must not exist yet. */
  create(file: string, text: string): void;
}

export const nodeIo: StudioIo = {
  replace: replaceFile,
  create(file, text) {
    const descriptor = openSync(file, 'wx', 0o644);
    let written = false;
    try {
      writeFileSync(descriptor, text, 'utf8');
      written = true;
    } finally {
      closeSync(descriptor);
      if (!written) rmSync(file, { force: true });
    }
  },
};

const LIST_LIMIT = 500;
const LIST_DEPTH = 4;

/** The system's error code, which names no path of this machine. */
export const reason = (error: unknown): string =>
  (error as NodeJS.ErrnoException).code ?? (error as Error).message;

const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);

/** The absolute path of `name` under `root`, which must already be a real path. */
export function confine(root: string, name: unknown): string {
  const refuse = (why: string) => new StudioFileError('PATH_REFUSED', why);
  if (typeof name !== 'string' || !name || name.length > 500 || name.includes('\0'))
    throw refuse('give a file name');
  if (!name.endsWith(DESIGN_EXTENSION))
    throw refuse(`a design file name ends with ${DESIGN_EXTENSION}`);
  const parts = name.split(/[\\/]/u);
  if (parts.some((part) => part === '..' || part === '' || part.startsWith('.')))
    throw refuse('the name must be a path inside the opened folder, without hidden parts');
  const path = resolve(root, ...parts);
  if (!inside(root, path)) throw refuse('the name leaves the opened folder');
  // The folder that would hold it, and the file itself, after following links.
  let parent: string;
  try {
    parent = realpathSync(dirname(path));
  } catch {
    throw new StudioFileError('NOT_FOUND', `the folder of ${name} does not exist`);
  }
  if (!inside(root, parent)) throw refuse('a linked folder leaves the opened folder');
  const full = join(parent, basename(path));
  try {
    if (!inside(root, realpathSync(full))) throw refuse('a link leaves the opened folder');
  } catch (error) {
    if (error instanceof StudioFileError) throw error;
    // It does not exist yet.
  }
  return full;
}

export function readDesignFile(path: string): string {
  return designText(readDesignBytes(path));
}

/** A design's bytes as text; one that is not UTF-8 is refused, never saved over. */
export function designText(bytes: Buffer): string {
  if (!isUtf8(bytes)) {
    throw new StudioFileError('IO', 'the file is not UTF-8 text; save it as UTF-8 and try again');
  }
  return bytes.toString('utf8');
}

export function readDesignBytes(path: string): Buffer {
  try {
    const stat = statSync(path);
    if (!stat.isFile()) throw new StudioFileError('NOT_FOUND', 'that is not a file');
    // Bytes are never fewer than characters, so this bounds the text too.
    if (stat.size > DESIGN_LIMITS.sourceLength)
      throw new StudioFileError('TOO_LARGE', 'the file is larger than a design can be');
    return readFileSync(path);
  } catch (error) {
    if (error instanceof StudioFileError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new StudioFileError('NOT_FOUND', 'the file is not there');
    throw new StudioFileError('IO', `the file cannot be read: ${reason(error)}`);
  }
}

/**
 * Refuse a file the person made read-only. A save renames a new file over the
 * old one, which the folder's permission allows whatever the file's own says,
 * and the mode bits also decide for an administrator.
 */
export function assertWritable(path: string): void {
  try {
    if ((statSync(path).mode & 0o222) !== 0) {
      accessSync(path, constants.W_OK);
      return;
    }
  } catch {
    // Not writable by this user either.
  }
  throw new StudioFileError('READ_ONLY', 'the file is read-only, so it was left as it was');
}

/** Design files under `root`, sorted. Hidden folders, packages and links are not walked. */
export function listDesignFiles(root: string): string[] {
  return searchDesignFiles(root).files;
}

/** The same list, and whether the limits of depth or number left any out. */
export function searchDesignFiles(root: string): { files: string[]; truncated: boolean } {
  const out: string[] = [];
  let truncated = false;
  const walk = (folder: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (depth < LIST_DEPTH) walk(path, depth + 1);
        else truncated = true;
      } else if (entry.isFile() && entry.name.endsWith(DESIGN_EXTENSION)) {
        if (out.length >= LIST_LIMIT) truncated = true;
        else out.push(relative(root, path).split(sep).join('/'));
      }
    }
  };
  walk(root, 0);
  return { files: out, truncated };
}
