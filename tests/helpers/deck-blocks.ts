/**
 * One example of every block type a slide admits, at three content sizes.
 * The fit estimate is measured against these in a real browser.
 */

import { readFileSync } from 'node:fs';
import { parseSpec } from '../../src/spec/parse.js';

export const SIZES = ['small', 'typical', 'long'] as const;
export type Size = (typeof SIZES)[number];
type Block = Record<string, unknown>;

const PICK = { small: 0, typical: 1, long: 2 } as const;
const WORDS = 'latency budget holds across regions while teams ship every single week '.split(' ');

export function words(count: number): string {
  return Array.from({ length: count }, (_, i) => WORDS[i % WORDS.length])
    .join(' ')
    .trim();
}

const list = <T>(count: number, make: (i: number) => T): T[] =>
  Array.from({ length: count }, (_, i) => make(i));

const TEXT_BLOCKS: Record<string, (n: number, items: number) => Block> = {
  heading: (n) => ({ text: words(n) }),
  text: (n) => ({ text: words(n * 6) }),
  'rich-text': (n, c) => ({ text: list(c, () => words(n * 2)).join('\n\n') }),
  quote: (n) => ({ text: words(n * 5), cite: words(3) }),
  code: (n, c) => ({
    title: 'run.sh',
    text: list(c * 2, (i) => `step ${i}: ${words(n)}`).join('\n'),
  }),
  badge: () => ({ text: 'Stable', tone: 'success' }),
  kbd: (_, c) => ({ keys: list(Math.min(c, 6), (i) => `K${i}`) }),
  icon: (n) => ({ icon: 'rocket', label: words(n) }),
  card: (n) => ({ title: words(3), text: words(n * 5) }),
  alert: (n) => ({ tone: 'warning', title: words(4), text: words(n * 5) }),
  callout: (n) => ({ tone: 'info', title: words(4), text: words(n * 5) }),
  stats: (_, c) => ({
    title: words(3),
    items: list(c, (i) => ({ label: words(2), value: `${i}.4%` })),
  }),
  progress: (n) => ({ label: words(n), value: 40 }),
  steps: (n, c) => ({
    title: words(3),
    items: list(c, () => ({ title: words(3), text: words(n) })),
  }),
  timeline: (n, c) => ({
    title: words(3),
    items: list(c, (i) => ({ when: `Q${i + 1}`, title: words(3), text: words(n) })),
  }),
  list: (n, c) => ({ title: words(3), items: list(c, () => ({ text: words(n), badge: 'new' })) }),
  'card-grid': (n, c) => ({
    title: words(3),
    items: list(c, () => ({ title: words(3), text: words(n) })),
  }),
  table: (n, c) => ({
    title: words(3),
    columns: ['Service', 'Owner', 'Status', 'Notes'],
    rows: list(c, (i) => [`api-${i}`, words(2), 'ok', words(n)]),
  }),
  'data-table': (n, c) => ({
    title: words(3),
    columns: [
      { key: 'name', label: 'Service' },
      { key: 'note', label: 'Notes' },
    ],
    data: list(c, (i) => ({ name: `api-${i}`, note: words(n) })),
  }),
  comparison: (n, c) => ({
    title: words(3),
    left: { label: words(2), items: list(c, () => words(n)) },
    right: { label: words(2), items: list(c, () => words(n)) },
  }),
  'risk-matrix': (n, c) => ({
    title: words(3),
    items: list(c, () => ({ area: words(2), impact: 'high', likelihood: 'low', note: words(n) })),
  }),
  checklist: (n, c) => ({
    title: words(3),
    items: list(c, (i) => ({ text: words(n), done: i % 2 === 0 })),
  }),
  kpi: (n, c) => ({
    title: words(3),
    items: list(c, () => ({ label: words(2), value: '99.98%', delta: '+0.4', caption: words(n) })),
  }),
  'key-value': (n, c) => ({
    title: words(3),
    items: list(c, () => ({ key: words(2), value: words(n) })),
  }),
  terminal: (n, c) => ({
    title: 'shell',
    lines: list(c, () => ({ kind: 'output', text: words(n) })),
  }),
  'file-tree': (n, c) => ({
    title: words(3),
    items: list(c, (i) => ({
      path: `src/area-${i % 3}/file-${i}.ts`,
      status: 'added',
      note: words(n),
    })),
  }),
  'diff-summary': (_, c) => ({
    title: words(3),
    items: list(c, (i) => ({
      path: `src/file-${i}.ts`,
      status: 'modified',
      additions: 4,
      deletions: 1,
    })),
  }),
  kanban: (n, c) => ({
    title: words(3),
    columns: [
      { id: 'todo', title: 'To do' },
      { id: 'doing', title: 'Doing' },
      { id: 'done', title: 'Done' },
    ],
    cards: list(c, (i) => ({
      title: words(3),
      column: ['todo', 'doing', 'done'][i % 3],
      text: words(n),
      owner: 'Lan',
    })),
  }),
  roadmap: (n, c) => ({
    title: words(3),
    periods: ['Q1', 'Q2', 'Q3', 'Q4'],
    items: list(c, () => ({
      title: words(Math.min(n, 8)),
      start: 'Q1',
      end: 'Q2',
      status: 'active',
    })),
  }),
  pricing: (n, c) => ({
    title: words(3),
    plans: list(Math.min(c, 4), (i) => ({
      name: `Plan ${i}`,
      price: 10 * i,
      currency: 'USD',
      period: 'month',
      summary: words(n),
      features: list(c, () => words(3)),
    })),
  }),
  'feature-matrix': (_, c) => ({
    title: words(3),
    plans: ['Free', 'Team'],
    rows: list(c, () => ({ feature: words(4), values: [true, false] })),
  }),
  testimonial: (n, c) => ({
    title: words(3),
    items: list(Math.min(c, 9), () => ({ quote: words(n * 3), name: 'Lan', role: words(3) })),
  }),
  people: (n, c) => ({
    title: words(3),
    items: list(Math.min(c, 24), () => ({ name: 'Lan Tran', role: words(3), bio: words(n) })),
  }),
  references: (_, c) => ({
    title: words(3),
    items: list(c, (i) => ({
      id: `r${i}`,
      title: words(8),
      authors: words(3),
      source: words(2),
      year: 2026,
    })),
  }),
  'metric-breakdown': (_, c) => ({
    title: words(3),
    parts: list(c, (i) => ({ label: words(2), value: 10 + i })),
  }),
  'test-results': (n, c) => ({
    title: words(3),
    suites: [
      {
        name: 'unit',
        cases: list(c, (i) => ({
          name: words(4),
          status: i === 0 ? 'fail' : 'pass',
          message: words(n),
        })),
      },
    ],
  }),
  'api-endpoint': (n, c) => ({
    method: 'POST',
    path: '/v1/render',
    summary: words(n),
    params: list(c, (i) => ({ name: `p${i}`, in: 'query', type: 'string', description: words(n) })),
    responses: [{ status: 200, description: words(n) }],
  }),
  'schema-viewer': (n, c) => ({
    title: words(3),
    fields: list(c, (i) => ({ path: `spec.field${i}`, type: 'string', description: words(n) })),
  }),
  accordion: (n, c) => ({
    title: words(3),
    items: list(c, () => ({ title: words(4), text: words(n * 2) })),
  }),
  tabs: (n, c) => ({
    title: words(3),
    items: list(c, () => ({ title: words(2), text: words(n * 2) })),
  }),
  carousel: (n, c) => ({
    ariaLabel: words(3),
    items: list(c, () => ({ title: words(3), text: words(n * 2) })),
  }),
  stack: (n, c) => ({ blocks: list(c, () => ({ type: 'text', text: words(n * 3) })) }),
  grid: (n, c) => ({
    columns: 3,
    blocks: list(c, () => ({ type: 'card', title: words(2), text: words(n * 2) })),
  }),
  split: (n) => ({
    blocks: [
      { type: 'text', text: words(n * 8) },
      { type: 'callout', tone: 'info', title: words(3), text: words(n * 4) },
    ],
  }),
  divider: (n) => ({ label: words(Math.min(n, 4)) }),
  'diagram-panel': (n, c) => ({
    title: words(3),
    spec: {
      schema_version: 1,
      diagram_type: 'architecture',
      meta: { title: 'Flow' },
      components: list(Math.max(c, 2), (i) => ({ id: `n${i}`, label: words(Math.min(n, 3)) })),
      connections: list(Math.max(c, 2) - 1, (i) => ({ from: `n${i}`, to: `n${i + 1}` })),
    },
  }),
};

