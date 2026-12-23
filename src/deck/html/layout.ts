/**
 * How the blocks of a slide are laid out: every column count, split direction
 * and column width is decided here, from the width of the slot. The fit
 * estimates measure these decisions and the stylesheet of the fixed stage draws
 * exactly the same ones; only the phone reflow is free to differ.
 */

import { advance, displaySize } from './face-widths.js';

export type Block = Record<string, unknown>;
export type Rule = [selector: string, declaration: string];

const str = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const arr = (value: unknown): Block[] => (Array.isArray(value) ? (value as Block[]) : []);

/** Where a line may break: at spaces, and between East Asian characters. */
export const TOKENS =
  /\s+|[\u2e80-\u9fff\uac00-\ud7af\uf900-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\uffef]+/gu;

/** The widest advances of the theme's faces, in px at 15 px. */
function wide(text: string): number {
  let width = 0;
  for (const char of text) width += advance(char, false, 'high');
  return (width * 15) / 1000;
}

const longest = (text: string): number =>
  Math.max(0, ...(text.match(TOKENS) ?? []).map((token) => wide(token.trim())));

/** Every string a block holds, its nested blocks included. */
function strings(value: unknown): string[] {
  if (typeof value === 'string' || typeof value === 'number') return [String(value)];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, held]) =>
    key === 'type' || key === 'id' ? [] : strings(held),
  );
}

/** The most columns, up to `most`, in which every item still gets what `fits` asks. */
export function widest(most: number, fits: (columns: number) => boolean): number {
  for (let columns = Math.max(1, most); columns > 1; columns -= 1) {
    if (fits(columns)) return columns;
  }
  return 1;
}

const each = (width: number, columns: number, gap: number): number =>
  (width - gap * (columns - 1)) / columns;

/** The gap between grid cells, split sides and stacked blocks on the stage. */
export const GAP = 16;
const KANBAN_GAP = 12;

/** A split is always side by side on the stage, at the shares its ratio names. */
export function splitWidths(block: Block, width: number): [number, number] {
  const left = block.ratio === 'wide-left' ? 2 / 3 : block.ratio === 'wide-right' ? 1 / 3 : 0.5;
  return [(width - GAP) * left, (width - GAP) * (1 - left)];
}

/** The narrowest a grid cell may be for what it holds. */
function cellMinimum(child: Block): number {
  const word = Math.max(0, ...strings(child).map(longest)) * 1.15 + 48;
  // A figure never breaks, and is set much larger than the words.
  const figure =
    child.type === 'kpi'
      ? (Math.max(0, ...arr(child.items).map((item) => wide(str(item.value)))) * FIGURE_LEAST) /
          15 +
        46
      : 0;
  return Math.max(140, word, figure);
}

/** The smallest a key figure is set to fit its card. */
export const FIGURE_LEAST = 28;

/** The columns asked for, or fewer where a cell would be too narrow to read. */
export function gridColumns(block: Block, width: number): number {
  const wanted = typeof block.columns === 'number' ? block.columns : 3;
  const least = Math.max(140, ...arr(block.blocks).map(cellMinimum));
  return widest(wanted, (n) => each(width, n, GAP) >= least);
}

/**
 * Board columns side by side while each stays readable, and in even rows when
 * they cannot all share one.
 */
export function kanbanColumns(block: Block, width: number): number {
  const count = Math.max(1, arr(block.columns).length);
  const word = Math.max(
    0,
    ...arr(block.cards).flatMap((card) => strings(card).map(longest)),
    ...arr(block.columns).map((column) => longest(str(column.title)) * 1.2),
  );
  const least = Math.max(150, word * 1.15 + 48);
  const across = widest(count, (n) => each(width, n, KANBAN_GAP) >= least);
  return Math.ceil(count / Math.ceil(count / across));
}

/** Below this width the columns of a change list cannot sit beside its paths. */
export const diffStacked = (width: number): boolean => width < 760;

export const accordionColumns = (block: Block, width: number): number =>
  arr(block.items).length >= 3 && width >= 520 ? 2 : 1;

