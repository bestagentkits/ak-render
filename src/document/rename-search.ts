/**
 * Which new file a history without a file may have moved to, and the note kept
 * when none could be followed. Each new file is read once per search and parsed
 * only when its bytes are not ones already known, however many histories are
 * looking.
 */

import { lstatSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isPlainObject, type JsonValue } from '../json.js';
import { specHash } from '../spec/spec-hash.js';
import type { PreparedSpec } from './document-spec.js';
import { errnoOf, fileSha, statOf } from './file-store-fs.js';

const MAX_SPEC_BYTES = 32 * 1024 * 1024;
/** How much file text may have its parsed spec kept between searches. */
const KEPT_BYTES = 64 * 1024 * 1024;
const NOTES_FORMAT = 'ak-doc-unlinked/1';
const NAMES_SHOWN = 3;
/** Bounds on `unlinked.json`: notes, names in each, and bytes. */
const NOTES_KEPT = 50;
const NOTE_NAMES = 50;
const NOTES_BYTES = 64 * 1024;

/** What the newest revision of a history says about its file. */
export interface SearchHead {
  meta: { id: string; hash: string };
  fileSha256: string;
  spec: JsonValue;
}

interface Content {
  /** Equal for every spec that may hold the same document; none for other files. */
  signature?: string;
  spec?: JsonValue;
  hash?: string;
  bytes: number;
}

/** What file contents parsed to, kept by the hash of their bytes. */
export function createContentCache() {
  return { kept: new Map<string, Content>(), bytes: 0 };
}

export type ContentCache = ReturnType<typeof createContentCache>;

function withoutIds(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(withoutIds);
  if (!isPlainObject(value)) return value;
  const kept = Object.entries(value).filter(([key]) => key !== 'id');
  return Object.fromEntries(kept.map(([key, child]) => [key, withoutIds(child as JsonValue)]));
}

/** Equal for every spec that may hold the same document, block ids aside. */
export const signatureOf = (spec: JsonValue): string => specHash(withoutIds(spec));

export interface Judge<Head extends SearchHead> {
  parsed: (bytes: Buffer) => PreparedSpec;
  /** Whether `spec` holds what `head` does, block ids aside. */
  same: (head: Head, spec: JsonValue, hash: string) => boolean;
  /**
   * Whether this file may be parsed here: `never` for one that cannot hold a
   * document, `pending` for one somebody else has yet to check.
   */
  may: (path: string, bytes: Buffer) => 'parse' | 'never' | 'pending';
}

