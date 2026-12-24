/**
 * Blocks inside blocks, and the two blocks whose own layout depends on the slot,
 * at the widths of a full, a half and a story slot.
 */

import { blockDeck } from './deck-blocks.js';

type Block = Record<string, unknown>;

export const NESTED_FRAMES = {
  full: [1120, 456],
  half: [544, 456],
  story: [496, 336],
} as const;

const many = <T>(count: number, make: (i: number) => T): T[] =>
  Array.from({ length: count }, (_, i) => make(i));

const list = (items: number): Block => ({
  type: 'list',
  items: many(items, () => ({ text: 'Every region now ships on Friday without a manual step' })),
});
const short = (items: number): Block => ({
  type: 'list',
  items: many(items, (i) => ({ text: `Freeze the branch ${i + 1}` })),
});
const card: Block = { type: 'card', title: 'Why', text: 'Fewer pages at night.' };
const long: Block = {
  type: 'card',
  title: 'Why it matters',
  text: 'A frozen branch keeps the release small, so that one person can read every change in it, find the one that broke the build and take it out again without holding back the rest of the team.',
};
const callout: Block = {
  type: 'callout',
  tone: 'info',
  title: 'Before the release',
  text: 'Check the dashboard and tell the support team.',
};
const text: Block = {
  type: 'text',
  text: 'Customers can now finish this step without contacting our support team. '.repeat(3),
};
const table = (rows: number): Block => ({
  type: 'table',
  columns: ['Area', 'Owner', 'Status'],
  rows: many(rows, (i) => [`Billing ${i}`, 'Ana Lim', 'On track']),
});
const kpi = (label: string): Block => ({ type: 'kpi', items: [{ label, value: '12,480' }] });
const LABELS = ['Active users', 'New teams', 'Deploys', 'Rollbacks', 'Regions', 'Alerts'];
const kpis = (count: number): Block[] => many(count, (i) => kpi(LABELS[i % 6] as string));

const NAMES = ['Backlog', 'To do', 'Doing', 'Review', 'QA', 'Done'];
export const kanban = (columns: number, cards: number): Block => ({
  type: 'kanban',
  columns: NAMES.slice(0, columns).map((title, i) => ({ id: `c${i}`, title })),
  cards: many(cards, (i) => ({ column: `c${i % columns}`, title: `Task ${i + 1}` })),
});

export const PATHS = {
  ordinary: ['src/deck/html/compile.ts', 'src/cli.ts', 'docs/slides.md'],
  long: ['src/a/very/long/module/path/file-0.ts', 'tests/browser/deck-fit-sweep.spec.ts'],
} as const;
export const diff = (paths: readonly string[], files: number): Block => ({
  type: 'diff-summary',
  items: many(files, (i) => ({
    path: paths[i % paths.length],
    status: 'modified',
    additions: 1234,
    deletions: 56,
  })),
});

const split = (left: Block, right: Block, ratio?: string): Block => ({
  type: 'split',
  ...(ratio ? { ratio } : {}),
  blocks: [left, right],
});
const sections = (type: 'accordion' | 'tabs', count: number, child: Block): Block => ({
  type,
  items: many(count, (i) => ({ title: `Step ${i + 1}`, blocks: [child] })),
});
const grid = (blocks: Block[], columns = 3): Block => ({ type: 'grid', columns, blocks });

export interface Nested {
  name: string;
  block: Block;
}

const RATIOS = [undefined, 'wide-left', 'wide-right'] as const;

export const NESTED: readonly Nested[] = [
  ...RATIOS.flatMap((ratio) => [
    ...([3, 6, 8] as const).map((n) => ({
      name: `split ${ratio ?? 'even'} list ${n} + card`,
      block: split(list(n), card, ratio),
    })),
    {
      name: `split ${ratio ?? 'even'} short list + long card`,
      block: split(short(3), long, ratio),
    },
    { name: `split ${ratio ?? 'even'} table + callout`, block: split(table(4), callout, ratio) },
    { name: `split ${ratio ?? 'even'} kanban + text`, block: split(kanban(3, 3), text, ratio) },
    {
      name: `split ${ratio ?? 'even'} diff + card`,
      block: split(diff(PATHS.long, 3), card, ratio),
    },
    {
      name: `split ${ratio ?? 'even'} kpi + comparison`,
      block: split(kpi('Deploys'), comparison(), ratio),
    },
  ]),
  ...(['accordion', 'tabs'] as const).flatMap((type) =>
    [2, 3, 4].flatMap((count) => [
      { name: `${type} ${count} of lists`, block: sections(type, count, short(3)) },
      { name: `${type} ${count} of tables`, block: sections(type, count, table(2)) },
      { name: `${type} ${count} of text`, block: sections(type, count, text) },
    ]),
  ),
  ...[2, 3, 5, 6, 9].map((n) => ({ name: `grid of ${n} kpis`, block: grid(kpis(n)) })),
  ...[3, 6].map((n) => ({ name: `grid of ${n} cards`, block: grid(many(n, () => card)) })),
  ...[2, 4].map((n) => ({
    name: `stack of ${n}`,
    block: { type: 'stack', blocks: many(n, (i) => (i % 2 ? table(3) : callout)) },
  })),
  ...Object.entries(PATHS).flatMap(([kind, paths]) =>
    [1, 3, 6].map((n) => ({ name: `diff ${kind} ${n}`, block: diff(paths, n) })),
  ),
  ...[3, 6].flatMap((columns) =>
    [1, 2, 6, 7, 9, 12]
      .filter((cards) => cards >= (columns === 6 ? 6 : 1))
      .map((cards) => ({ name: `kanban ${columns}x${cards}`, block: kanban(columns, cards) })),
  ),
  // Combinations nothing measures: these only ever warn.
  { name: 'split in split', block: split(split(card, card), callout) },
  { name: 'grid in stack', block: { type: 'stack', blocks: [grid(kpis(3))] } },
];

function comparison(): Block {
  return {
    type: 'comparison',
    left: { label: 'Before', items: ['Manual step', 'Night pages'] },
    right: { label: 'After', items: ['Automatic', 'Quiet nights'] },
  };
}

export function nestedDeck(block: Block, frame: readonly [number, number], theme: string) {
  const deck = blockDeck(block) as {
    slides: { objects: Record<string, unknown>[] }[];
  };
  const object = deck.slides[0]?.objects[1];
  if (object) object.frame = { x: 40, y: 40, w: frame[0], h: frame[1] };
  return { ...deck, theme };
}
