/**
 * The height a widget certainly takes on a slide, counted from its parts: the
 * smallest padding and line height any built-in theme draws them with, and line
 * counts from the narrowest advances of the theme's faces. No factor is applied,
 * so everything counted here is drawn; what is left out can only add height.
 */

import type { JsonValue } from '../../json.js';
import { fileTreeFolders } from '../../render/showcase-blocks.js';
import {
  accordionColumns,
  type Block,
  cardColumns,
  diffStacked,
  gridColumns,
  kanbanColumns,
  kpiLayout,
  splitWidths,
} from './layout.js';

export interface Measure {
  /** Wrapped lines of `text` set at `size` px in `width` px; 0 for no text. */
  lines(text: unknown, width: number, size?: number, mono?: boolean): number;
  /** `text` on one line at `size` px. */
  width(text: string, size: number): number;
  /** The widest unbreakable word of `text` at `size` px. */
  word(text: string, size: number): number;
  /** The most a paragraph is wide under the theme's reading measure. */
  measure: number;
  /** The size of the theme's largest figures, such as a price. */
  display: number;
}

const str = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const arr = (value: unknown): Block[] => (Array.isArray(value) ? (value as Block[]) : []);
const obj = (value: unknown): Block =>
  value !== null && typeof value === 'object' ? (value as Block) : {};
const sum = <T>(list: readonly T[], of: (item: T) => number): number =>
  list.reduce((total, item) => total + of(item), 0);

/** Rows of `columns` cells, each as tall as its tallest, `gap` apart. */
function rows(heights: readonly number[], columns: number, gap: number): number {
  let total = 0;
  for (let i = 0; i < heights.length; i += columns) {
    total += Math.max(...heights.slice(i, i + columns)) + (i === 0 ? 0 : gap);
  }
  return total;
}

interface Column {
  head: string;
  cells: readonly string[];
  /** A badge cell: its height and width do not depend on the words around it. */
  badge?: boolean;
  /** Row headers, which never wrap. */
  whole?: boolean;
  /** A head the stylesheet keeps on one line. */
  fixed?: boolean;
}

/** Padding of a cell from side to side, and above and below with its rule. */
const CELL = { x: 32, y: 26 } as const;
const BADGE = { width: 57, height: 28 } as const;

/** A face may draw this much narrower or wider than the share it is given here. */
const PLAY = 1.08;

/**
 * Table rows. A browser gives each column its longest word, then shares what is
 * left by how much more each would take on one line; rows are counted at those
 * widths, each widened a little, so a different face adds lines and no fewer.
 */
function table(columns: readonly Column[], width: number, m: Measure): number {
  // A head that cannot wrap is part of the least its column takes.
  const measured = (c: Column, of: (text: string, size: number) => number): number =>
    c.badge
      ? BADGE.width
      : Math.max(
          (c.fixed ? line : of)(c.head.toUpperCase(), 14),
          ...c.cells.map((cell) => of(cell, 16)),
          8,
        );
  const word = (text: string, size: number): number => m.word(text, size);
  const line = (text: string, size: number): number => m.width(text, size);
  const min = columns.map((c) => measured(c, c.whole ? line : word));
  const max = columns.map((c) => measured(c, line));
  const total = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);
  const room = width - 2 - columns.length * CELL.x;
  const free = total(max) - total(min);
  const share = free > 0 ? Math.min(1, Math.max(0, (room - total(min)) / free)) : 0;
  const wide = min.map((low, c) => (low + ((max[c] as number) - low) * share) * PLAY);
  const count = (cells: readonly string[]): number =>
    Math.max(
      1,
      ...cells.map((cell, c) => (columns[c]?.whole ? 1 : m.lines(cell, wide[c] as number, 16))),
    );
  const badge = columns.some((c) => c.badge) ? BADGE.height : 24;
  let height = 45;
  const body = columns[0]?.cells.length ?? 0;
  for (let row = 0; row < body; row += 1) {
    const text = columns.map((c) => (c.badge ? '' : (c.cells[row] ?? '')));
    height += CELL.y + Math.max(badge, 24 * count(text));
  }
  return height;
}

/** Rows a wrapping line of buttons takes, each its label at 14 px and its mark. */
function marks(labels: readonly string[], width: number, mark: number, m: Measure): number {
  let count = 0;
  let used = width;
  for (const label of labels) {
    const item = Math.min(width, m.width(label, 14) + mark);
    if (used + item > width) {
      count += 1;
      used = 0;
    }
    used += item + 6;
  }
  return count;
}

