// Library-neutral projection between a Page Spec and an editor document.
//
// The Page Spec stays canonical. The editor sees a flat list of projected
// entries: editable prose fields and opaque widgets that stand for a whole
// registered subtree the editor does not understand. Writing back never
// rebuilds the spec from editor state; it copies the original spec and
// replaces only the string leaves whose text changed. Inside a multi-paragraph
// field, the paragraphs and the separators around them that were not edited
// keep their original bytes. Anything the editor cannot express is refused,
// never dropped.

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
  /**
   * Whether the field renders inline markup (`escapeInlineText`: code spans
   * and `**strong**`). A field rendered with plain `escapeText` stores no
   * marks, so the editor must not offer any.
   */
  inline: boolean;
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

/**
 * Prose fields the spike lets a person edit, per block type. Every field here
 * renders through `escapeInlineText` (src/render/escape.ts) except the hero
 * title, which `heroWords` escapes as plain text.
 */
const PROSE_FIELDS: Record<
  string,
  [field: string, kind: ProseEntry['kind'], level?: number, plain?: true][]
> = {
  hero: [
    ['title', 'heading', 1, true],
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

/**
 * A field as paragraphs plus the exact text around them: `gaps[i]` precedes
 * `parts[i]` and `gaps[parts.length]` follows the last one, so joining them
 * in turn gives back the original string byte for byte. The paragraphs are
 * the ones the renderer draws: split on blank lines, trimmed, empty ones
 * dropped.
 */
interface Layout {
  parts: string[];
  gaps: string[];
}

function layoutOf(type: Json | undefined, text: string): Layout {
  if (type !== 'rich-text') return { parts: [text], gaps: ['', ''] };
  const parts: string[] = [];
  const gaps: string[] = [];
  let gapStart = 0;
  let offset = 0;
  for (const piece of text.split(new RegExp(`(${PARAGRAPH_BREAK.source})`, 'u'))) {
    const at = offset;
    offset += piece.length;
    const trimmed = piece.trim();
    if (PARAGRAPH_BREAK.test(piece) || trimmed === '') continue;
    const start = at + (piece.length - piece.trimStart().length);
    gaps.push(text.slice(gapStart, start));
    parts.push(trimmed);
    gapStart = start + trimmed.length;
  }
  gaps.push(text.slice(gapStart));
  return { parts, gaps };
}

function joinLayout({ parts, gaps }: Layout): string {
  return parts.reduce((out, part, index) => out + part + gaps[index + 1], gaps[0] ?? '');
}

/** One run of prose with the marks a Page Spec can store. */
export interface InlineRun {
  text: string;
  code: boolean;
  strong: boolean;
}

// The two patterns below mirror src/render/escape.ts, which renders backtick
// code spans and `**strong**` pairs and nothing else. The unit test checks
// parseInline against escapeInlineText, so a drift between them fails there.
const INLINE_CODE = /`([^`\r\n]+)`/gu;
const INLINE_STRONG = /\*\*(?=[^\s*])([^*\r\n]*[^\s*])\*\*/gu;

function mergeRuns(runs: readonly InlineRun[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const run of runs) {
    if (run.text === '') continue;
    const last = out[out.length - 1];
    if (last !== undefined && last.code === run.code && last.strong === run.strong) {
      last.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}

/**
 * Split prose into runs exactly as `escapeInlineText` reads it: code spans
 * first (blank ones stay literal), then strong pairs over the text with every
 * code span masked, left to right. Unpaired markers stay literal text.
 */
export function parseInline(value: string): InlineRun[] {
  const spans: { start: number; end: number; content: string }[] = [];
  for (const match of value.matchAll(INLINE_CODE)) {
    const content = match[1] ?? '';
    if (content.trim() === '') continue;
    spans.push({ start: match.index, end: match.index + match[0].length, content });
  }
  let masked = '';
  let last = 0;
  for (const span of spans) {
    masked += value.slice(last, span.start) + 'x'.repeat(span.end - span.start);
    last = span.end;
  }
  masked += value.slice(last);

  const runs: InlineRun[] = [];
  const range = (start: number, end: number, strong: boolean) => {
    let at = start;
    for (const span of spans) {
      if (span.start < start || span.end > end) continue;
      runs.push({ text: value.slice(at, span.start), code: false, strong });
      runs.push({ text: span.content, code: true, strong });
      at = span.end;
    }
    runs.push({ text: value.slice(at, end), code: false, strong });
  };
  last = 0;
  for (const match of masked.matchAll(INLINE_STRONG)) {
    range(last, match.index, false);
    range(match.index + 2, match.index + match[0].length - 2, true);
    last = match.index + match[0].length;
  }
  range(last, value.length, false);
  return mergeRuns(runs);
}

/**
 * Write runs back as spec text. When the result would not read back as the
 * same runs (a strong run that starts or ends with a space, a code run with a
 * backtick, literal markers typed as plain text), the runs cannot be stored
 * and `unsupported` names why.
 */
export function serializeInline(runs: readonly InlineRun[]): { text: string; unsupported: string[] } {
  const merged = mergeRuns(runs);
  let text = '';
  merged.forEach((run, index) => {
    const body = run.code ? `\`${run.text}\`` : run.text;
    const opens = run.strong && merged[index - 1]?.strong !== true;
    const closes = run.strong && merged[index + 1]?.strong !== true;
    text += `${opens ? '**' : ''}${body}${closes ? '**' : ''}`;
  });
  const sameRuns = (a: InlineRun[], b: InlineRun[]) =>
    a.length === b.length &&
    a.every((run, i) => run.text === b[i]?.text && run.code === b[i]?.code && run.strong === b[i]?.strong);
  return sameRuns(parseInline(text), merged) ? { text, unsupported: [] } : { text, unsupported: ['inline-markup'] };
}

