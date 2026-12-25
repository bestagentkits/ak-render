/**
 * The projection of a Page Spec as editor JSON, and back.
 *
 * `toDoc` turns projected blocks into the editor document; `fromDoc` turns
 * the editor document into projected blocks for `mergeProjection`, which
 * writes them over the original spec. Line breaks inside prose become hard
 * breaks and come back as `\n`, so a multi-paragraph `rich-text` keeps its
 * blank lines. Empty paragraphs and empty list items are editor whitespace,
 * not content, and are left out.
 */

import { normalizeSpans, spansOf } from '../../document/inline-spans.ts';

const MARK_OF = { strong: 'bold', em: 'italic', code: 'code' };
const SPAN_MARK = { bold: 'strong', italic: 'em', code: 'code' };

function textNodes(text, marks) {
  const nodes = [];
  text.split('\n').forEach((piece, index) => {
    if (index > 0) nodes.push({ type: 'hardBreak' });
    if (piece !== '')
      nodes.push(
        marks.length === 0 ? { type: 'text', text: piece } : { type: 'text', text: piece, marks },
      );
  });
  return nodes;
}

export function inline(value) {
  return spansOf(value).flatMap((span) => {
    const marks = (span.marks ?? []).map((mark) => ({ type: MARK_OF[mark] }));
    if (span.href !== undefined) marks.push({ type: 'link', attrs: { href: span.href } });
    return textNodes(span.text, marks);
  });
}

function plain(value) {
  return typeof value === 'string' ? textNodes(value, []) : [];
}

function node(type, attrs, content) {
  const result = { type, attrs };
  if (content !== undefined && content.length > 0) result.content = content;
  return result;
}

export function toDoc(blocks) {
  const content = blocks.map(toNode);
  return { type: 'doc', content: content.length > 0 ? content : [{ type: 'paragraph' }] };
}

function toNode(block) {
  const { id: blockId, fields: f } = block;
  switch (block.kind) {
    case 'hero':
      return node('hero', { blockId }, [
        node('heroTitle', {}, plain(f.title)),
        node('heroText', {}, inline(f.description)),
      ]);
    case 'heading':
      return node('heading', { blockId, level: f.level ?? 2 }, plain(f.text));
    case 'paragraph':
      return node('paragraph', { blockId, specType: block.type }, inline(f.text));
    case 'quote':
      return node('quote', { blockId, cite: f.cite ?? null }, inline(f.text));
    case 'callout':
      return node('callout', { blockId, tone: f.tone ?? 'info' }, [
        node('calloutTitle', {}, plain(f.title)),
        node('calloutText', {}, inline(f.text)),
      ]);
    case 'divider':
      return node('horizontalRule', { blockId, label: f.label ?? null });
    case 'list':
      return node(
        'akList',
        { blockId, title: f.title ?? null },
        (f.items ?? []).map((item) => node('akListItem', {}, inline(item.text))),
      );
    case 'checklist':
      return node(
        'checklist',
        { blockId, title: f.title ?? null },
        (f.items ?? []).map((item) =>
          node('checkItem', { done: item.done === true }, plain(item.text)),
        ),
      );
    case 'code':
      return node(
        'codeBlock',
        { blockId, language: f.language ?? null, title: f.title ?? null },
        f.text ? [{ type: 'text', text: f.text }] : [],
      );
    case 'table':
      return node('akTable', { blockId, title: f.title ?? null }, [
        row(f.columns ?? []),
        ...(f.rows ?? []).map((cells) => row(cells)),
      ]);
    case 'section':
      return node('section', { blockId }, [
        node('sectionTitle', {}, plain(f.title)),
        ...(block.children ?? []).map(toNode),
      ]);
    case 'widget':
      return node('widget', { blockId, specType: block.type, fields: f });
    default:
      return node('locked', { blockId, specType: block.type, source: block.source ?? null });
  }
}

function row(cells) {
  const list = cells.length > 0 ? cells : [''];
  return node(
    'akRow',
    {},
    list.map((cell) => node('akCell', {}, plain(String(cell)))),
  );
}

// --- back to projected blocks ------------------------------------------------

export function spans(content) {
  const out = [];
  for (const child of content ?? []) {
    if (child.type === 'hardBreak') {
      out.push({ text: '\n' });
      continue;
    }
    if (child.type !== 'text') continue;
    const span = { text: child.text };
    const marks = [];
    for (const mark of child.marks ?? []) {
      if (mark.type === 'link' && mark.attrs?.href) span.href = mark.attrs.href;
      else if (SPAN_MARK[mark.type] !== undefined) marks.push(SPAN_MARK[mark.type]);
    }
    if (marks.length > 0) span.marks = marks;
    out.push(span);
  }
  return normalizeSpans(out);
}

