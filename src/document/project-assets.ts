/**
 * The files a deck draws from beside itself, and carrying them along when the
 * deck is copied or moved to another folder, so that its relative paths keep
 * resolving. A name is read the way whatever draws
 * the file reads it: a point cloud or model `src` as written, anything the page
 * loads itself as a URL. Only the types that reader accepts are copied. Files
 * are copied, never moved: other documents may use them. No link is followed,
 * nothing outside the folder is read or written, nothing in saved history or
 * version control is touched, and no file is ever written over. Node only.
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
import {
  BUFFER_TYPES,
  hasParentSegment,
  IMAGE_TYPES,
  MODEL_TYPES,
} from '../assets/model-assets.js';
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
/** Saved history and version control: no figure's file is read from or written there. */
const PRIVATE_DIRS = new Set(['.ak-docs', '.git', '.hg', '.svn', '.bzr', '.jj', '.vcs', '_darcs']);
/** What a picture or a player on the page can show, by the capability its prop asks for. */
const PAGE_TYPES = {
  images: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg'],
  media: ['.mp4', '.webm', '.mov', '.m4v', '.mp3', '.m4a', '.ogg', '.wav'],
} as const;

/** True when a folder or file on the way is private, however the file system would spell it. */
function isPrivate(path: string): boolean {
  return path.split('/').some((part) => {
    // Windows drops trailing dots and spaces, and may name `.git` by its short name.
    const name = part.toLowerCase().replace(/[. ]+$/u, '');
    return PRIVATE_DIRS.has(name) || /^git~\d+$/u.test(name);
  });
}

/** A drive letter reads like a URL scheme, but names a file. */
function namesFile(reference: string): boolean {
  return /^[a-z]:/iu.test(reference.trim()) || !isRemote(reference);
}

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

/** `path` when it is of a type whoever reads it accepts. */
function typed(path: string | undefined, types: readonly string[]): string | undefined {
  return path !== undefined && types.includes(extname(path).toLowerCase()) ? path : undefined;
}

/** A `src` the compiler opens itself: the name as written, of a type it reads. */
function compiled(reference: string, types: readonly string[]): Reference {
  return { reference, path: typed(within(reference), types) };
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
        if (node.type === 'point-cloud-3d' && typeof src === 'string' && namesFile(src)) {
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
            references.push({ reference, path: typed(fromUrl(reference), PAGE_TYPES[capability]) });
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
    const uris = [
      ...(json.buffers ?? []).map(({ uri }) => ({ uri, types: Object.keys(BUFFER_TYPES) })),
      ...(json.images ?? []).map(({ uri }) => ({ uri, types: Object.keys(IMAGE_TYPES) })),
    ];
    return uris.flatMap(({ uri, types }) => {
      if (typeof uri !== 'string' || uri.startsWith('data:') || !namesFile(uri)) return [];
      let name: string;
      try {
        name = decodeURIComponent(uri);
      } catch {
        return [{ reference: uri, path: undefined }];
      }
      return [{ reference: uri, path: typed(within(name, posix.dirname(model)), types) }];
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

/** As `deckFiles`, and which of the missing ones are private, so were not looked at. */
function collect(root: string, folder: string, spec: unknown) {
  const found = new Set<string>();
  const missing = new Set<string>();
  const barred = new Set<string>();
  const take = ({ reference, path }: Reference): string | undefined => {
    if (path !== undefined && isPrivate(posix.join(folder, path))) barred.add(path);
    else if (path !== undefined && standing(root, posix.join(folder, path)) === 'file') {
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
  return { found: [...found].sort(), missing: [...missing].sort(), barred: [...barred].sort() };
}

/** The files `spec`, a deck in `folder` (relative to `root`), draws from beside itself. */
export function deckFiles(root: string, folder: string, spec: unknown): DeckFiles {
  const { found, missing } = collect(root, folder, spec);
  return { found, missing };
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
  const { found, missing, barred } = collect(root, from, spec);
  const kept = barred[0] ?? found.find((path) => isPrivate(posix.join(to, path)));
  if (kept !== undefined) {
    throw new FileStoreError(
      'PATH_NOT_ALLOWED',
      `${kept} is in saved history or version control and cannot be copied; nothing was done`,
    );
  }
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