/** Whether two prose values carry the same runs, so the edit changed nothing. */
function sameProse(inline: boolean, a: string, b: string): boolean {
  if (a === b) return true;
  if (!inline) return false;
  const left = parseInline(a);
  const right = parseInline(b);
  return (
    left.length === right.length &&
    left.every((run, i) => run.text === right[i]?.text && run.code === right[i]?.code && run.strong === right[i]?.strong)
  );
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
    for (const [field, kind, level, plain] of fields) {
      const value = block[field];
      if (typeof value !== 'string') continue;
      const { parts } = layoutOf(block.type, value);
      parts.forEach((text, part) => {
        out.push({
          kind,
          ref: pointer([...at, field]),
          part,
          parts: parts.length,
          level: level ?? (typeof block.level === 'number' ? block.level : 2),
          inline: plain !== true,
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
  const byRef = new Map<string, { inline: boolean; parts: string[] }>();
  for (const entry of mapped) {
    if (entry.kind === 'widget') continue;
    const field = byRef.get(entry.ref) ?? { inline: entry.inline, parts: [] };
    field.parts[entry.part] = entry.text;
    byRef.set(entry.ref, field);
  }
  for (const [ref, field] of byRef) {
    const was = readAt(original, ref);
    if (typeof was !== 'string') throw new Error(`not a string field: ${ref}`);
    const type = readAt(original, ref.slice(0, ref.lastIndexOf('/')));
    const layout = layoutOf(isObject(type) ? type.type : undefined, was);
    // A paragraph whose runs did not change keeps its exact original bytes, and
    // so do the separators and the whitespace around every paragraph.
    const parts = layout.parts.map((old, index) => {
      const now = field.parts[index] ?? old;
      return sameProse(field.inline, old, now) ? old : now;
    });
    if (parts.every((part, index) => part === layout.parts[index])) continue;
    const value = joinLayout({ parts, gaps: layout.gaps });
    writeAt(next, ref, value);
    changes.push({ op: 'replace', path: ref, from: was, value });
  }
  return { spec: next, changes, refusals };
}
