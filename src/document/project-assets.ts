/**
 * The files a deck draws from beside itself, and carrying them along when the
 * deck is copied or moved to another folder, so that its relative paths keep
 * resolving. Files are copied, never moved: other documents may use them. No
 * link is followed, nothing outside the folder is read or written, and no file
 * is ever written over. Node only.
 */

import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { validateDeck } from '../deck/validate.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import { assetReferences } from '../spec/asset-references.js';
import { isLocalAssetReference } from '../spec/local-asset-references.js';
import { normalizeSpec } from '../spec/normalize.js';
import { FileStoreError } from './file-store-fs.js';

const MIB = 1024 * 1024;
const MOST_FILE_BYTES = 32 * MIB;
const MOST_BYTES = 128 * MIB;

/** A relative path that stays in its folder and names nothing hidden, or nothing. */
function beside(reference: string, from = ''): string | undefined {
  let path = reference.trim().replace(/[?#].*$/su, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape is taken as written.
  }
  if (path === '' || path.includes('\0') || /^(?:[\\/]|[a-z]:)/iu.test(path)) return undefined;
  const parts = path.replaceAll('\\', '/').split('/');
  if (parts.includes('..')) return undefined;
  const joined = posix.join(from, ...parts);
  return joined.split('/').some((part) => part.startsWith('.')) ? undefined : joined;
}

/** The kind of what stands at `path` under `root`; a link on the way is refused. */
function standing(root: string, path: string): 'file' | 'folder' | 'other' | 'none' {
  let at = root;
  let found: ReturnType<typeof lstatSync> | undefined;
  for (const part of path.split('/').filter((part) => part !== '' && part !== '.')) {
    at = join(at, part);
    try {
      found = lstatSync(at);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'none';
      throw new FileStoreError('PATH_NOT_ALLOWED', `${path} cannot be looked at`);
    }
    if (found.isSymbolicLink()) {
      throw new FileStoreError('PATH_NOT_ALLOWED', `${path} passes through a link`);
    }
  }
  if (found === undefined) return 'folder';
  return found.isFile() ? 'file' : found.isDirectory() ? 'folder' : 'other';
}

/** The relative files the widgets of every slide of `spec` name, hidden ones too. */
function referencesIn(spec: unknown): string[] {
  const deck = validateDeck(spec).deck;
  const references: string[] = [];
  for (const slide of deck?.slides ?? []) {
    for (const object of slide.objects ?? []) {
      if (object.type !== 'block') continue;
      const page = normalizeSpec({
        version: 1,
        meta: { title: 'assets' },
        ...(deck?.assets === undefined ? {} : { assets: deck.assets }),
        blocks: [object.block],
      });
      for (const node of page.ir?.nodes ?? []) {
        // A point cloud names its file in a plain string, which no URL prop lists.
        if (node.type === 'point-cloud-3d' && typeof node.props.src === 'string') {
          references.push(node.props.src);
        }
        const definition = DEFAULT_REGISTRY.byType.get(node.type);
        if (definition === undefined) continue;
        for (const asset of assetReferences(definition.props, node.props, node.path)) {
          if (asset.linkOnly !== true && isLocalAssetReference(asset.reference)) {
            references.push(asset.reference);
          }
        }
      }
    }
  }
  return references;
}

/** The buffers and images a `.gltf` file names, relative to the deck's folder. */
function partsOf(folder: string, model: string): string[] {
  if (!/\.gltf$/iu.test(model)) return [];
  try {
    const json = JSON.parse(readFileSync(join(folder, model), 'utf8')) as {
      buffers?: { uri?: unknown }[];
      images?: { uri?: unknown }[];
    };
    return [...(json.buffers ?? []), ...(json.images ?? [])].flatMap(({ uri }) => {
      if (typeof uri !== 'string' || !isLocalAssetReference(uri)) return [];
      return beside(uri, posix.dirname(model)) ?? [];
    });
  } catch {
    return [];
  }
}

export interface DeckFiles {
  /** Relative to the deck's folder. */
  found: string[];
  missing: string[];
}

/** The files `spec`, a deck in `folder` (relative to `root`), draws from beside itself. */
export function deckFiles(root: string, folder: string, spec: unknown): DeckFiles {
  const found = new Set<string>();
  const missing = new Set<string>();
  const take = (path: string): boolean => {
    const kind = standing(root, posix.join(folder, path));
    if (kind === 'file') found.add(path);
    else missing.add(path);
    return kind === 'file';
  };
  for (const reference of referencesIn(spec)) {
    const path = beside(reference);
    if (path === undefined || !take(path)) continue;
    for (const part of partsOf(join(root, folder), path)) take(part);
  }
  return { found: [...found].sort(), missing: [...missing].sort() };
}

export interface CarriedFiles {
  /** Relative to the new folder: written there now. */
  copied: string[];
  missing: string[];
  /** Removes what was copied, when the document could not follow. */
  undo(): void;
}

/**
 * Copy the files a deck needs from folder `from` to folder `to`, both relative
 * to `root`. Everything is checked before the first byte is written.
 */
export function carryDeckFiles(
  root: string,
  from: string,
  to: string,
  spec: unknown,
): CarriedFiles {
  const nothing: CarriedFiles = { copied: [], missing: [], undo: () => {} };
  if (posix.normalize(from) === posix.normalize(to)) return nothing;
  const { found, missing } = deckFiles(root, from, spec);
  const writes: { path: string; target: string; bytes: Buffer }[] = [];
  let total = 0;
  for (const path of found) {
    const source = join(root, from, path);
    const size = lstatSync(source).size;
    total += size;
    if (size > MOST_FILE_BYTES || total > MOST_BYTES) {
      throw new FileStoreError(
        'PATH_NOT_ALLOWED',
        `${path} is too large to copy; nothing was done`,
      );
    }
    const bytes = readFileSync(source);
    const target = posix.join(to, path);
    const there = standing(root, target);
    if (there === 'none') writes.push({ path, target, bytes });
    else if (there !== 'file' || !readFileSync(join(root, target)).equals(bytes)) {
      throw new FileStoreError(
        'ALREADY_EXISTS',
        `${target} is already there and differs; nothing was done`,
      );
    }
  }
  const written: string[] = [];
  const made: string[] = [];
  const undo = () => {
    for (const file of written.splice(0)) rmSync(file, { force: true });
    for (const folder of made.splice(0).reverse()) {
      try {
        rmdirSync(folder);
      } catch {
        // Something else is in it now, so it stays.
      }
    }
  };
  try {
    for (const { target, bytes } of writes) {
      let folder = root;
      for (const part of posix.dirname(target).split('/')) {
        if (part === '.') continue;
        folder = join(folder, part);
        try {
          mkdirSync(folder);
          made.push(folder);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
      }
      standing(root, dirname(target));
      const file = join(root, target);
      // Exclusive: a file or link that appeared meanwhile is not written over.
      const descriptor = openSync(file, 'wx', 0o644);
      written.push(file);
      try {
        writeFileSync(descriptor, bytes);
      } finally {
        closeSync(descriptor);
      }
    }
  } catch (error) {
    undo();
    throw error;
  }
  return { copied: writes.map((write) => write.path), missing, undo };
}
