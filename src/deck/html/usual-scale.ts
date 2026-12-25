/**
 * From the estimate taken in the reference faces to the height usually drawn.
 *
 * The estimators are built to stay above any face, so their padding and wrapping
 * allowances stay in that estimate. Per block type, `[a, b, c]` fits
 * `a * reference + b * least + c` to what Chromium draws with the reference
 * stacks (seeded sweep in tests/browser/deck-fit-sweep.spec.ts, which also
 * reports how often the result is wrong either way).
 */

const SCALE: Readonly<Record<string, readonly [number, number, number]>> = {
  accordion: [0.618, 0.425, 6],
  alert: [0.545, 0.433, -21],
  'api-endpoint': [0.585, 0.533, -47],
  badge: [0, 0, 29],
  'bars-3d': [0.712, 0.377, 0],
  callout: [0.528, 0.503, -44],
  card: [0.162, 0.998, -35],
  'card-grid': [0.726, 0.249, -7],
  carousel: [0.67, 0.36, -13],
  checklist: [0.632, 0.454, 9],
  code: [0.751, 0.204, -14],
  comparison: [0.868, 0, 7],
  'data-table': [0, 1.235, -47],
  'diagram-panel': [0.273, 0.504, 45],
  'diff-summary': [0.474, 0.573, -5],
  divider: [0.508, 0, 1],
  'feature-matrix': [0.181, 2.185, -25],
  'file-tree': [0.908, 0, -2],
  'globe-3d': [0.379, 0.646, -5],
  grid: [0.436, 0.509, -28],
  heading: [0.032, 0.962, -1],
  icon: [0.716, 0, 0],
  kanban: [0.647, 0.326, -14],
  kbd: [1.096, 0, -16],
  'key-value': [0.591, 0.563, -6],
  kpi: [0.802, 0.048, -11],
  list: [0.188, 1.064, -21],
  'metric-breakdown': [0.528, 1.205, -33],
  'model-3d': [0.691, 0.454, 0],
  'network-3d': [0.754, 0.343, 0],
  'particles-3d': [0.687, 0.298, 0],
  people: [0.977, 0, -1],
  'point-cloud-3d': [0.863, 0.019, 0],
  pricing: [0.798, 0.191, -12],
  'product-3d': [0.396, 0.696, -33],
  progress: [0.662, 0, -14],
  quote: [0.335, 0.54, -11],
  references: [0.465, 0.566, -15],
  'rich-text': [0.549, 0.468, -4],
  'risk-matrix': [0, 1.378, -93],
  roadmap: [0.391, 0, 70],
  'scatter-3d': [0.773, 0.349, 0],
  'scene-3d': [0.808, 0.157, 0],
  'schema-viewer': [0.574, 1.427, -83],
  'shader-3d': [0.766, 0.33, 0],
  split: [0.556, 0.483, -55],
  stack: [0.3, 0.717, -22],
  stats: [0.99, 0, -4],
  steps: [0.442, 0.931, -30],
  table: [0, 1.268, -35],
  tabs: [0.453, 0.528, 20],
  terminal: [0.57, 0.719, -3],
  'terrain-3d': [0.422, 0.712, -40],
  'test-results': [0.425, 3.203, -70],
  testimonial: [0.567, 0.43, -9],
  text: [0.472, 0.479, -3],
  'text-3d': [0.827, 0.055, 0],
  timeline: [0.26, 0.725, -6],
  'timeline-3d': [0.822, 0.039, 0],
};

/**
 * The usual height, held between what is certain and the upper estimate; absent
 * for a type that was never compared with a browser.
 */
export function usualHeight(
  type: string,
  reference: number,
  least: number,
  most: number,
): number | undefined {
  const scale = SCALE[type];
  if (scale === undefined) return undefined;
  const [a, b, c] = scale;
  const height = Number.isFinite(reference) ? Math.ceil(a * reference + b * least + c) : reference;
  return Math.min(Math.max(height, least), most);
}
