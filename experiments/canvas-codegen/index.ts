/** Repository-only, read-only proposal for two framework adapters. */
import { createHash } from 'node:crypto';
import {
  type PreparedFrame,
  type PreparedLayer,
  prepareFrame,
} from '../../src/canvas/io/export-frame.js';
import { frameLayers } from '../../src/canvas/io/report.js';
import { layerCss } from '../../src/canvas/layout/css.js';
import { overlap, type Rect, within } from '../../src/canvas/render/painted.js';
import { designHash, parseDesign, type TextNode } from '../../src/design/index.js';
import { type Binding, bind, readMap, type SystemMap } from './bindings.js';
import { Styles, visibleStyle } from './styles.js';

const digest = (source: string) => createHash('sha256').update(source).digest('hex');
const LIMITS = [
  'A browser can wrap text and measure line boxes differently. Compare every target width.',
  'Fluid width follows the parent up to the authored width. Fixed boxes keep their pixel size.',
  'Only mapped static components are proposed. Behavior and project integration remain with the reviewer.',
];

export interface Mapping {
  key: string;
  parent: string | null;
  selector: string;
  binding: Binding;
  locks: string[];
  unsupported: string[];
  warnings: string[];
}

/** Do not silently replace a visible unsupported layer with a generic div.
 * A single blocking loss means neither framework receives partial files. */
function inspect(frame: PreparedFrame, layer: PreparedLayer, fluid: boolean) {
  const { item } = layer;
  const { node, shown, key } = item;
  const problems: string[] = [...(frame.notDrawn.get(key) ?? [])];
  const root = key === frame.frameId;
  if (!['artboard', 'frame', 'component', 'instance', 'group', 'shape', 'text'].includes(node.type))
    problems.push(`Unsupported layer: ${node.type}`);
  if (node.type === 'shape' && node.shape !== 'rectangle' && node.shape !== 'ellipse')
    problems.push('Unsupported primitive');
  if (node.motion || node.links?.length) problems.push('Interactive behavior needs an adapter');
  if (node.shadows?.length || node.strokes?.length) problems.push('Strokes or shadows');
  if (
    node.fills?.length &&
    (node.fills.length !== 1 ||
      node.fills[0]?.kind !== 'solid' ||
      (node.fills[0].opacity ?? 1) !== 1)
  )
    problems.push('Only one solid fill is supported');
  if (Array.isArray(node.radius)) problems.push('Independent corner radii');
  if (node.type === 'text') {
    const text = node as TextNode;
    if (!visibleStyle(item)) problems.push('No visible text fragment to style');
    if (text.runs?.length) problems.push('Styled runs or links');
    if (text.verticalAlign && text.verticalAlign !== 'top')
      problems.push('Vertical text alignment');
    if (node.fills?.length || node.radius !== undefined) problems.push('Text box paint');
    if (item.text?.missing.length) problems.push('Missing glyphs');
  }
  if (node.rotation || node.flipX || node.flipY || layerCss(frame.scene.layout, key)?.wrapper)
    problems.push('Rotated or mirrored layers need a transformed publication viewport');
  if (fluid && root && !shown.layout) problems.push('Fluid frames require auto layout');
  if (fluid && !root && !shown.inFlow) problems.push('A freeform child cannot follow fluid width');
  if (shown.layout?.wrap) problems.push('Wrapping layout needs breakpoint review');
  return problems;
}

