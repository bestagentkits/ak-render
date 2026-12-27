// An allowlist for classic, single-revision PDFs. It never opens a document
// in a viewer. Unsupported syntax, additional objects and active dictionaries
// all abort the import before the first design command.
import { inflateSync } from 'node:zlib';
import { requireInput as check } from './geometry.mjs';

export const PDF_BYTES = 2 * 1024 * 1024;
const EXPANDED = 4 * 1024 * 1024;
const integer = (n) => Number.isSafeInteger(n) && n >= 0;
const ws = (ch) => ch === '\0' || /[\t\n\f\r ]/u.test(ch);
class Ref {
  constructor(id) {
    this.id = id;
  }
}
export class Literal {
  constructor(text) {
    this.text = text;
  }
}

export function dictionary(obj, names) {
  check(
    obj && typeof obj === 'object' && Object.getPrototypeOf(obj) === null,
    'PDF dictionary required',
  );
  for (const key of Object.keys(obj)) check(names.includes(key), `Unsupported PDF key /${key}`);
  return obj;
}

export class Tokens {
  constructor(text) {
    this.text = text;
    this.pos = 0;
    this.count = 0;
  }
  gap() {
    while (this.pos < this.text.length) {
      if (ws(this.text[this.pos])) this.pos++;
      else if (this.text[this.pos] === '%' && !this.text.startsWith('%%EOF', this.pos)) {
        while (this.pos < this.text.length && !/[\r\n]/u.test(this.text[this.pos])) this.pos++;
      } else break;
    }
  }
  take(value) {
    const token = this.next();
    check(token === value, `Expected ${value} at PDF byte ${this.pos}`);
  }
  next() {
    this.gap();
    if (this.pos === this.text.length) return undefined;
    check(++this.count <= 40000, 'Too many PDF tokens');
    const at = this.pos;
    const c = this.text[this.pos++];
    if (c === '<' || c === '>') {
      check(this.text[this.pos++] === c, 'Unsupported PDF delimiter');
      return c + c;
    }
    if (c === '[' || c === ']') return c;
    if (c === '(') {
      let text = '';
      while (this.pos < this.text.length) {
        let ch = this.text[this.pos++];
        if (ch === ')') return new Literal(text);
        if (ch === '\\') {
          ch = this.text[this.pos++];
          check(['\\', '(', ')'].includes(ch), 'Unsupported PDF escape');
        } else check(ch !== '(', 'Unsupported string nesting');
        check(
          ch >= ' ' && ch <= '~' && text.length < 2048,
          'Printable ASCII text only, up to 2048 characters',
        );
        text += ch;
      }
      throw new Error('Unclosed PDF literal');
    }
    while (
      this.pos < this.text.length &&
      !ws(this.text[this.pos]) &&
      !/[()<>[\]{}/%]/u.test(this.text[this.pos])
    ) {
      this.pos++;
      check(this.pos - at <= 64, 'PDF token exceeds 64 bytes');
    }
    const word = this.text.slice(at, this.pos);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(word)) {
      const value = Number(word);
      check(
        Number.isFinite(value) && Math.abs(value) <= 16 * 1024 * 1024,
        'PDF number out of range',
      );
      return value;
    }
    check(/^\/?[A-Za-z][A-Za-z0-9]*\*?$/u.test(word), 'Unsupported PDF token');
    return word;
  }
  value(depth = 0) {
    check(depth <= 8, 'Too many nested PDF containers');
    const first = this.next();
    if (first === '<<') {
      const obj = Object.create(null);
      for (;;) {
        const name = this.next();
        if (name === '>>') return obj;
        check(
          typeof name === 'string' && name.startsWith('/') && !Object.hasOwn(obj, name.slice(1)),
          'Invalid or duplicate PDF key',
        );
        obj[name.slice(1)] = this.value(depth + 1);
      }
    }
    if (first === '[') {
      const list = [];
      for (;;) {
        this.gap();
        if (this.text[this.pos] === ']') {
          this.pos++;
          return list;
        }
        check(list.length < 64, 'PDF array too long');
        list.push(this.value(depth + 1));
      }
    }
    if (typeof first === 'number') {
      const start = this.pos;
      if (integer(first) && this.next() === 0 && this.next() === 'R') return new Ref(first);
      this.pos = start;
      return first;
    }
    check(typeof first === 'string' && first.startsWith('/'), 'Unsupported PDF value');
    return first;
  }
  newline() {
    if (this.text.startsWith('\r\n', this.pos)) this.pos++;
    check(this.text[this.pos++] === '\n', 'Expected a PDF line ending');
  }
}

