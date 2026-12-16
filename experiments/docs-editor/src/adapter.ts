// Library-neutral projection between a Page Spec and an editor document.
//
// The Page Spec stays canonical. The editor sees a flat list of projected
// entries: editable prose fields and opaque widgets that stand for a whole
// registered subtree the editor does not understand. Writing back never
// rebuilds the spec from editor state; it copies the original spec and
// replaces only the string leaves whose text changed. Anything the editor
// cannot express is refused, never dropped.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

export type EntryKind = 'heading' | 'paragraph' | 'quote' | 'widget';

export interface ProseEntry {
  kind: Exclude<EntryKind, 'widget'>;
  /** JSON Pointer of the string field in the spec. */
  ref: string;
  /** Paragraph index inside a multi-paragraph field. */
  part: number;
  parts: number;
  level: number;
  text: string;
}

export interface WidgetEntry {
  kind: 'widget';
  /** JSON Pointer of the whole block, kept byte for byte. */
  ref: string;
  label: string;
}

export type Entry = ProseEntry | WidgetEntry;

/** What an editor binding hands back, in document order. */
export type EditedEntry =
  | (ProseEntry & { unsupported?: string[] })
  | WidgetEntry
  | { kind?: EntryKind; ref: undefined; text?: string };

export interface Refusal {
  code: 'UNMAPPED_BLOCK' | 'DUPLICATED_BLOCK' | 'UNSUPPORTED_CONTENT' | 'BLOCK_REMOVED' | 'BLOCK_MOVED';
  ref?: string;
  key?: string;
  text?: string;
  detail?: string[];
}

export interface Change {
  op: 'replace';
  path: string;
  from: string;
  value: string;
}

/** Prose fields the spike lets a person edit, per block type. */
const PROSE_FIELDS: Record<string, [field: string, kind: ProseEntry['kind'], level?: number][]> = {
  hero: [
    ['title', 'heading', 1],
    ['description', 'paragraph'],
  ],
  section: [['title', 'heading', 2]],
  heading: [['text', 'heading']],
  text: [['text', 'paragraph']],
  'rich-text': [['text', 'paragraph']],
  quote: [['text', 'quote']],
  callout: [
    ['title', 'heading', 3],
    ['text', 'paragraph'],
  ],
};

/** Containers whose `blocks` slot the projection walks into. */
const CONTAINERS = new Set(['section', 'stack']);

/** Paragraph separator of `rich-text` (the renderer splits on blank lines). */
const PARAGRAPH_BREAK = /\n{2,}/u;

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function pointer(segments: readonly (string | number)[]): string {
  return `/${segments.map((s) => String(s).replaceAll('~', '~0').replaceAll('/', '~1')).join('/')}`;
}

