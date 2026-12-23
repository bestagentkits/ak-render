/**
 * Ordinary slides an author writes: each must be accepted as it stands, and
 * its height estimate must stay close to what a browser draws.
 */

type Block = Record<string, unknown>;

const many = <T>(count: number, make: (i: number) => T): T[] =>
  Array.from({ length: count }, (_, i) => make(i));
const pick = (list: readonly string[], i: number): string => list[i % list.length] as string;

const NAMES = ['Ana Lim', 'Minh Tran', 'Priya Shah', 'Jonas Weber', 'Lucía Gómez', 'Kenji Sato'];
const ROLES = ['Product lead', 'Staff engineer', 'Designer', 'Support manager'];
const AREAS = ['Billing', 'Onboarding', 'Search', 'Exports', 'Mobile', 'Sign-in'];
const NOTE = 'Customers can now finish onboarding without contacting support.';

const testResults = (cases: number): Block => ({
  type: 'test-results',
  suites: [
    { name: 'unit', cases: many(cases, () => ({ name: 'renders a deck', status: 'pass' })) },
  ],
});
const riskMatrix = (rows: number): Block => ({
  type: 'risk-matrix',
  items: many(rows, (i) => ({
    area: pick(AREAS, i),
    impact: 'high',
    likelihood: 'low',
    note: NOTE,
  })),
});
const cardGrid = (count: number): Block => ({
  type: 'card-grid',
  items: many(count, (i) => ({ title: pick(AREAS, i), text: 'Ships to every region this week.' })),
});
const testimonials = (count: number): Block => ({
  type: 'testimonial',
  items: many(count, (i) => ({
    quote: 'We moved in an afternoon and have not looked back.',
    name: pick(NAMES, i),
    role: pick(ROLES, i),
  })),
});
const people = (count: number): Block => ({
  type: 'people',
  items: many(count, (i) => ({ name: pick(NAMES, i), role: pick(ROLES, i) })),
});
const architecture: Block = {
  type: 'diagram-panel',
  spec: {
    schema_version: 1,
    diagram_type: 'architecture',
    meta: { title: 'Services' },
    components: ['Gateway', 'Auth service', 'Billing', 'Ledger database', 'Queue'].map(
      (label, i) => ({ id: `n${i}`, label }),
    ),
    connections: many(4, (i) => ({ from: `n${i}`, to: `n${i + 1}` })),
  },
};

export interface Ordinary {
  name: string;
  block: Block;
  /** The half column of a comparison slide rather than the body of a content slide. */
  half?: boolean;
}

const fiveOf = (type: 'steps' | 'tabs'): Record<string, unknown> => ({
  type,
  title: 'How we ship',
  items: ['Plan', 'Build', 'Test', 'Ship', 'Learn'].map((title) => ({
    title,
    text: 'Agree what done means.',
  })),
});

const stats = (count: number): Record<string, unknown> => ({
  type: 'stats',
  items: [
    { label: 'Revenue', value: '$1.2M' },
    { label: 'Activation', value: '98%' },
    { label: 'Latency', value: '42 ms' },
  ].slice(0, count),
});

export const ORDINARY: readonly Ordinary[] = [
  { name: 'two test cases', block: testResults(2) },
  { name: 'three test cases', block: testResults(3) },
  { name: 'four risk rows', block: riskMatrix(4) },
  { name: 'five risk rows', block: riskMatrix(5) },
  { name: 'three cards in a half column', block: cardGrid(3), half: true },
  { name: 'six cards', block: cardGrid(6) },
  { name: 'seven cards', block: cardGrid(7) },
  { name: 'eight cards', block: cardGrid(8) },
  { name: 'three testimonials', block: testimonials(3) },
  { name: 'four testimonials', block: testimonials(4) },
  { name: 'five testimonials', block: testimonials(5) },
  { name: 'four people', block: people(4) },
  { name: 'five people', block: people(5) },
  { name: 'eight people', block: people(8) },
  { name: 'a five node architecture', block: architecture },
  { name: 'five titled steps', block: fiveOf('steps') },
  { name: 'five titled tabs', block: fiveOf('tabs') },
  { name: 'three stats in a half column', block: stats(3), half: true },
];

export function ordinaryDeck({ block, half }: Ordinary): Record<string, unknown> {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Ordinary' },
    slides: [
      {
        id: 'a',
        layout: half ? 'comparison' : 'title-content',
        objects: [
          { type: 'text', slot: 'title', text: 'This week' },
          { type: 'block', slot: half ? 'left' : 'body', block },
          ...(half ? [{ type: 'text', slot: 'right', text: 'Next\nShip the rest.' }] : []),
        ],
      },
    ],
  };
}
