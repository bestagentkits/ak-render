import { ownLocks } from '../../dist/design/commands/locks.js';
import {
  ancestorIds,
  childIds,
  effectiveLocks,
  isNodeId,
  nodeOf,
  parentIndex,
  parseDesign,
  serializeDesign,
  subtreeIds,
} from '../../dist/design/index.js';
import { combine, fields, moveVertex, network, requireInput } from './geometry.mjs';
import { raster } from './raster.mjs';

const set = (id, props) => ({ type: 'set', id, props });
const editable = (id) => ({ id, outcome: 'editable' });
const maskFields = ['x', 'y', 'width', 'height', 'radius'];
const options = new Map([
  ['outline', ['target']],
  ['union', ['ids']],
  ['intersect', ['ids']],
  ['subtract', ['ids']],
  ['xor', ['ids']],
  ['mask', ['ids', ...maskFields]],
  ['resizeMask', maskFields],
  ['network', ['parent', 'vertices', 'edges', 'color', 'width']],
  ['moveVertex', ['from', 'to']],
  ['flatten', ['target']],
  ['blur', ['target', 'radius']],
  ['duotone', ['target', 'low', 'high']],
]);

function requireFree(node) {
  requireInput(
    node && !node.hidden && node.opacity !== 0 && !node.motion && !node.links?.length,
    'Use visible layers without interactions',
  );
  requireInput(
    !node.layoutItem &&
      !node.constraints &&
      !['component', 'instance', 'widget'].includes(node.type),
    'Use free layers outside components',
  );
}

function requireParent(doc, parents, parent) {
  if (parent === null) return;
  const node = nodeOf(doc, parent);
  requireInput(node && ['artboard', 'group', 'frame'].includes(node.type), 'Missing free parent');
  requireInput(!effectiveLocks(doc, parent).length, 'Locked parent');
  for (const id of [parent, ...ancestorIds(parents, parent)]) {
    const current = doc.nodes[id];
    requireFree(current);
    requireInput(!current.layout, 'Cannot change auto-layout');
  }
}

function selection(doc, ids) {
  requireInput(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 128 &&
      new Set(ids).size === ids.length &&
      ids.every(isNodeId),
    'Choose up to 128 distinct layer IDs',
  );
  const parents = parentIndex(doc);
  const parent = parents.get(ids[0]);
  requireParent(doc, parents, parent);
  const nodes = ids.map((id) => {
    requireInput(parents.get(id) === parent, 'Expected siblings');
    const node = nodeOf(doc, id);
    requireFree(node);
    for (const key of subtreeIds(doc, id)) {
      const child = doc.nodes[key];
      requireInput(!ownLocks(child).length, `Locked layer ${key}`);
      requireInput(
        !['component', 'instance', 'widget'].includes(child.type),
        'Resolve components or widgets before editing',
      );
    }
    return node;
  });
  const siblings = parent === null ? doc.children : childIds(doc.nodes[parent]);
  const ordered = siblings.filter((id) => ids.includes(id));
  const index = siblings.indexOf(ordered[0]);
  requireInput(
    index >= 0 && siblings.indexOf(ordered.at(-1)) === index + ids.length - 1,
    'Select adjacent siblings to preserve paint order',
  );
  return { nodes, parent, index, ordered };
}

function maskBox(action) {
  const { x, y, width, height, radius = 0 } = action;
  requireInput(
    [x, y, width, height, radius].every(Number.isFinite) &&
      width > 0 &&
      height > 0 &&
      radius >= 0 &&
      radius <= Math.min(width, height) / 2,
    'Invalid rounded mask box',
  );
  return { x, y, width, height, radius };
}

function mask(doc, action, selected) {
  const { parent, index, ordered, nodes } = selected;
  const { id, op } = action;
  const box = maskBox(action);
  const commands = [];
  const resize = op === 'resizeMask';
  const frame = nodes[0];
  let ids = ordered;
  if (resize) {
    requireInput(
      frame.type === 'frame' &&
        frame.clip === true &&
        !frame.layout &&
        !frame.flipX &&
        !frame.flipY &&
        !frame.rotation,
      'Resize an untransformed clipping frame',
    );
    ids = frame.children;
    commands.push(set(id, box));
  } else {
    commands.push({
      type: 'insert',
      parent,
      index,
      nodes: [{ id, ...box, type: 'frame', clip: true, children: [] }],
    });
  }
  for (const key of ids) {
    const child = doc.nodes[key];
    requireFree(child);
    if (!resize) commands.push({ type: 'move', id: key, parent: id });
    commands.push(
      set(key, {
        x: child.x + (resize ? frame.x : 0) - box.x,
        y: child.y + (resize ? frame.y : 0) - box.y,
      }),
    );
  }
  return { commands, layers: [id, ...ids].map(editable) };
}

/** Return a single native transaction. No command changes a lock, removes
 * source bytes or replaces the source node's identity. */
async function plan(doc, action) {
  const { op, id } = action;
  requireInput(options.has(op), 'Unknown graphics operation');
  fields(action, ['op', 'id', ...options.get(op)]);
  const update = op === 'moveVertex' || op === 'resizeMask';
  requireInput(isNodeId(id) && (update || !nodeOf(doc, id)), 'Use a new valid result ID');
  if (op === 'network') {
    const parent = action.parent ?? null;
    requireParent(doc, parentIndex(doc), parent);
    return {
      commands: [{ type: 'insert', parent, nodes: [network(action)] }],
      layers: [editable(id)],
    };
  }
  const ids = update ? [id] : (action.ids ?? [action.target]);
  const selected = selection(doc, ids);
  const { nodes, parent, index } = selected;
  if (op === 'mask' || op === 'resizeMask') return mask(doc, action, selected);
  if (op === 'moveVertex')
    return { commands: moveVertex(nodes[0], action), layers: [editable(id)] };
  const commands = ids.map((key) => set(key, { hidden: true }));
  const put = (node) => ({ type: 'insert', parent, index: index + ids.length, nodes: [node] });
  if (['flatten', 'blur', 'duotone'].includes(op)) {
    const result = await raster(doc, nodes[0], action);
    return {
      commands: [...result.assets, ...commands, put(result.node)],
      layers: result.layers,
      warnings: result.warnings,
      note: 'One PNG at frame resolution. Source frame retained hidden. Effects stop at the frame edge.',
    };
  }
  requireInput(
    nodes.length === (op === 'outline' ? 1 : 2),
    'Select two boolean operands or one stroke',
  );
  const result = combine(doc, nodes, action);
  return {
    commands: [...commands, put(result.node)],
    layers: ids.map((key) => ({ id: key, outcome: 'outlined' })),
    note: result.note,
  };
}

export function commit(session, baseHash, label, batch) {
  const settings = { baseHash, label, allowLockChanges: false };
  const preview = session.preview(batch.commands, settings);
  requireInput(preview.ok, preview.message);
  const parsed = parseDesign(serializeDesign(preview.document));
  requireInput(parsed.ok, 'Result cannot be reopened as a native design');
  const applied = session.apply(batch.commands, settings);
  requireInput(applied.ok, applied.message);
  const { commands, ...report } = batch;
  return { op: label, baseHash, revision: applied.hash, ...report };
}

/** Keep the revision across async PNG creation. Never apply to another head. */
export async function edit(session, action, baseHash = session.hash) {
  requireInput(session.hash === baseHash, 'Stale graphics revision');
  const input = structuredClone(action);
  const batch = await plan(session.document, input);
  return { result: input.id, ...commit(session, baseHash, input.op, batch) };
}