/** Cells of a KPI row: as many as hold every value and label word. */
export function kpiLayout(
  block: Block,
  width: number,
): { columns: number; inner: number; figure?: number } {
  const items = arr(block.items);
  // East Asian characters are a full em each at the larger value sizes.
  const widest15 = Math.max(
    0,
    ...items.map((item) => {
      const text = str(item.value);
      return wide(text) * (/[\u2e80-\uffef]/u.test(text) ? 1.17 : 1);
    }),
  );
  const inner = (columns: number): number => each(width, columns, GAP) - 46;
  const columns = widest(
    Math.min(items.length, Math.floor((width + GAP) / (230 + GAP))),
    (n) => (widest15 * FIGURE_LEAST) / 15 <= inner(n),
  );
  // A figure too wide for its card at the theme's size is set smaller.
  const size = widest15 > 0 ? Math.floor((inner(columns) * 15) / widest15) : displaySize();
  const figure = size < displaySize() ? Math.max(size, FIGURE_LEAST) : undefined;
  return { columns, inner: inner(columns), ...(figure === undefined ? {} : { figure }) };
}

/** The largest and smallest figure of a stat, and the padding its cell takes. */
export const FIGURE = { most: 40, least: 24, padding: 34 } as const;

/**
 * As many cells as hold every value at full size; a narrow slot keeps two
 * columns by setting the figure smaller rather than stacking them all.
 */
export function statLayout(
  block: Block,
  width: number,
): { columns: number; inner: number; size: number } {
  const items = arr(block.items);
  // Per px of type: East Asian glyphs are a full em in every face a theme sets.
  const value = Math.max(
    0,
    ...items.map((item) => {
      const text = str(item.value);
      return (wide(text) / 15) * (/[\u2e80-\uffef]/u.test(text) ? 1.17 : 1.1);
    }),
  );
  const inner = (columns: number): number => width / columns - FIGURE.padding;
  const most = Math.min(items.length, Math.floor(width / 150));
  let columns = widest(most, (n) => value * FIGURE.most <= inner(n));
  if (columns < 2 && most >= 2 && value * FIGURE.least <= inner(2)) columns = 2;
  const room = inner(columns);
  const size = Math.max(
    FIGURE.least,
    Math.min(FIGURE.most, Math.floor(room / Math.max(value, 0.01))),
  );
  return { columns, inner: room, size };
}

export function peopleLayout(block: Block, width: number): { columns: number; inner: number } {
  const count = Math.max(arr(block.items).length, 1);
  const columns = Math.max(1, Math.min(count, Math.floor((width + 12) / 212)));
  return { columns, inner: each(width, columns, 12) - 30 };
}

/** Card grids: up to three across, fewer where a word would be broken. */
export function cardColumns(block: Block, width: number, slack = 1.05): number {
  const items = arr(block.items);
  const word = Math.max(
    0,
    ...items.map((item) =>
      Math.max(longest(str(item.title)) * 1.25, longest(str(item.text)) * 1.1),
    ),
  );
  return widest(Math.min(items.length, 3), (n) => {
    const inner = each(width, n, GAP) - 50;
    return inner >= Math.max(word * slack, 110);
  });
}

/** The blocks nested in `block`, each with the width of the slot it is drawn in. */
export function childSlots(block: Block, width: number): { child: Block; width: number }[] {
  const at = (child: Block, room: number) => ({ child, width: room });
  const direct = arr(block.blocks);
  const inItems = arr(block.items).flatMap((item) => arr(item.blocks));
  switch (block.type) {
    case 'split': {
      const sides = splitWidths(block, width);
      return direct.map((child, i) => at(child, sides[i % 2] as number));
    }
    case 'grid': {
      const room = each(width, gridColumns(block, width), GAP);
      return direct.map((child) => at(child, room));
    }
    case 'card':
      return direct.map((child) => at(child, width - 50));
    case 'accordion': {
      const room = each(width, accordionColumns(block, width), 8) - 30;
      return inItems.map((child) => at(child, room));
    }
    case 'tabs':
      return inItems.map((child) => at(child, width - 48));
    case 'carousel':
      return inItems.map((child) => at(child, width - 66));
    default:
      return [...direct, ...inItems].map((child) => at(child, width));
  }
}

const CONTAINERS: ReadonlySet<string> = new Set(['split', 'grid', 'stack', 'accordion', 'tabs']);
const NESTED: ReadonlySet<string> = new Set([
  'text',
  'rich-text',
  'list',
  'card',
  'callout',
  'alert',
  'table',
  'kpi',
  'kanban',
  'diff-summary',
  'comparison',
]);

