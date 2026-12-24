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

const OFFICE = 'application/vnd.openxmlformats-officedocument';
/** Parts an Office application finds by their specific type, not by extension. */
const TYPED = [
  [/^ppt\/presentation\.xml$/, `${OFFICE}.presentationml.presentation.main+xml`],
  [/^ppt\/slides\/[^/]+\.xml$/, `${OFFICE}.presentationml.slide+xml`],
  [/^ppt\/notesSlides\/[^/]+\.xml$/, `${OFFICE}.presentationml.notesSlide+xml`],
  [/^ppt\/charts\/[^/]+\.xml$/, `${OFFICE}.drawingml.chart+xml`],
];

/** Parts whose content type is not the one their kind needs. */
function mistyped(entries) {
  const types = entries.get('[Content_Types].xml')?.toString('utf8') ?? '';
  const overrides = new Map(
    (types.match(/<Override\b[^>]*>/g) ?? []).map((tag) => [
      attribute(tag, 'PartName'),
      attribute(tag, 'ContentType'),
    ]),
  );
  return [...entries.keys()].flatMap((name) => {
    const wanted = TYPED.find(([pattern]) => pattern.test(name))?.[1];
    return wanted && overrides.get(`/${name}`) !== wanted
      ? [`${name} is not declared as ${wanted.slice(OFFICE.length + 1)}`]
      : [];
  });
}

const relsOf = (name) => name.replace(/([^/]*)$/, '_rels/$1.rels');

/** The relationships of one part: id to type and the part or address it names. */
export function relationships(entries, part) {
  const base = part.slice(0, part.lastIndexOf('/') + 1);
  const xml = entries.get(relsOf(part))?.toString('utf8') ?? '';
  return new Map(
    (xml.match(/<Relationship\b[^>]*>/g) ?? []).map((tag) => {
      const target = attribute(tag, 'Target') ?? '';
      const external = attribute(tag, 'TargetMode') === 'External';
      const resolved = external
        ? target
        : decodeURIComponent(new URL(target, `file:///${base}`).pathname.slice(1));
      return [attribute(tag, 'Id'), { type: attribute(tag, 'Type') ?? '', target: resolved }];
    }),
  );
}

/** Every `r:` reference in a part must name a relationship of the right kind. */
function danglingReferences(entries) {
  return [...entries].flatMap(([name, data]) => {
    if (!name.endsWith('.xml')) return [];
    const rels = relationships(entries, name);
    return [
      ...data.toString('utf8').matchAll(/<([\w:]+)\b[^>]*?\sr:(id|embed|link)="([^"]*)"/g),
    ].flatMap(([, element, kind, id]) => {
      const found = rels.get(id);
      if (!found) return [`${name}: r:${kind}="${id}" has no relationship`];
      const wanted = kind === 'embed' ? 'image' : element === 'c:chart' ? 'chart' : undefined;
      return !wanted || found.type.endsWith(`/${wanted}`)
        ? []
        : [`${name}: r:${kind}="${id}" of ${element} does not lead to ${wanted}`];
    });
  });
}

/** What each kind of part must lead to: relationship type and how many. */
const RELATIONSHIPS = [
  [/^ppt\/presentation\.xml$/, { slideMaster: '1', theme: '1' }],
  [/^ppt\/slides\/[^/]+\.xml$/, { slideLayout: '1' }],
  [/^ppt\/slideLayouts\/[^/]+\.xml$/, { slideMaster: '1' }],
  [/^ppt\/slideMasters\/[^/]+\.xml$/, { theme: '1', slideLayout: '1+' }],
  [/^ppt\/notesSlides\/[^/]+\.xml$/, { notesMaster: '1', slide: '1' }],
  [/^ppt\/notesMasters\/[^/]+\.xml$/, { theme: '1' }],
];

/** Parts that lack a relationship an Office application needs to open them. */
export function missingRelationships(entries) {
  const notes = [...entries.keys()].some((name) => name.startsWith('ppt/notesSlides/'));
  return [...entries.keys()].flatMap((part) => {
    const rule = RELATIONSHIPS.find(([pattern]) => pattern.test(part))?.[1];
    if (!rule) return [];
    const wanted = part === 'ppt/presentation.xml' && notes ? { ...rule, notesMaster: '1' } : rule;
    const types = [...relationships(entries, part).values()].map((r) => r.type);
    return Object.entries(wanted).flatMap(([type, count]) => {
      const found = types.filter((t) => t.endsWith(`/${type}`)).length;
      const some = count === '1+';
      if (some ? found > 0 : found === 1) return [];
      return [`${part} has ${found} ${type} relationships, needs ${some ? 'at least 1' : '1'}`];
    });
  });
}