const THREE: Record<string, string> = {
  'scene-3d': 'scene-3d-basic',
  'globe-3d': 'globe-3d-routes',
  'network-3d': 'network-3d-basic',
  'scatter-3d': 'scatter-3d-basic',
  'bars-3d': 'bars-3d-stacked',
  'particles-3d': 'particles-3d-seeds',
  'shader-3d': 'shader-3d-presets',
  'text-3d': 'text-3d-hero',
  'product-3d': 'product-3d-speaker',
  'morph-3d': 'morph-3d-shapes',
  'timeline-3d': 'timeline-3d-space',
  'terrain-3d': 'terrain-3d-alpine',
  'model-3d': 'model-3d-crate',
  'point-cloud-3d': 'point-cloud-3d-depot',
};

function threeBlock(type: string): Block {
  const spec = parseSpec(readFileSync(`fixtures/3d/${THREE[type]}.yaml`, 'utf8')) as {
    blocks: Block[];
  };
  const block = spec.blocks.find((b) => b.type === type);
  if (block === undefined) throw new Error(`no ${type} in its fixture`);
  const { on: _on, bind: _bind, id: _id, ...rest } = block;
  return rest;
}

export const ADMITTED_EXAMPLES: readonly string[] = [
  ...Object.keys(TEXT_BLOCKS),
  ...Object.keys(THREE),
];

/** A block of `type`; 3D blocks have one real fixture, used for every size. */
export function exampleBlock(type: string, size: Size): Block {
  if (type in THREE) return threeBlock(type);
  const n = [3, 8, 30][PICK[size]] as number;
  const items = [2, 4, 14][PICK[size]] as number;
  const make = TEXT_BLOCKS[type];
  if (make === undefined) throw new Error(`no example for ${type}`);
  return { type, ...make(n, items) };
}

/** The deck that puts one block under a title. */
export function blockDeck(block: Block): Record<string, unknown> {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Fit' },
    slides: [
      {
        id: 'a',
        layout: 'title-content',
        objects: [
          { type: 'text', text: 'Title' },
          { type: 'block', block },
        ],
      },
    ],
  };
}
