/**
 * The tables of a TTF, OTF, WOFF or WOFF2 file. Fonts are untrusted: every
 * declared size is bounded before anything is decompressed.
 */

export const FONT_LIMITS = {
  /** Bytes of the font file. */
  fileBytes: 16 * 1024 * 1024,
  /** Bytes of all tables once decompressed. */
  tableBytes: 32 * 1024 * 1024,
  tables: 100,
  /** Code points a cmap may map. */
  codePoints: 200_000,
  /** Faces one design may load. */
  documentFaces: 64,
  /** Decompressed bytes all faces of one design may ask for. */
  documentBytes: 128 * 1024 * 1024,
} as const;

/** What is left of a budget shared by several fonts. */
export interface FontBudget {
  bytes: number;
}

/** Decompressors, injected so parsing stays free of Node built-ins. */
export interface FontDecompressors {
  /** zlib stream; must fail rather than produce more than `maxBytes`. */
  inflate(data: Uint8Array, maxBytes: number): Uint8Array;
  brotli(data: Uint8Array, maxBytes: number): Uint8Array;
}

export class FontError extends Error {
  override name = 'FontError';
}

export interface FontTables {
  get(tag: string): DataView | undefined;
  /** True for the WOFF2 `hmtx` transform, which has its own layout. */
  hmtxTransformed: boolean;
  /** True for the WOFF2 `glyf` transform. */
  glyfTransformed: boolean;
}

/** Charges a shared budget before anything of that size is decompressed. */
function charge(budget: FontBudget | undefined, bytes: number): void {
  if (!budget) return;
  if (bytes > budget.bytes) throw new FontError('the fonts exceed the total size budget');
  budget.bytes -= bytes;
}

export const view = (bytes: Uint8Array): DataView =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const tagAt = (bytes: Uint8Array, at: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + 4));

function slice(bytes: Uint8Array, offset: number, length: number): Uint8Array {
  if (offset + length > bytes.length) throw new FontError('a table runs past the end of the font');
  return bytes.subarray(offset, offset + length);
}

function checkCount(count: number): void {
  if (count === 0 || count > FONT_LIMITS.tables) throw new FontError('unreasonable table count');
}

function sfnt(bytes: Uint8Array, budget?: FontBudget): FontTables {
  charge(budget, bytes.length);
  const data = view(bytes);
  const count = data.getUint16(4);
  checkCount(count);
  const tables = new Map<string, DataView>();
  for (let i = 0; i < count; i += 1) {
    const at = 12 + i * 16;
    const table = slice(bytes, data.getUint32(at + 8), data.getUint32(at + 12));
    tables.set(tagAt(bytes, at), view(table));
  }
  return { get: (tag) => tables.get(tag), hmtxTransformed: false, glyfTransformed: false };
}

function woff(bytes: Uint8Array, decompress: FontDecompressors, budget?: FontBudget): FontTables {
  const data = view(bytes);
  const count = data.getUint16(12);
  checkCount(count);
  const tables = new Map<string, DataView>();
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    const at = 44 + i * 20;
    const stored = data.getUint32(at + 8);
    const length = data.getUint32(at + 12);
    total += length;
    if (total > FONT_LIMITS.tableBytes || stored > length)
      throw new FontError('tables are too large');
    charge(budget, length);
    const raw = slice(bytes, data.getUint32(at + 4), stored);
    const table = stored < length ? decompress.inflate(raw, length) : raw;
    if (table.length !== length) throw new FontError('a table does not match its declared size');
    tables.set(tagAt(bytes, at), view(table));
  }
  return { get: (tag) => tables.get(tag), hmtxTransformed: false, glyfTransformed: false };
}

/** WOFF2 known table tags, by index in the directory flags. */
const KNOWN = (
  'cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT ' +
  'EBLC gasp hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH ' +
  'CBDT CBLC COLR CPAL SVG_ sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar ' +
  'gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill'
)
  .split(' ')
  .map((tag) => tag.replace('_', ' '));

/** The table directory of a WOFF2, and where its compressed stream lies. */
export function woff2Directory(bytes: Uint8Array) {
  const data = view(bytes);
  if (tagAt(bytes, 4) === 'ttcf') throw new FontError('font collections are not supported');
  const count = data.getUint16(12);
  checkCount(count);
  const compressed = data.getUint32(20);
  let at = 48;
  const base128 = (): number => {
    let value = 0;
    for (let i = 0; i < 5; i += 1) {
      const byte = data.getUint8(at++);
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
    throw new FontError('malformed table length');
  };
  const entries: Array<{ tag: string; length: number; transformed: boolean }> = [];
  let total = 0;
  for (let i = 0; i < count; i += 1) {
    const flags = data.getUint8(at++);
    const index = flags & 0x3f;
    let tag = KNOWN[index];
    if (index === 63) {
      tag = tagAt(bytes, at);
      at += 4;
    }
    const version = flags >> 6;
    const original = base128();
    const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    const length = transformed ? base128() : original;
    total += length;
    if (total > FONT_LIMITS.tableBytes) throw new FontError('tables are too large');
    entries.push({ tag: tag as string, length, transformed });
  }
  return { entries, total, start: at, compressed };
}

function woff2(bytes: Uint8Array, decompress: FontDecompressors, budget?: FontBudget): FontTables {
  const { entries, total, start, compressed } = woff2Directory(bytes);
  charge(budget, total);
  const stream = decompress.brotli(slice(bytes, start, compressed), total);
  const tables = new Map<string, DataView>();
  let offset = 0;
  let hmtxTransformed = false;
  let glyfTransformed = false;
  for (const entry of entries) {
    tables.set(entry.tag, view(slice(stream, offset, entry.length)));
    if (entry.tag === 'hmtx') hmtxTransformed = entry.transformed;
    if (entry.tag === 'glyf') glyfTransformed = entry.transformed;
    offset += entry.length;
  }
  return { get: (tag) => tables.get(tag), hmtxTransformed, glyfTransformed };
}

export function readTables(
  bytes: Uint8Array,
  decompress: FontDecompressors,
  budget?: FontBudget,
): FontTables {
  if (bytes.length > FONT_LIMITS.fileBytes) throw new FontError('the font file is too large');
  if (bytes.length < 48) throw new FontError('the font file is truncated');
  const signature = view(bytes).getUint32(0);
  if (signature === 0x00010000 || signature === 0x4f54544f || signature === 0x74727565)
    return sfnt(bytes, budget);
  if (signature === 0x774f4646) return woff(bytes, decompress, budget);
  if (signature === 0x774f4632) return woff2(bytes, decompress, budget);
  throw new FontError('not a TTF, OTF, WOFF or WOFF2 font');
}
