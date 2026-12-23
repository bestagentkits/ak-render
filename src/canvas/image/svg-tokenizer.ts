/**
 * A small, strict XML reader for imported SVG. It accepts elements, attributes,
 * text, comments, CDATA and the predefined and numeric entities, and nothing
 * else: a document type, a declared entity or a processing instruction refuses
 * the file. It builds a tree of data; nothing is ever evaluated or passed on.
 */
export const XML_LIMITS = {
  bytes: 4 * 1024 * 1024,
  elements: 5_000,
  depth: 32,
  attributes: 128,
} as const;

export interface XmlElement {
  name: string;
  attributes: Map<string, string>;
  children: XmlElement[];
  /** Its own text and CDATA, joined. */
  text: string;
}

export class XmlRefusal extends Error {
  constructor(
    readonly code: 'SVG_TOO_LARGE' | 'SVG_LIMIT' | 'SVG_UNSAFE' | 'SVG_INVALID',
    message: string,
  ) {
    super(message);
  }
}

const NAME = /[A-Za-z_:][A-Za-z0-9_.:-]*/y;
const SPACE = /[ \t\r\n]*/y;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function entities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(/&([^;&]{0,10});?/g, (whole, body: string) => {
    if (whole.endsWith(';')) {
      if (Object.hasOwn(ENTITIES, body)) return ENTITIES[body] as string;
      const numeric = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(body);
      const code =
        numeric && Number.parseInt(numeric[1] ?? (numeric[2] as string), numeric[1] ? 16 : 10);
      // Surrogates, controls and non-characters are not characters of an XML file.
      if (code !== null && code > 0 && code <= 0x10ffff) {
        const character = String.fromCodePoint(code);
        return /\p{Cs}|[^\P{Cc}\t\n\r]|[\ufffe\uffff]/u.test(character) ? '\ufffd' : character;
      }
    }
    throw new XmlRefusal('SVG_UNSAFE', 'the file uses an entity that is not predefined');
  });
}

/** The text of the file, refused when it is past the byte cap or not UTF-8. */
export function svgText(source: string | Uint8Array): string {
  const tooLarge = () =>
    new XmlRefusal('SVG_TOO_LARGE', `an SVG may be at most ${XML_LIMITS.bytes} bytes`);
  // A string is at least as many bytes as code units.
  if (source.length > XML_LIMITS.bytes) throw tooLarge();
  if (typeof source === 'string') {
    if (new TextEncoder().encode(source).length > XML_LIMITS.bytes) throw tooLarge();
    return source.replace(/^\uFEFF/, '');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    throw new XmlRefusal('SVG_INVALID', 'the file is not UTF-8 text');
  }
}

export function parseXml(source: string | Uint8Array): XmlElement {
  const text = svgText(source);
  let at = 0;
  let root: XmlElement | undefined;
  let count = 0;
  const stack: XmlElement[] = [];
  const invalid = (message: string): never => {
    throw new XmlRefusal('SVG_INVALID', message);
  };
  const match = (pattern: RegExp): string => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (!found) return '';
    at = pattern.lastIndex;
    return found[0];
  };
  const until = (end: string): string => {
    const found = text.indexOf(end, at);
    if (found < 0) invalid('the file ends inside markup');
    const body = text.slice(at, found);
    at = found + end.length;
    return body;
  };
  const characters = (value: string) => {
    const open = stack.at(-1);
    if (open) open.text += value;
    else if (value.trim()) invalid('there is text outside the root element');
  };

  while (at < text.length) {
    if (text[at] !== '<') {
      const next = text.indexOf('<', at);
      const end = next < 0 ? text.length : next;
      characters(entities(text.slice(at, end)));
      at = end;
    } else if (text.startsWith('<!--', at)) {
      at += 4;
      until('-->');
    } else if (text.startsWith('<![CDATA[', at)) {
      at += 9;
      characters(until(']]>'));
    } else if (text.startsWith('<!', at)) {
      throw new XmlRefusal('SVG_UNSAFE', 'document types and entity declarations are not accepted');
    } else if (text.startsWith('<?', at)) {
      if (at !== 0 || !/^<\?xml[ \t\r\n]/.test(text))
        throw new XmlRefusal('SVG_UNSAFE', 'processing instructions are not accepted');
      until('?>');
    } else if (text.startsWith('</', at)) {
      at += 2;
      const name = match(NAME);
      match(SPACE);
      if (text[at] !== '>' || stack.pop()?.name !== name) invalid('tags do not nest');
      at += 1;
    } else {
      at += 1;
      const name = match(NAME);
      if (!name) invalid('a tag has no name');
      if (root && stack.length === 0) invalid('there is more than one root element');
      count += 1;
      if (count > XML_LIMITS.elements)
        throw new XmlRefusal('SVG_LIMIT', `more than ${XML_LIMITS.elements} elements`);
      if (stack.length >= XML_LIMITS.depth)
        throw new XmlRefusal('SVG_LIMIT', `elements nest deeper than ${XML_LIMITS.depth}`);
      const element: XmlElement = { name, attributes: new Map(), children: [], text: '' };
      let empty = false;
      for (;;) {
        const gap = match(SPACE);
        if (text[at] === '>') {
          at += 1;
          break;
        }
        if (text.startsWith('/>', at)) {
          at += 2;
          empty = true;
          break;
        }
        const attribute = match(NAME);
        if (!gap || !attribute) invalid('a tag cannot be read');
        match(SPACE);
        if (text[at] !== '=') invalid('an attribute has no value');
        at += 1;
        match(SPACE);
        const quote = text[at];
        if (quote !== '"' && quote !== "'") invalid('an attribute value is not quoted');
        at += 1;
        const value = until(quote as string);
        if (value.includes('<')) invalid('an attribute value holds "<"');
        if (element.attributes.has(attribute)) invalid('an attribute is repeated');
        if (element.attributes.size >= XML_LIMITS.attributes)
          throw new XmlRefusal('SVG_LIMIT', 'an element has too many attributes');
        element.attributes.set(attribute, entities(value));
      }
      if (root) (stack.at(-1) as XmlElement).children.push(element);
      else root = element;
      if (!empty) stack.push(element);
    }
  }
  if (!root || stack.length > 0) return invalid('the file has no complete root element');
  return root;
}
