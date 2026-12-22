/**
 * The little of ZIP a canvas package needs.
 *
 * Writing stores entries uncompressed, sorted by name, with one fixed
 * timestamp, so equal content gives equal bytes. Reading also takes DEFLATE
 * (a package zipped again by another tool) and treats the file as hostile:
 * the whole central directory is checked, names and declared sizes included,
 * before any entry is inflated, and each inflation is capped at its declared
 * size.
 */
import { inflateRawSync } from 'node:zlib';
import { CanvasIoError } from './diagnostics.js';

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface ZipBounds {
  entries: number;
  totalBytes: number;
  /** The largest an entry of this name may be; undefined when the name is not allowed. */
  entryBytes(name: string): number | undefined;
  /** An entry a common zip tool adds; it is neither read nor extracted. */
  ignored(name: string, size: number): boolean;
  /** A file that is at the top of a whole archive; it finds a folder wrapped around one. */
  anchor?: string;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
/** 1980-01-01 00:00, the earliest DOS date. */
const DATE = 0x0021;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1)
    c = (CRC_TABLE[(c ^ (bytes[i] as number)) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Entry names are ASCII and already checked by the caller. */
export function writeZip(entries: readonly ZipEntry[]): Uint8Array {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, bytes } of sorted) {
    const encoded = Buffer.from(name, 'latin1');
    const crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(encoded.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(bytes.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(encoded.length, 28);
    central.writeUInt32LE(offset, 42);
    body.push(local, encoded, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    directory.push(central, encoded);
    offset += 30 + encoded.length + bytes.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...directory, end]);
}

interface Listed {
  /** The name the archive holds, with the folder around it if there is one. */
  stored: string;
  name: string;
  method: number;
  flags: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

const bad = (message: string, name = '$') => new CanvasIoError('PACKAGE_PARSE', name, message);
const unsafe = (message: string, name = '$') => new CanvasIoError('PACKAGE_UNSAFE', name, message);
const bounds = (message: string, name = '$') => new CanvasIoError('PACKAGE_BOUNDS', name, message);
const corrupt = (message: string, name: string) =>
  new CanvasIoError('PACKAGE_INTEGRITY', name, message);

/** A name from the file, quoted and cut for a message. */
const shown = (name: string) => JSON.stringify(name.length > 80 ? `${name.slice(0, 80)}...` : name);

function findEnd(data: Buffer): number {
  // The record is last, followed only by its comment of at most 65,535 bytes.
  const first = Math.max(0, data.length - 22 - 0xffff);
  for (let at = data.length - 22; at >= first; at -= 1)
    if (data.readUInt32LE(at) === END && at + 22 + data.readUInt16LE(at + 20) === data.length)
      return at;
  throw bad('not a zip file, or it is cut short');
}

function listEntries(data: Buffer, limits: ZipBounds): { listed: Listed[]; start: number } {
  if (data.length < 22) throw bad('not a zip file, or it is cut short');
  const end = findEnd(data);
  const count = data.readUInt16LE(end + 10);
  const size = data.readUInt32LE(end + 12);
  const start = data.readUInt32LE(end + 16);
  if (
    count === 0xffff ||
    size === 0xffffffff ||
    start === 0xffffffff ||
    (end >= 20 && data.readUInt32LE(end - 20) === ZIP64_LOCATOR)
  )
    throw unsafe('zip64 files are not accepted');
  if (data.readUInt16LE(end + 4) !== 0 || data.readUInt16LE(end + 6) !== 0)
    throw unsafe('multi-disk zip files are not accepted');
  if (data.readUInt16LE(end + 8) !== count) throw bad('the entry counts disagree');
  if (count > limits.entries) throw bounds(`more than ${limits.entries} entries`);
  if (start + size !== end) throw bad('the central directory is not where the file says');
  let prefix = '';
  if (limits.anchor !== undefined) {
    const present: string[] = [];
    for (let i = 0, at = start; i < count && at + 46 <= end; i += 1) {
      const nameLength = data.readUInt16LE(at + 28);
      const name = data.toString('utf8', at + 46, at + 46 + nameLength);
      if (!limits.ignored(name, data.readUInt32LE(at + 24))) present.push(name);
      at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    }
    prefix = wrapper(present, limits);
  }
  const listed: Listed[] = [];
  const names = new Set<string>();
  let total = 0;
  let at = start;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > end || data.readUInt32LE(at) !== CENTRAL)
      throw bad('the central directory is damaged');
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const packed = data.readUInt32LE(at + 20);
    const length = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    if (next > end) throw bad('the central directory is damaged');
    const stored = data.toString('utf8', at + 46, at + 46 + nameLength);
    // The folder's own entry, and anything beside it, is not an entry of the package.
    const name = stored.startsWith(prefix) ? stored.slice(prefix.length) : stored;
    const type = (data.readUInt32LE(at + 38) >>> 16) & 0o170000;
    const offset = data.readUInt32LE(at + 42);
    if (
      limits.ignored(stored, length) ||
      limits.ignored(name, length) ||
      (prefix !== '' && stored === prefix && length === 0)
    ) {
      at = next;
      continue;
    }
    // Bit 0 and bit 6 mark encryption, bit 13 a masked header.
    if (flags & 0x2041) throw unsafe(`${shown(name)} is encrypted`);
    if (type === 0o120000) throw unsafe(`${shown(name)} is a symbolic link`);
    if (type !== 0 && type !== 0o100000) throw unsafe(`${shown(name)} is not a regular file`);
    const folded = name.toLowerCase();
    if (names.has(folded)) throw unsafe(`two entries are named ${shown(name)}, letter case aside`);
    names.add(folded);
    const cap = limits.entryBytes(name);
    if (cap === undefined) throw unsafe(`unexpected entry ${shown(name)}`);
    if (method !== 0 && method !== 8) throw unsafe(`${shown(name)} uses compression ${method}`);
    if (packed === 0xffffffff || length === 0xffffffff || offset === 0xffffffff)
      throw unsafe('zip64 files are not accepted');
    if (length > cap) throw bounds(`${shown(name)} declares more than ${cap} bytes`);
    if (method === 0 && packed !== length) throw bad(`the sizes of ${shown(name)} disagree`);
    total += length;
    if (total > limits.totalBytes)
      throw bounds(`the entries declare more than ${limits.totalBytes} bytes`);
    listed.push({
      stored,
      name,
      method,
      flags,
      crc: data.readUInt32LE(at + 16),
      packed,
      size: length,
      offset,
    });
    at = next;
  }
  if (at !== end) throw bad('the central directory holds more than it counts');
  return { listed, start };
}

/**
 * The one folder, with its slash, that the whole archive is wrapped in, as a
 * file manager's compress action leaves it; empty when the anchor is at the top.
 */
function wrapper(names: string[], limits: ZipBounds): string {
  const { anchor } = limits;
  if (!anchor || names.includes(anchor)) return '';
  const inside = names.filter((name) => name.endsWith(`/${anchor}`));
  if (inside.length === 0) return '';
  const prefix = (inside[0] as string).slice(0, -anchor.length);
  const folder = prefix.slice(0, -1);
  if (
    /^\.{0,2}$/.test(folder) ||
    /[/\\:]/.test(folder) ||
    !names.every((name) => name.startsWith(prefix))
  )
    throw unsafe(
      `${anchor} is inside a folder that does not hold the whole zip; zip that one folder, or its contents, by themselves`,
    );
  return prefix;
}

/** Where an entry's data starts, its local header agreeing with the directory. */
function dataStart(data: Buffer, entry: Listed, directory: number): number {
  const { name, stored, offset } = entry;
  if (offset + 30 > directory || data.readUInt32LE(offset) !== LOCAL)
    throw bad(`${shown(name)} has no local header`);
  const nameLength = data.readUInt16LE(offset + 26);
  const start = offset + 30 + nameLength + data.readUInt16LE(offset + 28);
  if (start + entry.packed > directory) throw bad(`${shown(name)} is cut short`);
  if (data.toString('utf8', offset + 30, offset + 30 + nameLength) !== stored)
    throw unsafe(`${shown(name)} has another name in its local header`);
  // With bit 3 the sizes follow the data and the local header holds zeros.
  if (
    data.readUInt16LE(offset + 8) !== entry.method ||
    (!(entry.flags & 8) &&
      (data.readUInt32LE(offset + 18) !== entry.packed ||
        data.readUInt32LE(offset + 22) !== entry.size))
  )
    throw unsafe(`${shown(name)} has another size in its local header`);
  return start;
}

/** Every entry, by name. STORE entries are views of `source`, not copies. */
export function readZip(source: Uint8Array, limits: ZipBounds): Map<string, Uint8Array> {
  const data = Buffer.from(source.buffer, source.byteOffset, source.byteLength);
  const { listed, start } = listEntries(data, limits);
  const spans = listed
    .map((entry) => ({ entry, from: dataStart(data, entry, start) }))
    .sort((a, b) => a.entry.offset - b.entry.offset);
  // Entries that share bytes would let a small file expand many times over.
  let reached = 0;
  for (const { entry, from } of spans) {
    if (entry.offset < reached) throw unsafe(`${shown(entry.name)} overlaps another entry`);
    reached = from + entry.packed;
  }
  const out = new Map<string, Uint8Array>();
  for (const { entry, from } of spans) {
    let bytes: Uint8Array = data.subarray(from, from + entry.packed);
    if (entry.method === 8) {
      try {
        bytes = inflateRawSync(bytes, { maxOutputLength: Math.max(entry.size, 1) });
      } catch {
        throw corrupt(
          `${shown(entry.name)} does not inflate to its declared size`,
          entry.name.slice(0, 80),
        );
      }
    }
    if (bytes.length !== entry.size)
      throw corrupt(`${shown(entry.name)} is not the size it declares`, entry.name);
    if (crc32(bytes) !== entry.crc)
      throw corrupt(`${shown(entry.name)} fails its checksum`, entry.name);
    out.set(entry.name, bytes);
  }
  return out;
}
