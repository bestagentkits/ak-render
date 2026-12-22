/** Copyright and licence strings from a font's `name` table (sfnt or WOFF2). */
import { readFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';

const WANTED = { 0: 'copyright', 13: 'licence', 14: 'licenceUrl' };

function names(table) {
  const count = table.readUInt16BE(2);
  const strings = table.readUInt16BE(4);
  const out = {};
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 12;
    const [platform, id, length, offset] = [0, 6, 8, 10].map((o) => table.readUInt16BE(at + o));
    const key = WANTED[id];
    if (!key || platform !== 3 || out[key]) continue;
    const text = Buffer.from(table.subarray(strings + offset, strings + offset + length)).swap16();
    out[key] = text.toString('utf16le').slice(0, 200);
  }
  return out;
}

function sfnt(data) {
  for (let i = 0; i < data.readUInt16BE(4); i += 1) {
    const at = 12 + i * 16;
    if (data.toString('latin1', at, at + 4) !== 'name') continue;
    const offset = data.readUInt32BE(at + 8);
    return names(data.subarray(offset, offset + data.readUInt32BE(at + 12)));
  }
  return {};
}

// Known-table indexes from the WOFF2 specification, as far as they matter here.
const NAME = 5;
const GLYF = 10;
const LOCA = 11;

function woff2(data) {
  let at = 48;
  const base128 = () => {
    let value = 0;
    let byte;
    do {
      byte = data[at++];
      value = value * 128 + (byte & 0x7f);
    } while (byte & 0x80);
    return value;
  };
  let offset = 0;
  let found;
  for (let i = 0; i < data.readUInt16BE(12); i += 1) {
    const flags = data[at++];
    const index = flags & 0x3f;
    if (index === 0x3f) at += 4;
    const original = base128();
    const version = flags >> 6;
    // glyf and loca are transformed at version 0, every other table is not.
    const transformed = index === GLYF || index === LOCA ? version === 0 : version !== 0;
    const length = transformed ? base128() : original;
    if (index === NAME) found = { offset, length };
    offset += length;
  }
  if (!found) return {};
  const tables = brotliDecompressSync(data.subarray(at, at + data.readUInt32BE(20)));
  return names(tables.subarray(found.offset, found.offset + found.length));
}

export function fontLicence(file) {
  const data = readFileSync(file);
  try {
    const out = data.toString('latin1', 0, 4) === 'wOF2' ? woff2(data) : sfnt(data);
    return Object.keys(out).length ? out : { licence: 'not stated in the file' };
  } catch (error) {
    return { licence: `not readable: ${String(error.message).slice(0, 80)}` };
  }
}
