/**
 * Skia's tagged PDFs use the browser's transient DOM node numbers as table
 * header IDs. A read-only DOM snapshot before printing can change every
 * number, including their order. Number headers in structure object order
 * and rewrite the sorted name list in place. No stream or offset changes.
 *
 * This only handles Chromium's classic single-section xref and inline table
 * attributes. Never search binary streams or replace text in the page.
 */
interface Entry {
  at: number;
  end: number;
}

function directory(pdf: Buffer): Map<number, Entry> {
  const start = pdf.lastIndexOf('\nxref\n');
  const entries = new Map<number, Entry>();
  if (start < 0) return entries;
  const xref = pdf.toString('latin1', start);
  if (!/^\nxref\n0 \d+\n/u.test(xref)) return entries;
  const offsets = [...xref.matchAll(/^(\d{10}) \d{5} ([fn])\b/gmu)]
    .map((row, id) => ({ id, at: Number(row[1]), live: row[2] === 'n' }))
    .filter((item) => item.live)
    .sort((a, b) => a.at - b.at);
  for (const [i, { id, at }] of offsets.entries()) {
    const head = `${id} 0 obj\n`;
    if (pdf.toString('latin1', at, at + head.length) !== head) return new Map();
    entries.set(id, { at: at + head.length, end: offsets[i + 1]?.at ?? start + 1 });
  }
  return entries;
}

// Only match keys outside PDF literal strings, which can contain parentheses,
// escapes, newlines and even text that looks exactly like a dictionary entry.
function* keys(text: string) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (depth && text[i] === '\\') i++;
    else if (text[i] === '(') depth++;
    else if (depth && text[i] === ')') depth--;
    else if (!depth && text[i] === '/') yield i;
  }
}

function dates(output: Buffer, info: string, at: number): void {
  const stamp = /\/(?:CreationDate|ModDate) \(D:\d{14}/uy;
  for (const i of keys(info)) {
    stamp.lastIndex = i;
    if (stamp.test(info)) output.write('19700101000000', at + stamp.lastIndex - 14, 'ascii');
  }
}

interface Slot {
  name: string;
  at: number;
}

interface Header {
  name: string;
  id: number;
}

function nameLeaf(headers: Header[]): string {
  const pairs = headers.map(({ name, id }) => `(${name}) ${id} 0 R`).join(' ');
  return `<</Limits [(${headers[0]?.name}) (${headers.at(-1)?.name})]\n/Names [${pairs}]>>\nendobj\n`;
}

function stabilizeTags(output: Buffer, entries: Map<number, Entry>): void {
  const slots: Slot[] = [];
  const ids = new Map<string, number>();
  let tree: Entry | undefined;
  // In a table, /ID is a string and /Headers is an array of those strings.
  for (const [id, { at, end }] of entries) {
    const head = output.toString('latin1', at, at + 36);
    if (head.startsWith('<</Type /StructTreeRoot\n')) {
      if (tree) return;
      const root = /\n\/IDTree (\d+) 0 R/u.exec(output.toString('latin1', at, end));
      if (root) tree = entries.get(Number(root[1]));
    }
    if (!head.startsWith('<</Type /StructElem\n')) continue;
    const body = output.toString('latin1', at, end);
    if (!body.endsWith('>>\nendobj\n')) return;
    const field = /\/(?:ID \(node\d{8}\)|Headers \[(?:\(node\d{8}\)\s*)+\])/uy;
    for (const i of keys(body)) {
      if (!body.startsWith('/ID ', i) && !body.startsWith('/Headers ', i)) continue;
      field.lastIndex = i;
      const value = field.exec(body)?.[0];
      if (!value) return;
      for (const match of value.matchAll(/node\d{8}/gu)) {
        const name = match[0];
        if (value.startsWith('/ID ')) {
          if (ids.has(name)) return;
          ids.set(name, id);
        }
        slots.push({ name, at: at + i + match.index });
      }
    }
  }
  if (!tree || !ids.size || slots.some(({ name }) => !ids.has(name))) return;

  // Match only the exact ID tree emitted by this Chromium. Do not touch
  // unrelated name trees, unknown layouts or incomplete references.
  const kids = output.toString('latin1', tree.at, tree.end);
  const child = /^<<\/Kids \[(\d+) 0 R\]>>\nendobj\n$/u.exec(kids);
  const leaf = child && entries.get(Number(child[1]));
  if (!leaf) return;
  const sorted = [...ids].map(([name, id]) => ({ name, id }));
  sorted.sort((a, b) => Number(a.name.slice(4)) - Number(b.name.slice(4)));
  if (output.toString('latin1', leaf.at, leaf.end) !== nameLeaf(sorted)) return;

  // A different DOM read order can permute object references of different
  // widths. The pairs must move together, with new first and last keys.
  const fixed = new Map<string, Header>();
  for (const [name, id] of ids) {
    fixed.set(name, { name: `node${String(fixed.size + 1).padStart(8, '0')}`, id });
  }
  const replacement = nameLeaf([...fixed.values()]);
  if (replacement.length !== leaf.end - leaf.at) return;
  output.write(replacement, leaf.at, 'ascii');
  for (const { name, at } of slots) output.write((fixed.get(name) as Header).name, at, 'ascii');
}

/** Only the trailer's information dictionary can hold the print timestamps. */
export function withoutPrintDates(pdf: Buffer, entries = directory(pdf)): Buffer {
  const output = Buffer.from(pdf);
  const trailer = pdf.lastIndexOf('\ntrailer\n');
  const ref = trailer < 0 ? undefined : /\/Info (\d+) 0 R/u.exec(pdf.toString('latin1', trailer));
  const info = ref && entries.get(Number(ref[1]));
  if (info) {
    const body = pdf.toString('latin1', info.at, info.end);
    if (body.startsWith('<<') && body.endsWith('>>\nendobj\n')) dates(output, body, info.at);
  }
  return output;
}

export function stableDeckPdf(pdf: Buffer): Buffer {
  const entries = directory(pdf);
  const output = withoutPrintDates(pdf, entries);
  stabilizeTags(output, entries);
  return output;
}
