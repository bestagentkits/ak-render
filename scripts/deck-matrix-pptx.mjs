// A small, strict reader for an exported .pptx: it proves the package is intact
// and lets the matrix look inside it. It is no substitute for PowerPoint.
import { inflateRawSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Entry name to bytes. Throws on anything truncated, damaged or duplicated. */
export function unzip(input) {
  const buffer = Buffer.from(input);
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip: no end of central directory');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged central directory');
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const size = buffer.readUInt32LE(at + 20);
    const nameLength = buffer.readUInt16LE(at + 28);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`damaged header: ${name}`);
    const from = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(from, from + size);
    if (method !== 0 && method !== 8) throw new Error(`unknown compression: ${name}`);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    if (crc32(data) !== crc) throw new Error(`bad checksum: ${name}`);
    if (entries.has(name)) throw new Error(`duplicate entry: ${name}`);
    entries.set(name, data);
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return entries;
}

const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** Parts that `[Content_Types].xml` gives no type, by override or by extension. */
function untyped(entries) {
  const types = entries.get('[Content_Types].xml')?.toString('utf8') ?? '';
  const tags = (element) => types.match(new RegExp(`<${element}\\b[^>]*>`, 'g')) ?? [];
  const extensions = new Set(
    tags('Default').map((tag) => attribute(tag, 'Extension')?.toLowerCase()),
  );
  const overrides = new Set(tags('Override').map((tag) => attribute(tag, 'PartName')));
  return [...entries.keys()].filter(
    (name) =>
      name !== '[Content_Types].xml' &&
      !overrides.has(`/${name}`) &&
      !extensions.has(name.slice(name.lastIndexOf('.') + 1).toLowerCase()),
  );
}

const REQUIRED = ['[Content_Types].xml', '_rels/.rels', 'ppt/presentation.xml'];
const NESTED = /\.(xlsx|docx|pptx|zip)$/;

/**
 * Why the package is not intact; empty when it is. Whether its XML is well
 * formed is judged separately, by a real parser, over `xmlParts`.
 */
export function packageProblems(bytes) {
  let entries;
  try {
    entries = unzip(bytes);
  } catch (error) {
    return [error.message];
  }
  const problems = REQUIRED.filter((name) => !entries.has(name)).map((name) => `missing ${name}`);
  problems.push(...untyped(entries).map((name) => `no content type: ${name}`));
  // Every internal relationship must point at a part that exists.
  for (const [name, data] of entries) {
    if (!name.endsWith('.rels')) continue;
    const base = name.replace(/_rels\/[^/]*\.rels$/, '');
    for (const [tag] of data.toString('utf8').matchAll(/<Relationship\b[^>]*>/g)) {
      const target = /\bTarget="([^"]*)"/.exec(tag)?.[1];
      if (!target || /TargetMode="External"/.test(tag)) continue;
      const url = new URL(target, `file:///${base}`);
      const part = decodeURIComponent(url.pathname.slice(1));
      if (!entries.has(part)) problems.push(`${name} points at a missing part: ${part}`);
    }
  }
  return problems;
}

/** Every XML part as `[name, text]`, embedded workbooks included. */
export function xmlParts(bytes, prefix = '') {
  return [...unzip(bytes)].flatMap(([name, data]) => {
    if (NESTED.test(name)) return xmlParts(data, `${prefix}${name}!`);
    return /\.(xml|rels)$/.test(name) ? [[`${prefix}${name}`, data.toString('utf8')]] : [];
  });
}

/** All text of a package, embedded workbooks included, for leak searches. */
export function packageText(bytes) {
  let text = '';
  for (const [name, data] of unzip(bytes)) {
    text += `\n${name}\n`;
    text += NESTED.test(name) ? packageText(data) : data.toString('utf8');
  }
  return text;
}

/** Entries of one kind, in part-number order. */
export function parts(entries, pattern) {
  const number = (name) => Number(/(\d+)\.\w+$/.exec(name)?.[1] ?? 0);
  return [...entries.keys()]
    .filter((name) => pattern.test(name))
    .sort((a, b) => number(a) - number(b))
    .map((name) => entries.get(name).toString('utf8'));
}

/** Cached values of each series of a chart part, in series order. */
export function chartValues(xml) {
  return [...xml.matchAll(/<c:val>([\s\S]*?)<\/c:val>/g)].map(([, series]) =>
    [...series.matchAll(/<c:pt [^>]*>\s*<c:v>([^<]*)<\/c:v>/g)].map(([, value]) => Number(value)),
  );
}
