/** A ZIP writer that can lie, for hostile package fixtures. */
import { deflateRawSync } from 'node:zlib';
import { crc32 } from '../../src/canvas/io/zip.js';

export interface RawEntry {
  name: string;
  bytes: Uint8Array;
  deflate?: boolean;
  /** Values written in place of the true ones, to both headers unless said. */
  size?: number;
  crc?: number;
  flags?: number;
  method?: number;
  unixMode?: number;
  localName?: string;
  /** Where the directory says the local header is, instead of where it was put. */
  offset?: number;
}

export function rawZip(entries: RawEntry[], extra: { count?: number } = {}): Buffer {
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8');
    const data = entry.deflate ? deflateRawSync(entry.bytes) : Buffer.from(entry.bytes);
    const method = entry.method ?? (entry.deflate ? 8 : 0);
    const size = entry.size ?? entry.bytes.length;
    const crc = entry.crc ?? crc32(entry.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(((entry.unixMode ?? 0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(entry.offset ?? offset, 42);
    body.push(local, localName, data);
    directory.push(central, name);
    offset += 30 + localName.length + data.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(extra.count ?? entries.length, 8);
  end.writeUInt16LE(extra.count ?? entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, ...directory, end]);
}