// A literal, never Vue template syntax, HTML, JavaScript expressions or JSX.
const literal = (value: string) =>
  JSON.stringify(value).replace(
    /[<>&{}[\]\u2028\u2029]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

interface ElementPlan {
  source: Mapping;
  classes: string;
  decorative: boolean;
  text?: string;
  children: string[];
}

function component(plan: Map<string, ElementPlan>, map: SystemMap, vue: boolean) {
  const imports = new Set<string>();
  function emit(key: string, depth: number): string {
    const entry = plan.get(key);
    if (!entry) return '';
    const { source, classes, text, children, decorative } = entry;
    const binding = source.binding;
    const tag = binding.use;
    const props = [`${vue ? 'class' : 'className'}="${classes}"`];
    if (depth === 0) props.push(`lang="${map.lang}"`);
    if (decorative) props.push('aria-hidden="true"');
    if (tag === 'Heading') {
      props.push(vue ? `:level="${binding.level}"` : `level={${binding.level}}`);
    } else if (tag === 'Panel') props.push(`variant="${binding.variant}"`);
    else if (tag === 'Label') props.push(`tone="${binding.tone}"`);
    if (/^[A-Z]/.test(tag)) imports.add(tag);
    const pad = '  '.repeat(depth + (vue ? 1 : 2));
    const nested = children.map((child) => emit(child, depth + 1)).filter(Boolean);
    const content =
      text === undefined
        ? nested.length
          ? `\n${nested.join('\n')}\n${pad}`
          : ''
        : vue
          ? `{{ ${literal(text)} }}`
          : `{${literal(text)}}`;
    return `${pad}<${tag} ${props.join(' ')}>${content}</${tag}>`;
  }
  const markup = emit(map.frame, 0);
  const named = imports.size
    ? `import { ${[...imports].sort().join(', ')} } from './design-system';\n`
    : '';
  if (vue)
    return `${named ? `<script setup lang="ts">\n${named}</script>\n` : ''}<template>\n${markup}\n</template>\n`;
  return `${named}export default function CanvasView() {\n  return (\n${markup}\n  );\n}\n`;
}

export function propose(source: string, mapping: string, approved?: string) {
  const map = readMap(mapping);
  const parsed = parseDesign(source);
  if (!parsed.ok) throw new Error(`Invalid design: ${parsed.diagnostics[0]?.code}`);
  const doc = parsed.document;
  const scope = frameLayers(doc, map.frame);
  if (!scope.ok) throw new Error(scope.code);
  if (scope.layers.length > 2000)
    throw new Error('Select a frame with at most 2000 expanded layers');
  let chars = 0;
  for (const { node } of scope.layers)
    if (node.type === 'text') chars += (node as TextNode).text.length;
  if (chars > 1_000_000) throw new Error('Too much expanded text in this frame');
  const frame = prepareFrame(doc, map.frame, 'html');
  if (frame.layers.size !== scope.layers.length) throw new Error('Incomplete native layout');
  const assigned = bind(frame, map);
  const styles = new Styles(doc);
  const layers: Mapping[] = [];
  const omitted: Array<{ key: string; reason: string; blocks: boolean }> = [];
  const elements = new Map<string, ElementPlan>();
  const selectors = new Set<string>();
  // Each window is in its layer's own coordinates. Canvas-aligned bounds
  // include transforms above the selected root, absent from the publication.
  const windows = new Map<string, Rect>();
  for (const [key, layer] of frame.layers) {
    if (layer.left) {
      // Unlike hidden layers, fully transparent layers still take space
      // in auto layout. Removing such a box could move its siblings.
      const blocks = layer.left === 'fully transparent' && layer.item.shown.inFlow;
      omitted.push({ key, reason: layer.left, blocks });
      continue;
    }
    const { item } = layer;
    const { shown, node } = item;
    const selector = `ak-${digest(JSON.stringify([doc.id, map.frame, key])).slice(0, 20)}`;
    if (selectors.has(selector)) throw new Error('Ambiguous layer selector');
    selectors.add(selector);
    const binding = assigned.get(key) ?? { use: node.type === 'text' ? 'p' : 'div' };
    const warnings: string[] = [];
    const unsupported = inspect(frame, layer, map.width === 'fluid');
    const { x, y, width, height } = shown;
    const bounds = { x, y, width, height };
    const viewport = key === map.frame ? bounds : shown.parent && windows.get(shown.parent);
    if (!viewport) throw new Error('Missing publication viewport');
    const visible = overlap(bounds, viewport);
    if (layer.unseen || visible.width <= 0 || visible.height <= 0)
      unsupported.push('Outside the publication viewport');
    else if (!within(bounds, viewport))
      warnings.push('Partially clipped by the publication viewport');
    const inner = shown.clip ? visible : viewport;
    windows.set(key, { ...inner, x: inner.x - x, y: inner.y - y });
    if (node.type === 'instance' && !assigned.has(key))
      warnings.push('Expanded instance without a component adapter');
    if (item.text?.overflow.x || item.text?.overflow.y)
      warnings.push('Text extends outside its box');
    for (const diagnostic of item.text?.diagnostics ?? []) warnings.push(diagnostic.code);
    const entry: Mapping = {
      key,
      parent: key === map.frame ? null : shown.parent,
      selector,
      binding,
      locks: [...shown.locks].sort(),
      warnings,
      unsupported,
    };
    layers.push(entry);
    if (entry.unsupported.length) continue;
    const classes = styles.layer(frame, item, selector, map.width === 'fluid');
    elements.set(key, {
      source: entry,
      classes,
      decorative: node.type === 'shape',
      children: shown.children,
      ...(node.type === 'text' ? { text: (node as TextNode).text } : {}),
    });
  }
  const root = elements.get(map.frame);
  const supported =
    root &&
    !omitted.some((layer) => layer.blocks) &&
    layers.every((layer) => !layer.unsupported.length);
  const files = supported
    ? {
        'CanvasView.tsx': component(elements, map, false),
        'CanvasView.vue': component(elements, map, true),
        'canvas.css': styles.css(root.source.selector),
        'fonts.css': frame.fontCss,
        'utilities.txt': `${[...styles.classes].sort().join('\n')}\n`,
      }
    : undefined;
  const hashes = Object.fromEntries(
    Object.entries(files ?? {}).map(([path, value]) => [path, digest(value)]),
  );
  const review = digest(JSON.stringify([1, digest(source), digest(mapping), hashes]));
  if (approved !== undefined && approved !== review)
    throw new Error('Review no longer matches the source, map or proposed files');
  const report = {
    version: 1,
    sourceRevision: designHash(doc),
    mapSha256: digest(mapping),
    frame: map.frame,
    limits: LIMITS,
    layers,
    omitted,
    hashes,
    review,
    warnings: [
      ...frame.warnings.map((d) => d.code),
      ...frame.scene.layout.diagnostics.map((d) => d.code),
    ],
    tokens: [...styles.variables].map(([token, { name }]) => ({ token, variable: name })),
  };
  if (!files) return { status: 'unsupported', report } as const;
  return approved === undefined
    ? ({ status: 'review', report } as const)
    : ({ status: 'candidate', report, files } as const);
}
