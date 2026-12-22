import '@open-pencil/core/runtime-assets/install';
import { createEditor } from '@open-pencil/core';
import { getCanvasKit } from '@open-pencil/core/canvaskit';
import { createOffscreenRenderer } from '@open-pencil/core/canvas';
import { BUILTIN_IO_FORMATS, IORegistry } from '@open-pencil/core/io';
import { computeAllLayouts } from '@open-pencil/core/layout';
import { svgToVectorPaths } from '@open-pencil/core/vector';
import { SceneGraph } from '@open-pencil/scene-graph';

const TITLE = 'Thẻ giới thiệu: đường nghiêng, chữ Việt đầy đủ dấu (ỹ ợ ặ)';
const solid = (r, g, b) => [{ type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true }];

/** The facts compared across save/reopen: identity, tree, geometry and content. */
function snapshot(graph) {
  const rows = [];
  const walk = (id, path) => {
    const n = graph.getNode(id);
    rows.push({
      id: n.id, path, type: n.type, name: n.name,
      x: n.x, y: n.y, w: n.width, h: n.height, rot: n.rotation,
      locked: n.locked, text: n.text || undefined,
      componentId: n.componentId || undefined,
      plugin: n.pluginData?.length ? n.pluginData : undefined,
      vectorSegments: n.vectorNetwork?.segments.length,
    });
    for (const c of graph.getChildren(n.id)) walk(c.id, `${path}/${c.name}`);
  };
  for (const p of graph.getPages()) walk(p.id, p.name);
  return rows;
}

function diff(a, b) {
  const by = new Map(b.map((r) => [r.path, r]));
  const out = { total: a.length, added: b.length - a.length, missing: [], idChanged: 0, fields: [] };
  for (const row of a) {
    const other = by.get(row.path);
    if (!other) {
      out.missing.push(row.path);
      continue;
    }
    if (other.id !== row.id) out.idChanged += 1;
    for (const k of Object.keys({ ...row, ...other })) {
      if (k === 'id' || k === 'componentId') continue;
      if (JSON.stringify(row[k]) !== JSON.stringify(other[k]))
        out.fields.push({ path: row.path, field: k, before: row[k], after: other[k] });
    }
  }
  return out;
}

const bytesOf = (saved) => (saved instanceof Uint8Array ? saved : saved.data);
const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);

