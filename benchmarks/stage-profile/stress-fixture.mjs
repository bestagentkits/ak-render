/**
 * The compose-to-publish stress fixture: 15 stories in 68 authored blocks.
 *
 * Built in code rather than committed as YAML so its shape is explicit and its
 * size is easy to change, and built deterministically (a fixed-seed generator,
 * no clock, no Math.random) so every run compiles the same bytes.
 *
 * Shape: a hero, a lead paragraph, then 15 sections, each holding one
 * story and the blocks below, for 68 authored blocks in total:
 *
 *   4 data tables over a 200-row dataset (the per-dataset row ceiling)
 *  12 charts, including edge cases: a single point, all zeros, negative
 *     values, 200 points, a heatmap and a waterfall
 *   8 stats, 6 callouts and 6 code blocks
 */

export const STRESS_FIXTURE_ID = 'stress-15-stories-68-blocks';

/** Park-Miller LCG: deterministic and good enough for synthetic numbers. */
function generator(seed) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

const REGIONS = ['north', 'south', 'east', 'west', 'central'];
const STATUSES = ['pass', 'fail', 'flaky'];

function rows(count, random) {
  return Array.from({ length: count }, (_, index) => ({
    run: `run-${String(index + 1).padStart(3, '0')}`,
    region: REGIONS[index % REGIONS.length],
    status: STATUSES[index % STATUSES.length],
    latency: Math.round(40 + random() * 900),
    cost: Math.round(random() * 10_000) / 100,
    delta: Math.round((random() - 0.5) * 2000) / 10,
    tokens: Math.round(1000 + random() * 120_000),
    day: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][index % 7],
    hour: `${String((index * 5) % 24).padStart(2, '0')}:00`,
  }));
}

const CHARTS = [
  {
    kind: 'line',
    title: 'Latency across 200 runs',
    dataRef: 'runs',
    x: { field: 'run' },
    y: { field: 'latency', format: 'duration' },
  },
  {
    kind: 'bar',
    title: 'Tokens by region',
    dataRef: 'runs',
    x: { field: 'region' },
    y: { field: 'tokens', format: 'compact' },
  },
  {
    kind: 'stacked-bar',
    title: 'Tokens by region and status',
    dataRef: 'runs',
    x: { field: 'region' },
    y: { field: 'tokens', format: 'compact' },
    series: { field: 'status' },
  },
  {
    kind: 'scatter',
    title: 'Latency against cost',
    dataRef: 'runs',
    x: { field: 'latency', format: 'duration' },
    y: { field: 'cost', format: 'currency', currency: 'USD' },
  },
  {
    kind: 'histogram',
    title: 'Latency distribution',
    dataRef: 'runs',
    x: { field: 'latency', format: 'duration' },
    bins: 12,
  },
  {
    kind: 'heatmap',
    title: 'Runs by day and hour',
    dataRef: 'runs',
    x: { field: 'day' },
    y: { field: 'hour' },
    value: { field: 'tokens', format: 'compact' },
  },
  {
    kind: 'bar',
    title: 'Signed deltas',
    dataRef: 'runs',
    x: { field: 'run' },
    y: { field: 'delta' },
  },
  {
    kind: 'area',
    title: 'Cumulative cost',
    dataRef: 'runs',
    x: { field: 'run' },
    y: { field: 'cost', format: 'currency', currency: 'USD' },
  },
  { kind: 'bar', title: 'One point', labels: ['Only'], series: [{ label: 'Value', values: [42] }] },
  {
    kind: 'line',
    title: 'All zeros',
    labels: ['A', 'B', 'C', 'D'],
    series: [{ label: 'Zero', values: [0, 0, 0, 0] }],
  },
  {
    kind: 'waterfall',
    title: 'Budget bridge',
    labels: ['Start', 'Hiring', 'Cloud', 'Savings', 'End'],
    series: [{ label: 'Change', values: [120, 40, 25, -60, 125] }],
  },
  {
    kind: 'donut',
    title: 'Status share',
    labels: ['Pass', 'Fail', 'Flaky'],
    series: [{ label: 'Runs', values: [134, 33, 33] }],
  },
];

const PARAGRAPH =
  'Operators who moved request handling to the edge report the same pattern: latency fell first, then the incident count. The trade was predictability, not savings, and every rollout step kept a written rollback.';

/** The stress Page Spec as an object. */
export function stressSpec() {
  const random = generator(97);
  const dataset = rows(200, random);
  const extras = CHARTS.map((chart) => ({ type: 'chart', ...chart }));
  for (let index = 0; index < 4; index += 1) {
    extras.push({
      type: 'data-table',
      title: `Runs, table ${index + 1}`,
      dataRef: 'runs',
      columns: [
        { key: 'run', label: 'Run' },
        { key: 'region', label: 'Region' },
        { key: 'status', label: 'Status', type: 'badge' },
        { key: 'latency', label: 'p95 ms', type: 'number' },
        { key: 'cost', label: 'Cost', type: 'number' },
        { key: 'tokens', label: 'Tokens', type: 'number', format: 'compact' },
      ],
    });
  }
  for (let index = 0; index < 8; index += 1) {
    extras.push({
      type: 'stats',
      title: `Quarter ${index + 1}`,
      items: [
        { label: 'Runs', value: String(200 + index * 13) },
        { label: 'Pass rate', value: `${80 + index}%` },
        { label: 'Median latency', value: `${310 - index * 7} ms` },
      ],
    });
  }
  for (let index = 0; index < 6; index += 1) {
    extras.push({
      type: 'callout',
      tone: ['info', 'success', 'warning', 'danger'][index % 4],
      title: `Finding ${index + 1}`,
      text: PARAGRAPH,
    });
    extras.push({
      type: 'code',
      language: 'ts',
      title: `snippet-${index + 1}.ts`,
      text: `export function retry${index}(attempts: number): number {\n  let wait = 100;\n  for (let i = 0; i < attempts; i += 1) wait *= 2;\n  return Math.min(wait, 30_000);\n}\n`,
    });
  }

  // 36 extras over 15 sections: the first six sections get three, the rest two.
  const sections = [];
  let cursor = 0;
  for (let index = 0; index < 15; index += 1) {
    const take = index < 6 ? 3 : 2;
    sections.push({
      type: 'section',
      title: `Story ${index + 1}`,
      blocks: [
        {
          type: 'story',
          prominence: index === 0 ? 'lead' : index < 5 ? 'feature' : 'brief',
          category: REGIONS[index % REGIONS.length],
          title: `Edge rollout ${index + 1}: shipping small, boring, deterministic services`,
          source: 'Operations desk',
          summary: PARAGRAPH,
          body: `${PARAGRAPH}\n\n${PARAGRAPH}`,
        },
        ...extras.slice(cursor, cursor + take),
      ],
    });
    cursor += take;
  }

  return {
    version: 1,
    meta: {
      title: 'Compose-to-publish stress page',
      description: '15 stories in 68 blocks with large tables and chart edge cases',
      locale: 'en',
    },
    theme: { preset: 'newspaper' },
    policy: { network: 'deny' },
    datasets: { runs: dataset },
    blocks: [
      {
        type: 'hero',
        eyebrow: 'Stress fixture',
        title: 'Compose-to-publish stress page',
        description: 'Fifteen stories, sixty-eight blocks.',
      },
      { type: 'text', variant: 'lead', text: PARAGRAPH },
      ...sections,
    ],
  };
}