function text(content) {
  return (content ?? [])
    .map((child) => (child.type === 'hardBreak' ? '\n' : (child.text ?? '')))
    .join('');
}

function set(fields, key, value) {
  if (value !== undefined && value !== null && value !== '') fields[key] = value;
}

/**
 * Projected blocks from the editor document. `base` maps block ids to the
 * projected blocks the editor opened with, so an item field the editor does
 * not show (a checklist item's explicit `done: false`) keeps its form.
 */
export function fromDoc(doc, base) {
  return (doc.content ?? [])
    .map((child) => fromNode(child, base))
    .filter((block) => block !== undefined);
}

function fromNode(child, base) {
  const attrs = child.attrs ?? {};
  const id = attrs.blockId;
  const parts = child.content ?? [];
  const fields = {};
  switch (child.type) {
    case 'hero':
      set(fields, 'title', text(parts[0]?.content));
      if (spans(parts[1]?.content).length > 0) fields.description = spans(parts[1]?.content);
      return { id, type: 'hero', kind: 'hero', fields };
    case 'heading':
      if (text(parts) === '') return undefined;
      return {
        id,
        type: 'heading',
        kind: 'heading',
        fields: { level: attrs.level ?? 2, text: text(parts) },
      };
    case 'paragraph': {
      const value = spans(parts);
      if (value.length === 0) return undefined;
      return { id, type: attrs.specType ?? 'text', kind: 'paragraph', fields: { text: value } };
    }
    case 'quote':
      fields.text = spans(parts);
      set(fields, 'cite', attrs.cite);
      return { id, type: 'quote', kind: 'quote', fields };
    case 'callout':
      fields.tone = attrs.tone ?? 'info';
      set(fields, 'title', text(parts[0]?.content));
      fields.text = spans(parts[1]?.content);
      return { id, type: 'callout', kind: 'callout', fields };
    case 'horizontalRule':
      set(fields, 'label', attrs.label);
      return { id, type: 'divider', kind: 'divider', fields };
    case 'akList': {
      const items = parts.map((item) => spans(item.content)).filter((value) => value.length > 0);
      if (items.length === 0) return undefined;
      set(fields, 'title', attrs.title);
      fields.items = items.map((value) => ({ text: value }));
      return { id, type: 'list', kind: 'list', fields };
    }
    case 'checklist': {
      const before = base.get(id)?.fields.items ?? [];
      const items = parts
        .map((item) => ({ text: text(item.content), done: item.attrs?.done === true }))
        .filter((item) => item.text !== '')
        .map((item, index) => {
          const keep = before[index] !== undefined && Object.hasOwn(before[index], 'done');
          return item.done || keep ? item : { text: item.text };
        });
      if (items.length === 0) return undefined;
      set(fields, 'title', attrs.title);
      fields.items = items;
      return { id, type: 'checklist', kind: 'checklist', fields };
    }
    case 'codeBlock':
      set(fields, 'language', attrs.language);
      set(fields, 'title', attrs.title);
      fields.text = text(parts);
      return { id, type: 'code', kind: 'code', fields };
    case 'akTable': {
      const rows = parts.map((tableRow) =>
        (tableRow.content ?? []).map((cell) => text(cell.content)),
      );
      set(fields, 'title', attrs.title);
      fields.columns = rows[0] ?? [];
      fields.rows = rows.slice(1);
      return { id, type: 'table', kind: 'table', fields };
    }
    case 'section':
      set(fields, 'title', text(parts[0]?.content));
      return {
        id,
        type: 'section',
        kind: 'section',
        fields,
        children: parts
          .slice(1)
          .map((inner) => fromNode(inner, base))
          .filter((block) => block !== undefined),
      };
    case 'widget':
      return {
        id,
        type: attrs.specType,
        kind: 'widget',
        fields: structuredClone(attrs.fields ?? {}),
      };
    case 'locked':
      return attrs.source
        ? { id, type: attrs.specType, kind: 'locked', fields: {}, source: attrs.source }
        : { id, type: attrs.specType, kind: 'locked', fields: {} };
    default:
      return undefined;
  }
}

/** Every projected block by id, at any depth. */
export function blockIndex(blocks, into = new Map()) {
  for (const block of blocks) {
    into.set(block.id, block);
    if (block.children !== undefined) blockIndex(block.children, into);
  }
  return into;
}