/**
 * The slide parts in the order PowerPoint shows them: the presentation's list,
 * each entry followed through its relationship. Part names say nothing.
 */
export function slideParts(entries) {
  const rels = relationships(entries, 'ppt/presentation.xml');
  const xml = entries.get('ppt/presentation.xml')?.toString('utf8') ?? '';
  return (xml.match(/<p:sldId\b[^>]*>/g) ?? []).map((tag) => {
    const id = attribute(tag, 'r:id');
    const target = rels.get(id)?.target;
    if (!target || !entries.has(target)) throw new Error(`slide list entry ${id} leads nowhere`);
    return target;
  });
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
  problems.push(...mistyped(entries), ...danglingReferences(entries));
  problems.push(...missingRelationships(entries));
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

const decode = (text) =>
  text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** A cached reference of a chart: the cells it names and the points it holds. */
function reference(series, element) {
  const xml = new RegExp(`<c:${element}>([\\s\\S]*?)</c:${element}>`).exec(series)?.[1] ?? '';
  const points = [...xml.matchAll(/<c:pt [^>]*>\s*<c:v>([^<]*)<\/c:v>/g)];
  return {
    cells: /<c:f>([^<]*)<\/c:f>/.exec(xml)?.[1],
    points: points.map(([, value]) => decode(value)),
  };
}

/** Name, categories and values of each series of a chart part, in series order. */
export function chartSeries(xml) {
  return [...xml.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)].map(([, series]) => {
    const name = reference(series, 'tx');
    const categories = reference(series, 'cat');
    const values = reference(series, 'val');
    return {
      nameCells: name.cells,
      name: name.points[0],
      categoryCells: categories.cells,
      categories: categories.points,
      valueCells: values.cells,
      values: values.points.map(Number),
    };
  });
}

/** Address to content of every cell of a worksheet with inline strings. */
export function sheetCells(xml) {
  return Object.fromEntries(
    [...xml.matchAll(/<c r="(\w+)"[^>]*?>([\s\S]*?)<\/c>/g)].map(([, address, body]) => {
      const number = /<v>([^<]*)<\/v>/.exec(body)?.[1];
      const text = /<t\b[^>]*>([^<]*)<\/t>/.exec(body)?.[1] ?? '';
      return [address, number === undefined ? decode(text) : Number(number)];
    }),
  );
}

/** The drawn elements of a slide, with their name, box and relationship. */
export function slideShapes(xml) {
  const found = xml.matchAll(/<p:(sp|cxnSp|pic|graphicFrame)>([\s\S]*?)<\/p:\1>/g);
  return [...found].map(([, tag, body]) => {
    const box = /<a:off x="(-?\d+)" y="(-?\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(body);
    const [x, y, w, h] = (box?.slice(1) ?? []).map(Number);
    const identity = /<p:cNvPr\b[^>]*>/.exec(body)?.[0] ?? '';
    return {
      tag,
      name: decode(attribute(identity, 'name') ?? ''),
      box: box ? { x, y, w, h } : undefined,
      reference: /\sr:(?:id|embed)="([^"]*)"/.exec(body)?.[1],
      hidden: /^(1|true)$/.test(attribute(identity, 'hidden') ?? '') || undefined,
    };
  });
}

/** The image data of a PNG: unchanged when only metadata is taken out. */
export function pixelData(bytes) {
  const buffer = Buffer.from(bytes);
  if (buffer.readUInt32BE(0) !== 0x89504e47) return buffer;
  const chunks = [];
  for (let at = 8; at + 8 <= buffer.length; at += 12 + buffer.readUInt32BE(at)) {
    if (buffer.toString('latin1', at + 4, at + 8) === 'IDAT') {
      chunks.push(buffer.subarray(at + 8, at + 8 + buffer.readUInt32BE(at)));
    }
  }
  return Buffer.concat(chunks);
}