window.runScenario = async () => {
  const timings = {};
  let mark = performance.now();
  const step = (k) => {
    timings[k] = Math.round(performance.now() - mark);
    console.log(`step ${k} ${timings[k]}ms`);
    mark = performance.now();
  };
  const ck = await getCanvasKit();
  step('canvaskitMs');
  const graph = new SceneGraph();
  const editor = createEditor({ graph });
  const renderer = await createOffscreenRenderer(ck);
  step('rendererMs');

  // create
  const page = graph.getPages()[0];
  const card = graph.createNode('FRAME', page.id, { name: 'card', x: -120, y: 40, width: 360, height: 240, fills: solid(1, 1, 1), cornerRadius: 12 });
  const inner = graph.createNode('FRAME', card.id, { name: 'inner', x: 16, y: 16, width: 328, height: 160 });
  graph.createNode('TEXT', inner.id, { name: 'title', width: 328, height: 60, text: TITLE, fontFamily: 'Inter', fontSize: 18, fills: solid(0.1, 0.1, 0.1),
    styleRuns: [{ start: 0, length: 3, style: { fontWeight: 700 } }] });
  const paths = svgToVectorPaths('<svg viewBox="0 0 24 24"><path d="M12 2 L22 20 H2 Z M12 8 C14 8 16 10 16 12"/></svg>', { x: 0, y: 0, width: 48, height: 48 });
  graph.createNode('VECTOR', inner.id, { name: 'svg', y: 80, width: 48, height: 48,
    vectorNetwork: paths.paths[0].vectorNetwork, fills: solid(0, 0.4, 0.9) });
  const badge = graph.createNode('COMPONENT', page.id, { name: 'badge', x: 320, y: 40, width: 80, height: 28, fills: solid(0.9, 0.3, 0.2) });
  graph.createNode('TEXT', badge.id, { name: 'label', width: 80, height: 20, text: 'Mới', fontFamily: 'Inter', fontSize: 12 });
  graph.createInstance(badge.id, card.id, { name: 'badge-use', x: 260, y: 200 });
  graph.createNode('RECTANGLE', card.id, { name: 'widget', x: 16, y: 190, width: 120, height: 36, locked: true,
    pluginData: [{ pluginId: 'ak-render', key: 'pageWidget', value: '{"page":"report","block":"revenue-chart"}' }] });
  const svgImport = { paths: paths.paths.length, segments: paths.paths[0].vectorNetwork.segments.length };
  step('createMs');

  const find = (name, g = graph) => [...g.getAllNodes()].find((n) => n.name === name);
  computeAllLayouts(graph, page.id);
  editor.updateNodeWithUndo(find('title').id, { width: 300 }, 'Resize title');
  step('editMs');
  const before = snapshot(graph);

  // save and reopen through the only native writable document format, .fig
  const io = new IORegistry(BUILTIN_IO_FORMATS);
  const bytes = bytesOf(await io.writeDocument('fig', graph, {}));
  step('saveMs');
  const reopened = (await io.readDocument({ name: 'spike.fig', data: bytes })).graph;
  const after = snapshot(reopened);
  step('reopenMs');
  const resaved = bytesOf(await io.writeDocument('fig', reopened, {}));
  const twice = bytesOf(await io.writeDocument('fig', graph, {}));
  step('resaveMs');

  // agent patch, then undo, on the reopened document
  const editor2 = createEditor({ graph: reopened });
  const pre = snapshot(reopened);
  editor2.updateNodeWithUndo(find('title', reopened).id, { text: 'Tiêu đề do tác tử sửa: đã cập nhật' }, 'Agent patch');
  const patched = snapshot(reopened);
  let lockedWrite = 'accepted';
  try {
    editor2.updateNodeWithUndo(find('widget', reopened).id, { x: 99 }, 'Agent patch on locked layer');
  } catch (e) {
    lockedWrite = `refused: ${e.message}`;
  }
  if (lockedWrite === 'accepted') editor2.undo.undo();
  editor2.undo.undo();
  const undone = snapshot(reopened);

  // instance reuse: does an edit to the definition reach the instance after reopen?
  const definition = find('badge', reopened);
  reopened.updateNode(reopened.getChildren(definition.id)[0].id, { text: 'Mới nhất' });
  reopened.syncInstances(definition.id);
  const instance = find('badge-use', reopened);
  const instanceText = instance ? (reopened.getChildren(instance.id)[0]?.text ?? null) : null;

  const exports = {};
  for (const format of ['png', 'svg', 'html']) {
    try {
      const out = await io.exportContent(format, { graph: reopened, target: { scope: 'node', nodeId: find('card', reopened).id } }, {});
      const text = typeof out.data === 'string' ? out.data : null;
      exports[format] = {
        length: out.data.length,
        keepsVietnameseText: text ? text.includes('tác tử') || text.includes('đường') : undefined,
        hasTextElement: text && format === 'svg' ? /<text/.test(text) : undefined,
        warnings: out.warnings?.length || undefined,
      };
    } catch (e) {
      exports[format] = { error: String(e.message).slice(0, 200) };
    }
  }
  step('exportMs');
  renderer?.destroy();
  return {
    timings,
    svgImport,
    figBytes: bytes.length,
    saveDeterministic: same(bytes, twice),
    reopenResaveIdentical: same(bytes, resaved),
    reopenDiff: diff(before, after),
    patchDiff: diff(pre, patched),
    undoDiff: diff(pre, undone),
    lockedWrite,
    instanceText,
    exports,
    idsBefore: before.map((r) => r.id),
    idsAfter: after.map((r) => r.id),
    heapBytes: performance.memory?.usedJSHeapSize,
  };
};
