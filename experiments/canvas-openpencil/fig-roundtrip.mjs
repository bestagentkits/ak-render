/**
 * Ten self-authored samples, one per feature group, written to .fig and read
 * back by the same codec. This finds silent loss inside OpenPencil only. It
 * says nothing about what Figma accepts: no Figma and no Figma-authored sample
 * is available here.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { BUILTIN_IO_FORMATS, IORegistry } from '@open-pencil/core/io';
import { svgToVectorPaths } from '@open-pencil/core/vector';
import { SceneGraph } from '@open-pencil/scene-graph';

const io = new IORegistry(BUILTIN_IO_FORMATS);
const colour = { r: 0.2, g: 0.4, b: 0.8, a: 1 };
const solid = [{ type: 'SOLID', color: colour, opacity: 1, visible: true }];
const box = { x: 4, y: 8, width: 100, height: 60, fills: solid };
const network = svgToVectorPaths(
  '<svg viewBox="0 0 24 24"><path d="M2 2 C8 0 16 0 22 2 L12 22 Z"/></svg>',
  { x: 0, y: 0, width: 100, height: 60 },
).paths[0].vectorNetwork;

const samples = {
  text: (g, p) =>
    g.createNode('TEXT', p, { ...box, name: 'x', text: 'Đường dẫn tiếng Việt ỹ ợ', fontFamily: 'Inter', styleRuns: [{ start: 0, length: 5, style: { fontWeight: 700 } }], letterSpacing: { value: 2, unit: 'PIXELS' }, lineHeight: { value: 24, unit: 'PIXELS' } }),
  mask: (g, p) => g.createNode('ELLIPSE', p, { ...box, name: 'x', isMask: true, maskType: 'ALPHA' }),
  path: (g, p) => g.createNode('VECTOR', p, { ...box, name: 'x', vectorNetwork: network }),
  gradient: (g, p) =>
    g.createNode('RECTANGLE', p, { ...box, name: 'x', fills: [{ type: 'GRADIENT_LINEAR', color: colour, opacity: 1, visible: true, gradientStops: [{ color: colour, position: 0 }, { color: { ...colour, r: 1 }, position: 1 }], gradientTransform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 } }] }),
  variables: (g, p) => {
    const collection = g.createCollection('Theme');
    const variable = g.createVariable('accent', 'COLOR', collection.id, colour);
    const node = g.createNode('RECTANGLE', p, { ...box, name: 'x' });
    g.bindVariable(node.id, 'fills/0/color', variable.id);
    return node;
  },
  variants: (g, p) => {
    const set = g.createNode('COMPONENT_SET', p, { ...box, name: 'x' });
    g.createNode('COMPONENT', set.id, { ...box, name: 'State=On' });
    g.createNode('COMPONENT', set.id, { ...box, name: 'State=Off' });
    return set;
  },
  constraints: (g, p) => g.createNode('RECTANGLE', p, { ...box, name: 'x', horizontalConstraint: 'STRETCH', verticalConstraint: 'CENTER' }),
  autoLayout: (g, p) => g.createNode('FRAME', p, { ...box, name: 'x', layoutMode: 'HORIZONTAL', itemSpacing: 12, paddingLeft: 8, layoutWrap: 'WRAP', minWidth: 40, maxWidth: 400 }),
  effects: (g, p) =>
    g.createNode('RECTANGLE', p, { ...box, name: 'x', cornerRadius: 9, opacity: 0.5, effects: [{ type: 'DROP_SHADOW', color: colour, offset: { x: 2, y: 4 }, radius: 8, spread: 1, visible: true }] }),
  prototype: (g, p) => {
    const target = g.createNode('FRAME', p, { ...box, name: 'target' });
    return g.createNode('RECTANGLE', p, { ...box, name: 'x', reactions: [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: target.id, navigation: 'NAVIGATE' }] }] });
  },
};

const FIELDS = ['type', 'x', 'y', 'width', 'height', 'text', 'styleRuns', 'letterSpacing', 'lineHeight', 'isMask', 'maskType', 'fills', 'boundVariables', 'horizontalConstraint', 'verticalConstraint', 'layoutMode', 'itemSpacing', 'paddingLeft', 'layoutWrap', 'minWidth', 'maxWidth', 'effects', 'cornerRadius', 'opacity', 'reactions'];
const facts = (graph, node) => {
  const out = Object.fromEntries(FIELDS.map((f) => [f, node[f]]));
  out.segments = node.vectorNetwork?.segments.length;
  out.children = graph.getChildren(node.id).map((c) => `${c.type}:${c.name}`);
  out.variableCount = graph.variables.size;
  return out;
};
/**
 * Whether everything authored survives. Keys the reader adds (defaults such as
 * blendMode) are not loss, and renamed node or variable ids are not either.
 */
const survives = (before, after) => {
  if (typeof before === 'number') return Math.abs(before - after) < 0.001;
  if (typeof before === 'string' && /^\w*:?\d+[:/]\d+$/.test(before)) return typeof after === 'string';
  if (before === null || typeof before !== 'object') return before === after;
  if (after === null || typeof after !== 'object') return false;
  if (Array.isArray(before) && before.length !== after.length) return false;
  return Object.entries(before).every(([k, v]) => survives(v, after[k]));
};
const show = (v) => String(JSON.stringify(v ?? null)).slice(0, 160);

const rows = [];
mkdirSync('results/samples', { recursive: true });
for (const [name, author] of Object.entries(samples)) {
  try {
    const graph = new SceneGraph();
    const node = author(graph, graph.getPages()[0].id);
    const before = facts(graph, node);
    const saved = await io.writeDocument('fig', graph, {});
    const data = saved instanceof Uint8Array ? saved : saved.data;
    writeFileSync(`results/samples/${name}.fig`, data);
    const read = (await io.readDocument({ name: `${name}.fig`, data })).graph;
    const back = [...read.getAllNodes()].find((n) => n.name === node.name);
    const after = back ? facts(read, back) : {};
    const changed = Object.keys(before).filter(
      (f) => before[f] !== undefined && !survives(before[f], after[f]),
    );
    rows.push({ sample: name, bytes: data.length, found: !!back, changed: changed.map((f) => ({ field: f, before: show(before[f]), after: show(after[f]) })) });
  } catch (error) {
    rows.push({ sample: name, error: String(error.message).slice(0, 200) });
  }
}
writeFileSync('results/fig-roundtrip.json', `${JSON.stringify(rows, null, 2)}\n`);
for (const r of rows) console.log(r.sample, r.error ?? (r.changed.length ? r.changed.map((c) => `${c.field}: ${c.before} -> ${c.after}`).join(' | ') : 'equal'));
