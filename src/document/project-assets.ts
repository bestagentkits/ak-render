/**
 * The files a deck draws from beside itself, and carrying them along when the
 * deck is copied or moved to another folder, so that its relative paths keep
 * resolving. A name is read the way whatever draws
 * the file reads it: a point cloud or model `src` as written, anything the page
 * loads itself as a URL. Files are copied, never moved: other documents may use them. No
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
import { dirname, extname, join, posix } from 'node:path';
import { hasParentSegment, MODEL_TYPES } from '../assets/model-assets.js';
import { POINT_CLOUD_EXTENSIONS } from '../assets/point-cloud-assets.js';
import { validateDeck } from '../deck/validate.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import { assetReferences } from '../spec/asset-references.js';
import { isLocalAssetReference } from '../spec/local-asset-references.js';
import { isRemote } from '../spec/network-policy.js';
import { normalizeSpec } from '../spec/normalize.js';
import { FileStoreError } from './file-store-fs.js';

const MIB = 1024 * 1024;
const MOST_FILE_BYTES = 32 * MIB;
const MOST_BYTES = 128 * MIB;
/** Where saved history lives; nothing of it is copied as a figure's file. */
const HISTORY_DIR = '.ak-docs';

/** `path` as it stands under the folder, or nothing when it would leave it. */
function within(path: string, from = ''): string | undefined {
  if (path === '' || path.includes('\0') || /^(?:[\\/]|[a-z]:)/iu.test(path)) return undefined;
  if (hasParentSegment(path)) return undefined;
  const joined = posix.join(from, path.replaceAll('\\', '/')).replace(/\/$/u, '');
  return joined === '.' ? undefined : joined;
}

/** A URL the page loads from beside itself: no query or fragment, escapes read. */
function fromUrl(reference: string): string | undefined {
  let path = reference.trim().replace(/[?#].*$/su, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape is taken as written.
  }
  return within(path);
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
      const { code } = error as NodeJS.ErrnoException;
      if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'ENAMETOOLONG') return 'none';
      throw new FileStoreError('PATH_NOT_ALLOWED', `${path} cannot be looked at`);
    }
    if (found.isSymbolicLink()) {
      throw new FileStoreError('PATH_NOT_ALLOWED', `${path} passes through a link`);
    }
  }
  if (found === undefined) return 'folder';
  return found.isFile() ? 'file' : found.isDirectory() ? 'folder' : 'other';
}

interface Reference {
  reference: string;
  /** The path inside the deck's folder, or nothing when no file there is meant. */
  path: string | undefined;
}

/** A `src` the compiler opens itself: the name as written, of a type it reads. */
function compiled(reference: string, types: readonly string[]): Reference {
  const typed = types.includes(extname(reference).toLowerCase());
  return { reference, path: typed ? within(reference) : undefined };
}

/** The files the widgets of every slide of `spec` name, hidden ones too. */
function referencesIn(spec: unknown): Reference[] {
  const deck = validateDeck(spec).deck;
  const references: Reference[] = [];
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
        const src = node.props.src;
        if (node.type === 'point-cloud-3d' && typeof src === 'string' && !isRemote(src)) {
          references.push(compiled(src, POINT_CLOUD_EXTENSIONS));
        }
        const definition = DEFAULT_REGISTRY.byType.get(node.type);
        if (definition === undefined) continue;
        for (const asset of assetReferences(definition.props, node.props, node.path)) {
          const { reference, capability, linkOnly } = asset;
          if (capability === 'models') {
            if (!isRemote(reference)) {
              references.push(compiled(reference, Object.keys(MODEL_TYPES)));
            }
          } else if (linkOnly !== true && isLocalAssetReference(reference)) {
            references.push({ reference, path: fromUrl(reference) });
          }
        }
      }
    }
  }
  return references;
}

/** The buffers and images a `.gltf` file names, beside it. */
function partsOf(folder: string, model: string): Reference[] {
  if (!/\.gltf$/iu.test(model)) return [];
  try {
    const json = JSON.parse(readFileSync(join(folder, model), 'utf8')) as {
      buffers?: { uri?: unknown }[];
      images?: { uri?: unknown }[];
    };
    return [...(json.buffers ?? []), ...(json.images ?? [])].flatMap(({ uri }) => {
      if (typeof uri !== 'string' || uri.startsWith('data:') || isRemote(uri)) return [];
      let name: string;
      try {
        name = decodeURIComponent(uri);
      } catch {
        return [{ reference: uri, path: undefined }];
      }
      return [{ reference: uri, path: within(name, posix.dirname(model)) }];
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
  const take = ({ reference, path }: Reference): string | undefined => {
    if (path !== undefined && standing(root, posix.join(folder, path)) === 'file') {
      found.add(path);
      return path;
    }
    missing.add(path ?? reference);
    return undefined;
  };
  for (const reference of referencesIn(spec)) {
    const path = take(reference);
    if (path === undefined) continue;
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
  if (posix.normalize(from) === posix.normalize(to)) {
    // Nothing to copy, so a file that cannot be looked at does not stop the copy.
    let missing: string[] = [];
    try {
      missing = deckFiles(root, from, spec).missing;
    } catch {}
    return { copied: [], missing, undo: () => {} };
  }
  const { found, missing } = deckFiles(root, from, spec);
  const writes: { path: string; target: string; bytes: Buffer }[] = [];
  let total = 0;
  for (const path of found) {
    if (path.split('/').some((part) => part.toLowerCase() === HISTORY_DIR)) {
      throw new FileStoreError(
        'PATH_NOT_ALLOWED',
        `${path} is in the saved history and cannot be copied; nothing was done`,
      );
    }
    const source = join(root, from, path);
    const size = lstatSync(source).size;
    total += size;
    if (size > MOST_FILE_BYTES || total > MOST_BYTES) {
      throw new FileStoreError(
        'PATH_NOT_ALLOWED',
        `${path} is too large to copy; nothing was done`,
      );
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(source);
    } catch {
      throw new FileStoreError('PATH_NOT_ALLOWED', `${path} cannot be read; nothing was done`);
    }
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
