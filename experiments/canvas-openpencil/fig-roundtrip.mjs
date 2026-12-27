/**
 * Ten self-authored samples, one per feature group, written to .fig and read
 * back by the same codec. This finds silent loss inside OpenPencil only. It
 * says nothing about what Figma accepts. Run in a scratch directory to avoid
 * replacing the pinned inputs for the separate exchange experiment.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { BUILTIN_IO_FORMATS, IORegistry } from '@open-pencil/core/io';
import { SceneGraph } from '@open-pencil/scene-graph';
import { samples } from './fig-samples.mjs';

const io = new IORegistry(BUILTIN_IO_FORMATS);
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