function unpack(bytes) {
  check(
    bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= PDF_BYTES,
    'PDF input must be at most 2 MiB',
  );
  const text = Buffer.from(bytes).toString('latin1');
  check(/^%PDF-1\.[0-7](?:\r?\n)/u.test(text), 'Expected a classic PDF 1.x header');
  const tokens = new Tokens(text);
  const objects = new Map();
  let budget = EXPANDED;
  for (;;) {
    tokens.gap();
    const offset = tokens.pos;
    const id = tokens.next();
    if (id === 'xref') {
      tokens.take(0);
      const size = objects.size + 1;
      tokens.take(size);
      tokens.take(0);
      tokens.take(65535);
      tokens.take('f');
      for (let n = 1; n < size; n++) {
        check(objects.has(n), 'Missing PDF object');
        tokens.take(objects.get(n).offset);
        tokens.take(0);
        tokens.take('n');
      }
      tokens.take('trailer');
      const trailer = dictionary(tokens.value(), ['Size', 'Root']);
      check(trailer.Size === size, 'Incorrect PDF trailer size');
      tokens.take('startxref');
      tokens.take(offset);
      tokens.gap();
      check(
        /^%%EOF[\r\n\t ]*$/u.test(text.slice(tokens.pos)),
        'Multiple revisions or trailing PDF data',
      );
      return { objects, root: trailer.Root };
    }
    check(
      integer(id) && id > 0 && id <= 64 && !objects.has(id),
      'Invalid or excessive PDF object count',
    );
    tokens.take(0);
    tokens.take('obj');
    const data = tokens.value();
    let payload;
    const keyword = tokens.next();
    if (keyword === 'stream') {
      const length = data?.Length;
      check(integer(length) && length > 0 && length <= bytes.length, 'Invalid PDF stream length');
      tokens.newline();
      const end = tokens.pos + length;
      check(end <= bytes.length && budget > 0, 'PDF stream size limit');
      payload = Buffer.from(bytes.subarray(tokens.pos, end));
      if (data.Filter !== undefined) {
        check(data.Filter === '/FlateDecode', 'Unsupported PDF compression');
        const result = inflateSync(payload, { maxOutputLength: budget, info: true });
        check(result.engine.bytesWritten === length, 'Trailing compressed stream data');
        payload = result.buffer;
      }
      budget -= payload.length;
      check(budget >= 0, 'Decoded streams exceed 4 MiB');
      tokens.pos = end;
      tokens.take('endstream');
      tokens.take('endobj');
    } else check(keyword === 'endobj', 'Expected endobj');
    objects.set(id, { data, payload, offset });
  }
}

export function readPdf(bytes) {
  const { objects, root } = unpack(bytes);
  const reached = new Set();
  const used = new Set();
  const get = (ref, names, stream = false) => {
    check(ref instanceof Ref && objects.has(ref.id), 'Invalid PDF reference');
    const { data, payload } = objects.get(ref.id);
    check((payload !== undefined) === stream, 'Unexpected or missing PDF stream');
    reached.add(ref.id);
    dictionary(data, names);
    return { data, payload };
  };
  const catalog = get(root, ['Type', 'Pages']).data;
  check(catalog.Type === '/Catalog', 'Expected a PDF catalog');
  const pages = get(catalog.Pages, ['Type', 'Count', 'Kids']).data;
  check(
    pages.Type === '/Pages' &&
      Array.isArray(pages.Kids) &&
      pages.Count === pages.Kids.length &&
      pages.Count >= 1 &&
      pages.Count <= 8,
    'Expected 1 to 8 direct PDF pages',
  );
  const list = pages.Kids.map((ref) => {
    const page = get(ref, ['Type', 'Parent', 'Contents', 'Resources', 'MediaBox']).data;
    check(
      page.Type === '/Page' &&
        page.Parent instanceof Ref &&
        page.Parent.id === catalog.Pages.id &&
        !used.has(ref.id),
      'Invalid PDF page hierarchy',
    );
    used.add(ref.id);
    const box = page.MediaBox;
    check(
      Array.isArray(box) &&
        box.length === 4 &&
        box[0] === 0 &&
        box[1] === 0 &&
        box.slice(2).every((n) => Number.isFinite(n) && n > 0 && n <= 4096),
      'Expected a positive PDF page up to 4096 points per side at origin',
    );
    const resources = dictionary(page.Resources, ['Font', 'XObject']);
    const fonts = new Set();
    const images = new Map();
    const entries = (table) =>
      table === undefined ? [] : Object.entries(dictionary(table, Object.keys(table)));
    for (const [name, ref] of entries(resources.Font)) {
      const font = get(ref, ['Type', 'Subtype', 'BaseFont', 'Encoding']).data;
      check(
        font.Type === '/Font' &&
          font.Subtype === '/Type1' &&
          font.BaseFont === '/Helvetica' &&
          (font.Encoding === undefined || font.Encoding === '/WinAnsiEncoding'),
        'Only Helvetica Type 1 with printable ASCII is supported',
      );
      fonts.add(`/${name}`);
    }
    for (const [name, ref] of entries(resources.XObject)) {
      const { data, payload } = get(
        ref,
        [
          'Type',
          'Subtype',
          'Width',
          'Height',
          'BitsPerComponent',
          'ColorSpace',
          'Length',
          'Filter',
        ],
        true,
      );
      const { Width: width, Height: height } = data;
      check(
        data.Type === '/XObject' &&
          data.Subtype === '/Image' &&
          data.BitsPerComponent === 8 &&
          data.ColorSpace === '/DeviceRGB' &&
          [width, height].every((n) => integer(n) && n >= 1 && n <= 1024) &&
          payload.length === width * height * 3,
        'Expected an 8-bit RGB image up to 1024 square',
      );
      images.set(`/${name}`, { id: ref.id, width, height, payload });
    }
    const content = get(page.Contents, ['Length', 'Filter'], true).payload;
    check(content.length <= 256 * 1024, 'PDF content exceeds 256 KiB');
    return { width: box[2], height: box[3], content: content.toString('latin1'), fonts, images };
  });
  check(reached.size === objects.size, 'Unreferenced PDF object');
  return list;
}