export const holdsBlocks = (block: Block): boolean => childSlots(block, 1000).length > 0;

/**
 * Whether the estimates have been checked in a browser for what `block` holds:
 * one level of the usual containers around the usual blocks. Anything else is
 * reported as tight and never refused.
 */
export function measuredNesting(block: Block): boolean {
  const children = childSlots(block, 1000);
  if (children.length === 0) return true;
  return (
    CONTAINERS.has(str(block.type)) &&
    children.every(({ child }) => NESTED.has(str(child.type)) && !holdsBlocks(child))
  );
}

const VALID_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;

/** A copy of `block` in which every nested block has an id the stylesheet can name. */
export function identified(block: Block, prefix: string): Block {
  let count = 0;
  const walk = (value: Block): Block => {
    const named = (child: Block): Block => {
      count += 1;
      const id = VALID_ID.test(str(child.id)) ? str(child.id) : `${prefix}-n${count}`;
      return walk({ ...child, id });
    };
    return {
      ...value,
      ...(Array.isArray(value.blocks) ? { blocks: arr(value.blocks).map(named) } : {}),
      ...(Array.isArray(value.items)
        ? {
            items: arr(value.items).map((item) =>
              Array.isArray(item?.blocks) ? { ...item, blocks: arr(item.blocks).map(named) } : item,
            ),
          }
        : {}),
    };
  };
  return walk(block);
}

const across = (columns: number): string =>
  `grid-template-columns:repeat(${columns},minmax(0,1fr))!important`;

/** A change list in a narrow slot: the path on a line of its own, the counts under it. */
function stackedDiff(self: string): Rule[] {
  return [
    [`${self} :is(table,tbody,caption)`, 'display:block'],
    [
      `${self} thead`,
      'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)',
    ],
    [
      `${self} tbody tr`,
      'display:flex;flex-wrap:wrap;align-items:center;column-gap:12px;row-gap:4px;padding:8px 12px;border-bottom:1px solid var(--ak-color-border)',
    ],
    [`${self} tbody :is(th,td)`, 'display:block;padding:0;border:0;line-height:24px'],
    [`${self} tbody th`, 'flex:0 0 100%;line-height:22px;text-align:left;white-space:normal'],
  ];
}

/** The rules that make the stage draw the layout decided for `block` at `width`. */
export function layoutRules(block: Block, width: number, self = '.ak-widget>*'): Rule[] {
  const rules: Rule[] = [];
  switch (block.type) {
    case 'card-grid':
      rules.push([`${self} .ak-grid`, across(cardColumns(block, width))]);
      break;
    case 'stats': {
      const { columns, size } = statLayout(block, width);
      rules.push([`${self} .ak-stats`, across(columns)]);
      rules.push([`${self} .ak-stat dd`, `white-space:nowrap;font-size:${size}px`]);
      break;
    }
    case 'people':
      rules.push([`${self} .ak-people`, across(peopleLayout(block, width).columns)]);
      break;
    case 'accordion': {
      const columns = accordionColumns(block, width);
      if (columns > 1) {
        rules.push([self, `display:grid;align-content:start;align-items:start;${across(columns)}`]);
      }
      break;
    }
    case 'kpi': {
      const { columns, figure } = kpiLayout(block, width);
      rules.push([`${self} .ak-kpi-grid`, across(columns)]);
      const size = figure === undefined ? '' : `;font-size:${figure}px`;
      rules.push([`${self} .ak-kpi-value`, `white-space:nowrap${size}`]);
      break;
    }
    case 'grid':
      rules.push([self, across(gridColumns(block, width))]);
      break;
    case 'split': {
      const [left, right] = splitWidths(block, width).map((side) => Math.round(side));
      rules.push([
        self,
        `grid-template-columns:minmax(0,${left}fr) minmax(0,${right}fr)!important`,
      ]);
      break;
    }
    case 'kanban':
      rules.push([`${self} .ak-kanban-cols`, across(kanbanColumns(block, width))]);
      break;
    case 'diff-summary':
      if (diffStacked(width)) rules.push(...stackedDiff(self));
      break;
  }
  for (const { child, width: room } of childSlots(block, width)) {
    rules.push(...layoutRules(child, room, `[data-ak-id="${str(child.id)}"]`));
  }
  return rules;
}