/** A file tree: its summary, then a row for each folder and file, with any note. */
function tree(items: readonly Block[], width: number, m: Measure): number {
  const folders = fileTreeFolders(items as Record<string, JsonValue>[]);
  let files = 0;
  let notes = 0;
  for (const item of items) {
    const parts = str(item.path).split('/').filter(Boolean);
    const folder = str(item.path).endsWith('/');
    if (folder) continue;
    files += 1;
    // A short note sits on its file's row; a longer one takes rows of its own.
    const row = m.width(`${parts.at(-1) ?? ''} ${str(item.note)}`, 16);
    if (str(item.note) !== '' && row > width - 70) {
      notes += 4 + 24 * m.lines(item.note, width - 70);
    }
  }
  return 73 + 31 * (folders.length + files) + notes;
}

/**
 * The wrapping chain a diagram falls back to: rows of nodes, each as wide as its
 * name and the arrow after it.
 */
function chain(markup: string, width: number, m: Measure): number {
  const names = [...markup.matchAll(/<span class="ak-flow-name">([^<]*)<\/span>/gu)];
  if (names.length === 0 || /class="ak-flow-(?:links|nodes|groups)/u.test(markup)) return 0;
  const room = width - 50;
  let rows = 1;
  let used = 0;
  for (const [i, name] of names.entries()) {
    const node = m.width(name[1] ?? '', 13.5) + 28 + (i === names.length - 1 ? 0 : 28);
    const wide = Math.min(room, node);
    if (used + wide > room && used > 0) {
      rows += 1;
      used = 0;
    }
    used += wide;
  }
  return 82 + 50 * rows;
}

export function certainHeight(block: Block, width: number, m: Measure, markup = ''): number {
  const text = (value: unknown, room: number, size = 16, line = 24): number =>
    m.lines(value, room, size) * line;
  const has = (value: unknown): boolean => str(value) !== '' || Array.isArray(value);
  const title = has(block.title) ? text(block.title, width) + 16 : 0;
  const items = arr(block.items);
  const inside = (child: Block, room: number): number => certainHeight(child, room, m);
  // The why and caveat notes: a label line and the text under it.
  const notes = (entry: Block, room: number): number =>
    sum([entry.why, entry.caveat], (note) => (has(note) ? 24 + text(note, room) : 0));
  const prose = (room: number): number => Math.min(room, m.measure);
  switch (str(block.type)) {
    case 'text':
      return text(block.text, prose(width));
    case 'rich-text':
      return sum(str(block.text).split(/\n\s*\n/u), (part) => text(part, prose(width)));
    case 'quote':
      return 8 + text(block.text, prose(width) - 48) + (has(block.cite) ? 34 : 0);
    case 'code':
      return (
        90 +
        27 *
          sum(str(block.text).replace(/\n$/u, '').split('\n'), (line) =>
            Math.max(1, m.lines(line, width - 38, 16, true)),
          )
      );
    case 'alert':
      return 44 + text(block.title, prose(width - 82)) + text(block.text, prose(width - 82));
    case 'callout':
      return 70 + text(block.title, prose(width - 82)) + text(block.text, prose(width - 82));
    case 'card':
      return (
        50 +
        (has(block.title) ? text(block.title, width - 50, 18, 21.5) : 0) +
        (has(block.text) ? 8 + text(block.text, width - 50) : 0) +
        notes(block, width - 50) +
        sum(arr(block.blocks), (child) => inside(child, width - 50) + 8)
      );
    case 'card-grid': {
      const columns = cardColumns(block, width);
      const room = (width - 16 * (columns - 1)) / columns - 50;
      const cards = items.map(
        (item) =>
          50 +
          text(item.title, room, 17, 26) +
          (has(item.text) ? 8 + text(item.text, room) : 0) +
          notes(item, room),
      );
      return title + rows(cards, columns, 16);
    }
    case 'carousel':
      return rows(
        items.map(
          (item) => 65 + text(item.title, width - 66, 23, 28) + 8 + text(item.text, width - 66),
        ),
        1,
        8,
      );
    case 'grid': {
      const columns = gridColumns(block, width);
      const room = (width - 16 * (columns - 1)) / columns;
      return rows(
        arr(block.blocks).map((child) => inside(child, room)),
        columns,
        16,
      );
    }
    case 'split': {
      const sides = splitWidths(block, width);
      return rows(
        arr(block.blocks).map((child, i) => inside(child, sides[i % 2] as number)),
        2,
        16,
      );
    }
    case 'stack':
      return rows(
        arr(block.blocks).map((child) => inside(child, width)),
        1,
        16,
      );
    case 'comparison': {
      const room = (width - 16) / 2 - 50;
      const side = (value: Block): number =>
        82 + sum(arr(value.items), (item) => 18 + text(item, room - 24));
      return title + Math.max(side(obj(block.left)), side(obj(block.right)));
    }
    case 'table':
      return (
        title +
        table(
          arr(block.columns).map((head, c) => ({
            head: str(head),
            cells: (arr(block.rows) as unknown as unknown[][]).map((row) => str(row[c])),
          })),
          width,
          m,
        )
      );
    case 'data-table':
      return (
        title +
        12 +
        table(
          arr(block.columns).map((column, c) => ({
            fixed: true,
            whole: c === 0,
            head: str(column.label) || str(column.key),
            cells: arr(block.data).map((row) => str(row[str(column.key)])),
          })),
          width,
          m,
        )
      );
    case 'risk-matrix':
      return (
        title +
        53 +
        table(
          [
            { head: 'Area', fixed: true, cells: items.map((item) => str(item.area)) },
            { head: 'Likelihood', cells: items.map(() => ''), badge: true },
            { head: 'Impact', cells: items.map(() => ''), badge: true },
            { head: 'Note', fixed: true, cells: items.map((item) => str(item.note)) },
          ],
          width,
          m,
        )
      );
    case 'testimonial': {
      const columns = Math.max(1, Math.min(items.length, Math.floor((width + 16) / 288)));
      const room = (width - 16 * (columns - 1)) / columns - 50;
      const cards = items.map(
        (item) =>
          // The quotation mark above the words is a row of its own.
          82 +
          text(item.quote, room, 16, 25.6) +
          16 +
          Math.max(44, text(item.name, room - 56) + text(item.role, room - 56, 14, 20)),
      );
      return title + rows(cards, columns, 16);
    }
    case 'timeline':
      return (
        title +
        rows(
          items.map((item) => 24 + text(item.title, width - 32) + text(item.text, width - 32)),
          1,
          24,
        )
      );
    case 'kanban': {
      const columns = arr(block.columns);
      const across = kanbanColumns(block, width);
      const room = (width - 4 - 12 * (across - 1)) / across - 44;
      const stacks = columns.map((column) => {
        const cards = arr(block.cards)
          .filter((card) => card.column === column.id)
          .map(
            (card) =>
              25 +
              text(card.title, room) +
              (has(card.text) ? 6 + text(card.text, room) : 0) +
              (card.owner === undefined && card.tags === undefined ? 0 : 31),
          );
        return 45 + (cards.length === 0 ? 0 : 8 + rows(cards, 1, 8));
      });
      return title + 10 + rows(stacks, across, 12);
    }
    case 'accordion': {
      const columns = accordionColumns(block, width);
      const room = (width - 8 * (columns - 1)) / columns - 30;
      // Every section is open on a slide: its summary, then what it holds.
      const sections = items.map(
        (item) =>
          38 +
          text(item.text, room, 16, 23) +
          sum(arr(item.blocks), (child) => inside(child, room)),
      );
      return title + rows(sections, columns, 8);
    }
    case 'tabs':
      return (
        title +
        sum(
          items,
          (item) =>
            text(item.text, width - 14) +
            sum(arr(item.blocks), (child) => inside(child, width - 14)),
        )
      );
    case 'diff-summary':
      return (
        title +
        sum(items, (item) =>
          diffStacked(width)
            ? 44 + 22 * Math.max(0, m.lines(item.path, width - 24, 13, true) - 1) + 20
            : 40,
        )
      );
    case 'list':
      return title + sum(items, (item) => 20 + text(item.text, width - 24, 14, 22));
    case 'kpi': {
      const { columns } = kpiLayout(block, width);
      const room = (width - 16 * (columns - 1)) / columns - 46;
      const cards = items.map(
        (item) =>
          46 +
          text(item.label, room) +
          32 +
          (item.delta === undefined ? 0 : 38) +
          (has(item.caption) ? 8 + text(item.caption, room) : 0),
      );
      return title + rows(cards, columns, 16);
    }
    case 'api-endpoint': {
      const params = arr(block.params);
      const responses = arr(block.responses).length;
      const listed =
        params.length === 0
          ? 0
          : 46 +
            table(
              [
                { head: 'Name', cells: params.map((p) => str(p.name)) },
                { head: 'In', cells: params.map((p) => str(p.in)) },
                { head: 'Type', cells: params.map((p) => str(p.type)) },
                { head: 'Description', cells: params.map((p) => str(p.description)) },
              ],
              width - 50,
              m,
            );
      return (
        62 +
        (has(block.summary) ? 16 + text(block.summary, width - 50) : 0) +
        listed +
        (responses === 0 ? 0 : 32 + 41 * responses)
      );
    }
    case 'pricing': {
      // Plans are at least 240 px wide, so no more than this many share a row.
      const plans = arr(block.plans);
      const across = Math.max(1, Math.min(plans.length, Math.floor((width + 16) / 256)));
      const room = (width - 16 * (across - 1)) / across - 50;
      const heights = plans.map((plan) => {
        const features = Array.isArray(plan.features) ? (plan.features as unknown[]) : [];
        return (
          50 +
          text(plan.name, room, 17, 20) +
          12 +
          m.display +
          (has(plan.summary) ? 12 + text(plan.summary, room) : 0) +
          (features.length === 0
            ? 0
            : 13 + sum(features, (f) => text(f, room - 24, 15, 22)) + 9 * (features.length - 1))
        );
      });
      return title + 12 + rows(heights, across, 16);
    }
    case 'globe-3d':
    case 'product-3d':
    case 'terrain-3d': {
      const list = arr(block.layers ?? block.hotspots ?? block.annotations);
      const count = marks(
        list.map((item) => str(item.label)),
        width,
        22,
        m,
      );
      // The stage is never under 200 px; the caption and the marks follow it.
      return (
        title +
        200 +
        (has(block.summary) ? 16 + text(block.summary, width) : 0) +
        (count === 0 ? 0 : 16 + 22 * count + 6 * (count - 1))
      );
    }
    case 'heading':
      return text(block.text, width);
    case 'checklist':
      return title + sum(items, (item) => Math.max(24, text(item.text, width, 14, 20)));
    case 'steps':
      return (
        title +
        sum(items, (item) => text(item.title, width, 14, 20) + text(item.text, width, 14, 20))
      );
    case 'key-value':
      return (
        title +
        sum(items, (item) =>
          Math.max(text(item.key, width, 14, 20), text(item.value, width, 14, 20), 20),
        )
      );
    case 'terminal':
      return (
        title +
        sum(arr(block.lines), (line) => Math.max(1, m.lines(line.text, width, 14, true)) * 20)
      );
    case 'references':
      return title + sum(items, (item) => text(item.title, width, 14, 20));
    case 'schema-viewer':
      return title + 20 * arr(block.fields).length;
    case 'feature-matrix':
      return title + 20 * arr(block.rows).length;
    case 'metric-breakdown':
      return title + 16 * arr(block.parts).length;
    case 'test-results':
      return (
        title +
        sum(
          arr(block.suites),
          (suite) => 20 + sum(arr(suite.cases), (test) => text(test.name, width, 14, 20)),
        )
      );
    case 'people': {
      // Cards are at least this wide, so no more than this many share a row.
      const across = Math.max(1, Math.min(items.length, Math.floor((width + 12) / 150)));
      return (
        title +
        rows(
          items.map((item) => 40 + text(item.bio, width, 14, 20)),
          across,
          12,
        )
      );
    }
    case 'file-tree':
      return title + tree(items, width, m);
    case 'scene-3d':
    case 'network-3d':
    case 'scatter-3d':
    case 'bars-3d':
    case 'particles-3d':
    case 'shader-3d':
    case 'text-3d':
    case 'morph-3d':
    case 'timeline-3d':
    case 'model-3d':
    case 'point-cloud-3d':
      // The stage is never under 200 px.
      return 200;
    case 'diagram-panel':
      return title + chain(markup, width, m);
    default:
      return 0;
  }
}