export function searchRenamed<Head extends SearchHead>(
  root: string,
  heads: ReadonlyMap<string, Head>,
  fresh: readonly string[],
  cache: ContentCache,
  judge: Judge<Head>,
) {
  /** Each history to the new files holding what it last saw, and back. */
  const matches = new Map<string, string[]>();
  const holders = new Map<string, string[]>();
  const unreadable: string[] = [];
  const pending: string[] = [];
  const folders = new Map<string, { path: string; head: Head; signature: string }[]>();
  for (const [path, head] of heads) {
    const known = cache.kept.get(head.fileSha256)?.signature;
    const signature = known ?? specHash(withoutIds(head.spec));
    const beside = folders.get(dirname(path)) ?? [];
    beside.push({ path, head, signature });
    folders.set(dirname(path), beside);
  }
  const seen = new Set<string>();
  const compared = new Map<string, boolean>();

  const contentOf = (sha: string, bytes: Buffer, needed?: ReadonlySet<string>): Content => {
    const kept = cache.kept.get(sha);
    const lacks = kept?.spec === undefined && needed?.has(kept?.signature as string) === true;
    if (kept !== undefined && !lacks) return kept;
    const found = judge.parsed(bytes);
    const content: Content = { bytes: 0 };
    if (found.spec !== undefined && found.hash !== undefined) {
      content.signature = specHash(withoutIds(found.spec));
      content.hash = found.hash;
      if (cache.bytes + bytes.length <= KEPT_BYTES || needed?.has(content.signature)) {
        content.spec = found.spec;
        content.bytes = bytes.length;
      }
    }
    cache.bytes += content.bytes - (kept?.bytes ?? 0);
    cache.kept.set(sha, content);
    return content;
  };

  for (const path of fresh) {
    const orphans = folders.get(dirname(path));
    if (orphans === undefined) continue;
    let bytes: Buffer;
    let size = 1;
    try {
      const file = join(root, path);
      const found = statOf(file);
      size = Number(found?.size ?? 0);
      if (found?.isFile() !== true || size > MAX_SPEC_BYTES) continue;
      bytes = readFileSync(file);
    } catch {
      // An empty file holds no document; any other may be the renamed one.
      if (size > 0) unreadable.push(path);
      continue;
    }
    const sha = fileSha(bytes);
    seen.add(sha);
    // Bytes a history last saw need no parsing: its own record says what they are.
    const exact = orphans.find((orphan) => orphan.head.fileSha256 === sha);
    let signature = exact?.signature;
    let spec = exact?.head.spec;
    let hash = exact?.head.meta.hash;
    if (exact === undefined) {
      const may = judge.may(path, bytes);
      if (may !== 'parse') {
        if (may === 'pending') pending.push(path);
        continue;
      }
      const wanted = new Set(orphans.map((orphan) => orphan.signature));
      ({ signature, spec, hash } = contentOf(sha, bytes, wanted));
    }
    if (signature === undefined) continue;
    for (const orphan of orphans) {
      if (orphan.head.fileSha256 !== sha) {
        if (orphan.signature !== signature || spec === undefined) continue;
        const pair = `${sha} ${orphan.head.meta.id}`;
        const equal = compared.get(pair) ?? judge.same(orphan.head, spec, hash as string);
        compared.set(pair, equal);
        if (!equal) continue;
      }
      matches.set(orphan.path, [...(matches.get(orphan.path) ?? []), path]);
      const holding = holders.get(path);
      if (holding === undefined) holders.set(path, [orphan.path]);
      else holding.push(orphan.path);
    }
  }
  for (const [sha, content] of cache.kept) {
    if (seen.has(sha)) continue;
    cache.bytes -= content.bytes;
    cache.kept.delete(sha);
  }
  return { matches, holders, unreadable, pending };
}

/**
 * Whether the unreadable file at `path` could be `orphan` renamed. A rename is
 * followed only within one folder, from YAML to JSON too.
 */
export function couldBe(path: string, orphan: string): boolean {
  return dirname(path) === dirname(orphan);
}

/** A few of `paths` by name, then how many more. */
export function named(paths: readonly string[]): string {
  const all = [...paths].sort();
  if (all.length > NAMES_SHOWN) {
    return `${all.slice(0, NAMES_SHOWN).join(', ')} and ${all.length - NAMES_SHOWN} more`;
  }
  const last = all.pop() as string;
  return all.length === 0 ? last : `${all.join(', ')} and ${last}`;
}

/** One history that was not followed, and every path its reason concerns. */
export interface Unlinked {
  why: string;
  missing: string;
  paths: string[];
  /** The reason may pass, so it is said but not kept. */
  passing?: boolean;
}

interface Note {
  why: string;
  /** File names whose absence the note is about, and those it is shown on. */
  missing: string[];
  paths: string[];
}

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

function storedNotes(text: string | undefined): Note[] {
  try {
    const value = JSON.parse(text ?? '') as { format?: unknown; notes?: unknown };
    if (value.format !== NOTES_FORMAT || !Array.isArray(value.notes)) return [];
    return value.notes.filter(
      (note): note is Note =>
        typeof note?.why === 'string' && isNames(note.missing) && isNames(note.paths),
    );
  } catch {
    return [];
  }
}

function attemptStat(path: string): 'folder' | 'other' {
  try {
    return lstatSync(path).isDirectory() ? 'folder' : 'other';
  } catch {
    return 'other';
  }
}