function keysOf(ref: string): string[] {
  return ref
    .slice(1)
    .split('/')
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function readAt(root: Json, ref: string): Json | undefined {
  let node: Json | undefined = root;
  for (const key of keysOf(ref)) {
    if (Array.isArray(node)) node = node[Number(key)];
    else if (isObject(node)) node = node[key];
    else return undefined;
  }
  return node;
}

function writeAt(root: Json, ref: string, value: string): void {
  const keys = keysOf(ref);
  const last = keys.pop();
  const parent = readAt(root, pointer(keys));
  if (last === undefined || !isObject(parent)) throw new Error(`cannot write ${ref}`);
  parent[last] = value;
}

function splitParts(type: Json | undefined, text: string): string[] {
  if (type !== 'rich-text') return [text];
  return text
    .split(PARAGRAPH_BREAK)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

function widgetLabel(block: JsonObject): string {
  const title = typeof block.title === 'string' ? ` · ${block.title}` : '';
  const id = typeof block.id === 'string' ? ` #${block.id}` : '';
  return `${String(block.type)}${id}${title}`;
}

function projectBlocks(blocks: Json[], path: (string | number)[], out: Entry[]): void {
  blocks.forEach((block, index) => {
    if (!isObject(block)) return;
    const at = [...path, index];
    const fields = PROSE_FIELDS[String(block.type)];
    if (fields === undefined) {
      out.push({ kind: 'widget', ref: pointer(at), label: widgetLabel(block) });
      return;
    }
    for (const [field, kind, level] of fields) {
      const value = block[field];
      if (typeof value !== 'string') continue;
      const parts = splitParts(block.type, value);
      parts.forEach((text, part) => {
        out.push({
          kind,
          ref: pointer([...at, field]),
          part,
          parts: parts.length,
          level: level ?? (typeof block.level === 'number' ? block.level : 2),
          text,
        });
      });
    }
    const children = block.blocks;
    if (CONTAINERS.has(String(block.type)) && Array.isArray(children)) {
      projectBlocks(children, [...at, 'blocks'], out);
    }
  });
}

/** Project a Page Spec into editor-neutral entries. Pure; never mutates. */
export function projectSpec(spec: JsonObject): Entry[] {
  const out: Entry[] = [];
  const blocks = spec.blocks;
  if (Array.isArray(blocks)) projectBlocks(blocks, ['blocks'], out);
  return out;
}

function keyOf(entry: Entry): string {
  return entry.kind === 'widget' ? `w:${entry.ref}` : `t:${entry.ref}#${entry.part}`;
}

/**
 * Write edited entries back onto a copy of the original spec.
 *
 * When `refusals` is not empty, `spec` is the unchanged original: a change the
 * spike cannot store must never be applied partially or dropped silently.
 */
export function applyEdits(
  original: JsonObject,
  edited: readonly EditedEntry[],
): { spec: JsonObject; changes: Change[]; refusals: Refusal[] } {
  const expected = projectSpec(original).map(keyOf);
  const refusals: Refusal[] = [];
  const mapped: Entry[] = [];
  const seen = new Set<string>();
  for (const entry of edited) {
    if (entry.ref === undefined) {
      refusals.push({ code: 'UNMAPPED_BLOCK', text: entry.text ?? '' });
      continue;
    }
    const key = keyOf(entry);
    if (seen.has(key)) refusals.push({ code: 'DUPLICATED_BLOCK', ref: entry.ref });
    seen.add(key);
    if ('unsupported' in entry && entry.unsupported !== undefined) {
      refusals.push({ code: 'UNSUPPORTED_CONTENT', ref: entry.ref, detail: entry.unsupported });
    }
    mapped.push(entry);
  }
  for (const key of expected) {
    if (!seen.has(key)) refusals.push({ code: 'BLOCK_REMOVED', key });
  }
  if (refusals.length === 0 && mapped.map(keyOf).join('\n') !== expected.join('\n')) {
    refusals.push({ code: 'BLOCK_MOVED' });
  }
  if (refusals.length > 0) return { spec: original, changes: [], refusals };

  const next = structuredClone(original);
  const changes: Change[] = [];
  const byRef = new Map<string, string[]>();
  for (const entry of mapped) {
    if (entry.kind === 'widget') continue;
    const parts = byRef.get(entry.ref) ?? [];
    parts[entry.part] = entry.text;
    byRef.set(entry.ref, parts);
  }
  for (const [ref, parts] of byRef) {
    const was = readAt(original, ref);
    if (typeof was !== 'string') throw new Error(`not a string field: ${ref}`);
    const type = readAt(original, ref.slice(0, ref.lastIndexOf('/')));
    const blockType = isObject(type) ? type.type : undefined;
    // Untouched text keeps its exact original bytes, whitespace included.
    if (parts.join('\u0000') === splitParts(blockType, was).join('\u0000')) continue;
    const value = blockType === 'rich-text' ? parts.join('\n\n') : parts.join('');
    writeAt(next, ref, value);
    changes.push({ op: 'replace', path: ref, from: was, value });
  }
  return { spec: next, changes, refusals };
}