/**
 * The note of each path, from this search and from earlier ones: a file that
 * gets its own history after a rename was not followed must still say so. A
 * note lasts while one of the histories it is about is still without a file.
 */
export function keepNotes(
  store: {
    historyFolder: (directory: string) => string;
    write: (file: string, text: string) => void;
    writable: boolean;
  },
  files: readonly string[],
  histories: readonly string[],
  unlinked: readonly Unlinked[],
): Map<string, { text: string; files: string[] }> {
  const notes = new Map<string, { text: string; files: string[] }>();
  const there = new Set(files);
  const orphans = new Set(histories.filter((path) => !there.has(path)));
  const present = new Set([...files, ...histories]);
  for (const directory of new Set([...histories, ...files].map((path) => dirname(path)))) {
    const inside = (name: string) => (directory === '.' ? name : `${directory}/${name}`);
    const folder = store.historyFolder(directory);
    const file = join(folder, 'unlinked.json');
    // A link or a file in place of the history folder is not gone through.
    const real = attemptStat(folder);
    let before: string | undefined;
    // Set for something that is not a readable note file and may be replaced.
    let junk = false;
    try {
      if (real !== 'folder') throw Object.assign(new Error(folder), { code: 'ENOENT' });
      const found = lstatSync(file);
      if (found.isFile() && found.size <= NOTES_BYTES) before = readFileSync(file, 'utf8');
      else junk = true;
    } catch (error) {
      // A note that cannot be read is only a note; leave the file alone.
      if (errnoOf(error) !== 'ENOENT') before = undefined;
    }
    const fresh = new Map<string, { missing: Set<string>; paths: Set<string> }>();
    for (const item of unlinked) {
      if (item.passing || dirname(item.missing) !== directory) continue;
      const group = fresh.get(item.why) ?? { missing: new Set(), paths: new Set() };
      group.missing.add(basename(item.missing));
      for (const path of item.paths) group.paths.add(basename(path));
      fresh.set(item.why, group);
    }
    const replaced = new Set([...fresh.values()].flatMap((group) => [...group.paths]));
    const kept: Note[] = [...fresh].map(([why, group]) => ({
      why,
      missing: [...group.missing],
      paths: [...group.paths],
    }));
    for (const note of storedNotes(before)) {
      const missing = note.missing.filter((name) => orphans.has(inside(name)));
      const paths = note.paths.filter((name) => !replaced.has(name) && present.has(inside(name)));
      if (missing.length > 0 && paths.length > 0) kept.push({ why: note.why, missing, paths });
    }
    kept.splice(NOTES_KEPT);
    for (const note of kept) {
      note.missing = note.missing.slice(0, NOTE_NAMES);
      note.paths = note.paths.slice(0, NOTE_NAMES);
    }
    const passing = unlinked
      .filter((item) => item.passing && dirname(item.missing) === directory)
      .map((item) => ({
        why: item.why,
        missing: [basename(item.missing)],
        paths: item.paths.map((path) => basename(path)),
      }));
    for (const note of [...kept, ...passing]) {
      const text = `not linked to an earlier history: ${note.why}, so none was followed`;
      const files = note.paths.map(inside).filter((path) => there.has(path));
      for (const name of note.paths) notes.set(inside(name), { text, files });
    }
    const text = () => `${JSON.stringify({ format: NOTES_FORMAT, notes: kept })}\n`;
    let after = kept.length === 0 ? undefined : text();
    while (after !== undefined && Buffer.byteLength(after) > NOTES_BYTES) {
      kept.pop();
      after = kept.length === 0 ? undefined : text();
    }
    if (real !== 'folder' || !store.writable || (after === before && !junk)) continue;
    try {
      if (after === undefined) rmSync(file, { force: true });
      else store.write(file, after);
    } catch {
      // Kept notes are a courtesy; a later look writes them again.
    }
  }
  return notes;
}
