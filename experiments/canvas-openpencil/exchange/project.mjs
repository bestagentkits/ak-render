// Keep the complete archive outside the AK document. Only project typed fields.
// The scene graph is a view: instances may add nodes and resources may be absent.
import { materializeDocument } from '@open-pencil/fig';
import { emptyDesign, parseDesign, serializeDesign } from '../../../dist/design/index.js';

const guid = ({ sessionID, localID }) => `${sessionID}:${localID}`;
const locks = { geometry: true, style: true, content: true, motion: true };
const color = ({ r, g, b, a = 1 }) =>
  '#' +
  [r, g, b, a]
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

// Disjoint closed contours in segment order. Never substitute a polyline for a curve.
function path(network) {
  if (!network) return;
  const { vertices, segments, regions } = network;
  if (regions.length > 1 || segments.length < 2 || segments.length !== vertices.length) return;
  const subpaths = [];
  let first = 0;
  const points = vertices.map(({ x, y }) => ({ x, y }));
  for (const [i, { start, end, tangentStart: a, tangentEnd: b }] of segments.entries()) {
    if (start !== i || (end !== first && end !== i + 1) || end >= vertices.length) return;
    const p = points[start],
      q = points[end];
    if (a.x || a.y) p.out = { x: p.x + a.x, y: p.y + a.y };
    if (b.x || b.y) q.in = { x: q.x + b.x, y: q.y + b.y };
    if (end === first) {
      if (first === i) return;
      subpaths.push({ closed: true, points: points.slice(first, i + 1) });
      first = i + 1;
    }
  }
  if (first !== vertices.length) return;
  return {
    type: 'path',
    subpaths,
    fillRule: regions[0]?.windingRule === 'EVENODD' ? 'evenodd' : 'nonzero',
  };
}

// A network can reuse the same directed edge backwards in an adjacent face.
// Project each simple filled face independently and keep the network in the sidecar.
function regions(network, defaultFills) {
  if (!network?.regions.length) return;
  const result = [];
  for (const region of network.regions) {
    const fills = region.fills ?? defaultFills;
    const fill = fills[0];
    if (region.loops.length !== 1 || fills.length !== 1 || fill.type !== 'SOLID') return;
    const edges = region.loops[0].map((i) => network.segments[i]);
    if (edges.length < 2) return;
    const vertices = [],
      segments = [];
    let current = edges[0].start;
    const first = current;
    // Some archives list the segments out of traversal order.
    const count = edges.length;
    for (let i = 0; i < count; i++) {
      const next = edges.findIndex((e) => e.start === current || e.end === current);
      if (next < 0) return;
      const [edge] = edges.splice(next, 1);
      const forward = edge.start === current;
      vertices.push(network.vertices[current]);
      segments.push({
        start: i,
        end: (i + 1) % count,
        tangentStart: forward ? edge.tangentStart : edge.tangentEnd,
        tangentEnd: forward ? edge.tangentEnd : edge.tangentStart,
      });
      current = forward ? edge.end : edge.start;
    }
    if (first !== current) return;
    result.push({
      ...path({ vertices, segments, regions: [region] }),
      fills: [{ kind: 'solid', color: color(fill.color), opacity: fill.opacity }],
    });
  }
  return result;
}

function paints(n, tokens, warn) {
  return n.fills.flatMap((p, i) => {
    if (!p.visible) {
      warn.add('invisible-paint');
      return [];
    }
    if (p.type === 'SOLID') {
      const token = tokens.get(n.boundVariables[`fills/${i}/color`]);
      return [{ kind: 'solid', color: token ? { token } : color(p.color), opacity: p.opacity }];
    }
    if (p.gradientStops && ['GRADIENT_LINEAR', 'GRADIENT_RADIAL'].includes(p.type)) {
      warn.add(n.type === 'TEXT' ? 'text-gradient' : 'gradient-transform');
      return [
        {
          kind: p.type === 'GRADIENT_LINEAR' ? 'linear' : 'radial',
          opacity: p.opacity,
          stops: p.gradientStops.map((s) => ({ at: s.position, color: color(s.color) })),
        },
      ];
    }
    warn.add(p.type === 'IMAGE' ? 'image-fill' : 'other-paint');
    return [];
  });
}

// Only count the paint that survives geometry and glyph conversion. In AK a
// group's own paint is ignored. A split vector paints its generated paths.
function fillFeatures(node) {
  const features = new Set();
  function solid(value) {
    features.add('solid');
    if (value?.token) features.add('color-token');
  }
  if (node.textStyle?.color) solid(node.textStyle.color);
  for (const fill of node.fills ?? []) {
    if (fill.kind === 'solid') solid(fill.color);
    if (fill.stops?.length) features.add('gradient-stops');
  }
  return features;
}

function style({ fontFamily, fontSize, fontWeight, italic, lineHeight, letterSpacing }) {
  return {
    fontFamily,
    fontSize,
    fontWeight,
    italic,
    letterSpacing: letterSpacing?.unit === 'PIXELS' ? letterSpacing.value : undefined,
    lineHeight: lineHeight?.unit === 'PIXELS' && fontSize ? lineHeight.value / fontSize : undefined,
  };
}

function geometry(n, parent, set, add, warn) {
  switch (n.type) {
    case 'TEXT':
      add.add('text');
      warn.add('font-and-layout');
      if (n.styleRuns.length) add.add('style-ranges');
      return {
        type: 'text',
        text: n.text,
        textStyle: style(n),
        align: n.textAlignHorizontal.toLowerCase(),
        verticalAlign:
          n.textAlignVertical === 'CENTER' ? 'middle' : n.textAlignVertical.toLowerCase(),
        runs: n.styleRuns.map((r) => ({
          start: r.start,
          end: r.start + r.length,
          textStyle: style(r.style),
        })),
      };
    case 'RECTANGLE':
    case 'ROUNDED_RECTANGLE':
    case 'ELLIPSE':
      add.add('shape');
      return { type: 'shape', shape: n.type === 'ELLIPSE' ? 'ellipse' : 'rectangle' };
    case 'VECTOR': {
      const curve = path(n.vectorNetwork);
      if (curve) {
        add.add('path');
        return curve;
      }
      if (regions(n.vectorNetwork, n.fills)) {
        add.add('path');
        warn.add('vector-as-faces');
        return { type: 'group', children: [] };
      }
      warn.add('vector-placeholder');
      return { type: 'shape', shape: 'rectangle', fills: [], locks };
    }
    case 'GROUP':
      return { type: 'group', children: [] };
    case 'COMPONENT': {
      add.add('component');
      warn.add('component-properties');
      const node = { type: 'component', clip: n.clipsContent, children: [] };
      if (parent.type === 'COMPONENT_SET') {
        const values = n.name.split(',').map((part) =>
          part
            .trim()
            .split('=')
            .map((v) => v.trim()),
        );
        if (
          values.every(
            (parts) =>
              parts.length === 2 && parts.every((v) => /^[\p{L}\p{M}\p{N} _.-]{1,64}$/u.test(v)),
          )
        ) {
          add.add('variant');
          node.variant = { set, values: values.map(([axis, value]) => ({ axis, value })) };
        } else warn.add('variant-axes');
      }
      return node;
    }
    case 'FRAME':
      break;
    case 'INSTANCE':
      warn.add('instance-as-static-tree');
      break;
    case 'COMPONENT_SET':
      warn.add('variant-set-frame');
      break;
    case 'SECTION':
      warn.add('section-frame');
      break;
    default:
      throw new Error('Unknown layer type in verified corpus');
  }
  return { type: 'frame', clip: n.clipsContent, children: [] };
}

const horizontal = {
  MIN: 'left',
  CENTER: 'center',
  MAX: 'right',
  STRETCH: 'left-right',
  SCALE: 'scale',
};
const vertical = {
  MIN: 'top',
  CENTER: 'center',
  MAX: 'bottom',
  STRETCH: 'top-bottom',
  SCALE: 'scale',
};

function solidStrokes(n) {
  if (n.independentStrokeWeights || !n.strokes.every((p) => p.type === 'SOLID' && p.visible))
    return [];
  return n.strokes.map((p) => ({
    paint: { kind: 'solid', color: color(p.color), opacity: p.opacity },
    width: n.strokeWeight,
    align: n.strokeAlign.toLowerCase(),
    dash: n.dashPattern,
  }));
}

// Preserve edges that belong to no filled face (and draw shared edges once).
// Independent open segments approximate the joins, hence the stroke warning.
function networkStroke(n, strokes) {
  const { vertices, segments } = n.vectorNetwork;
  const subpaths = segments.map(({ start, end, tangentStart: a, tangentEnd: b }) => {
    const p = vertices[start],
      q = vertices[end];
    return {
      closed: false,
      points: [
        { x: p.x, y: p.y, out: { x: p.x + a.x, y: p.y + a.y } },
        { x: q.x, y: q.y, in: { x: q.x + b.x, y: q.y + b.y } },
      ],
    };
  });
  return { type: 'path', subpaths, strokes, fills: [] };
}

function projectLayer(n, parent, id, set, raw, tokens) {
  const add = new Set(),
    warn = new Set();
  const { x, y, width, height, opacity, rotation, flipX, flipY } = n;
  const node = {
    id,
    name: n.name,
    x,
    y,
    width,
    height,
    opacity,
    rotation,
    flipX,
    flipY,
    hidden: !n.visible,
    radius: n.independentCorners
      ? [n.topLeftRadius, n.topRightRadius, n.bottomRightRadius, n.bottomLeftRadius]
      : n.cornerRadius,
    fills: paints(n, tokens, warn),
    ...geometry(n, parent, set, add, warn),
  };
  if (node.type === 'text') {
    // Figma fills colour the glyphs. AK node fills paint the text box itself.
    if (node.fills[0]?.kind === 'solid') node.textStyle.color = node.fills[0].color;
    if (node.fills.length !== 1 || node.fills[0]?.kind !== 'solid' || node.fills[0].opacity !== 1)
      warn.add('text-paint');
    delete node.fills;
  } else if (node.type === 'group') {
    if (node.fills.length && !warn.has('vector-as-faces')) warn.add('group-paint');
    delete node.fills;
  }
  if (n.horizontalConstraint !== 'MIN' || n.verticalConstraint !== 'MIN') {
    add.add('constraints');
    node.constraints = {
      horizontal: horizontal[n.horizontalConstraint],
      vertical: vertical[n.verticalConstraint],
    };
  }
  if (n.layoutMode !== 'NONE') {
    if (
      ['HORIZONTAL', 'VERTICAL'].includes(n.layoutMode) &&
      ['frame', 'component'].includes(node.type) &&
      n.itemSpacing >= 0
    ) {
      add.add('auto-layout');
      const align = { MIN: 'start', CENTER: 'center', MAX: 'end' };
      node.layout = {
        mode: n.layoutMode === 'HORIZONTAL' ? 'row' : 'column',
        wrap: n.layoutWrap === 'WRAP',
        justify:
          n.primaryAxisAlign === 'SPACE_BETWEEN' ? 'space-between' : align[n.primaryAxisAlign],
        align: align[n.counterAxisAlign],
        padding: [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft],
        gap: n.itemSpacing,
      };
      node.layoutItem = {
        minWidth: n.minWidth ?? undefined,
        maxWidth: n.maxWidth ?? undefined,
        minHeight: n.minHeight ?? undefined,
        maxHeight: n.maxHeight ?? undefined,
      };
    }
    warn.add('layout-sizing');
  }
  for (const e of n.effects) {
    if (e.visible && ['INNER_SHADOW', 'DROP_SHADOW'].includes(e.type)) {
      if (node.type === 'group') {
        warn.add('group-shadow');
        continue;
      }
      add.add('shadow');
      node.shadows ??= [];
      node.shadows.push({
        x: e.offset.x,
        y: e.offset.y,
        color: color(e.color),
        blur: e.radius,
        spread: e.spread,
        inset: e.type === 'INNER_SHADOW',
      });
    } else warn.add('other-effect');
  }
  if (raw?.effects?.length > n.effects.length) warn.add('other-effect');
  if (n.strokes.length) {
    if (node.type !== 'text' && node.type !== 'group' && !node.locks && solidStrokes(n).length) {
      add.add('solid-stroke');
      node.strokes = solidStrokes(n);
    }
    warn.add('stroke-details');
  }
  if (n.isMask) warn.add('mask');
  if (n.cornerSmoothing) warn.add('smoothing');
  if (
    n.type === 'VECTOR' &&
    (n.cornerRadius || n.vectorNetwork?.vertices.some((v) => v.cornerRadius))
  ) {
    warn.add('path-corners');
    delete node.radius;
  }
  if (Object.keys(n.boundVariables).length || Object.keys(n.variableModes).length)
    warn.add('variable-modes');
  if (n.blendMode !== 'PASS_THROUGH' && n.blendMode !== 'NORMAL') warn.add('blend');
  if (n.pluginData.length) warn.add('plugin-data');
  if (!raw) warn.add('expanded-instance-child');
  if (n.locked || raw?.locked) warn.add('source-lock');
  if (n.locked || raw?.locked || !raw || n.isMask || n.type === 'INSTANCE') node.locks = locks;
  return { node, add: new Set([...fillFeatures(node), ...add]), warn, raw };
}

// A direct navigation can be represented as an AK click. SDK reactions alone
// miss these records. Only the P4 probe reads overlay and dissolve semantics.
function links(layer, ids, prototypeNodes) {
  const { raw, node, add, warn } = layer;
  for (const edge of raw?.prototypeInteractions ?? []) {
    const action = edge.actions?.[0];
    const to = action?.transitionNodeID && ids.get(guid(action.transitionNodeID));
    if (
      !edge.isDeleted &&
      edge.event?.interactionType === 'ON_CLICK' &&
      edge.actions.length === 1 &&
      action.connectionType === 'INTERNAL_NODE' &&
      (action.navigationType === 'NAVIGATE' ||
        (prototypeNodes && action.navigationType === 'OVERLAY')) &&
      to &&
      !node.links
    ) {
      const link = { on: 'click', to };
      add.add('click');
      if (prototypeNodes) {
        // The import keeps page groups and component targets intact. These
        // edges express structure, not a runnable collection of AK screens.
        warn.add('grouped-page-target');
        if (prototypeNodes[to].type !== 'frame') warn.add('not-a-screen');
        if (action.navigationType === 'OVERLAY') {
          link.action = 'overlay';
          add.add('overlay');
          warn.add('overlay-position-and-dismissal');
        }
        if (action.transitionType === 'DISSOLVE') {
          link.transition = 'dissolve';
          add.add('dissolve');
          warn.add('transition-timing');
        } else if (action.transitionType) warn.add('transition-kind');
      }
      node.links = [link];
    } else if (prototypeNodes) warn.add('interaction-source-only');
    warn.add('prototype-behaviour');
  }
}

export function project(archive, lineage, viewports = new Map(), prototype = false) {
  const { graph, sources } = materializeDocument(archive.nodeChanges, archive.blobs);
  const records = new Map(archive.nodeChanges.map((r, i) => [guid(r.guid), { raw: r, index: i }]));
  if (records.size !== archive.nodeChanges.length) throw new Error('Ambiguous record IDs');
  const doc = emptyDesign(lineage);
  const tokens = new Map();
  for (const v of graph.variables.values()) {
    const values = Object.values(v.valuesByMode);
    if (v.type === 'COLOR' && values.length === 1 && typeof values[0].r === 'number') {
      const token = `color${tokens.size + 1}`;
      tokens.set(v.id, token);
      doc.tokens ??= {};
      doc.tokens[token] = { type: 'color', value: color(values[0]) };
    }
  }
  const layers = [],
    ids = new Map();
  function visit(parent, container, blocked, origin) {
    let descendantLocks = false;
    for (const child of graph.getChildren(parent.id)) {
      const record = records.get(sources.get(child.id));
      const id = `layer${layers.length + 1}`;
      const layer = projectLayer(child, parent, id, container.id, record?.raw, tokens);
      const { node, raw } = layer;
      if (record) {
        const key = guid(raw.guid);
        if (ids.has(key)) throw new Error('Ambiguous layer binding');
        ids.set(key, id);
        layer.index = record.index;
      }
      if (blocked) {
        node.locks = locks;
        layer.warn.add('inherited-lock');
      }
      layer.origin = origin;
      if (origin) {
        node.x -= origin.x;
        node.y -= origin.y;
      }
      if (layer.warn.has('vector-as-faces')) {
        const faces = regions(child.vectorNetwork, child.fills);
        const strokes = solidStrokes(child);
        if (strokes.length) {
          faces.push(networkStroke(child, strokes));
          layer.add.add('solid-stroke');
        }
        for (const face of faces) {
          for (const feature of fillFeatures(face)) layer.add.add(feature);
          const part = id + '-face' + node.children.length;
          node.children.push(part);
          doc.nodes[part] = {
            id: part,
            ...face,
            x: 0,
            y: 0,
            width: node.width,
            height: node.height,
          };
        }
      }
      layer.kind = child.type;
      layers.push(layer);
      doc.nodes[id] = node;
      container.children.push(id);
      layer.lockedBelow = visit(child, node, !!node.locks);
      if (layer.lockedBelow) layer.warn.add('protected-descendant');
      if (node.locks || layer.lockedBelow) descendantLocks = true;
    }
    return descendantLocks;
  }
  // One group per page. Remember each origin for edits, so moving one root
  // never changes the coordinates of its siblings on re-import.
  let offset = 0;
  for (const p of graph.getPages()) {
    const id = `page${doc.children.length + 1}`;
    if (!viewports.has(id)) {
      const children = graph.getChildren(p.id);
      const x = Math.floor(Math.min(...children.map((n) => n.x)));
      const y = Math.floor(Math.min(...children.map((n) => n.y)));
      const width = Math.max(...children.map((n) => n.x + n.width)) - x;
      const height = Math.max(...children.map((n) => n.y + n.height)) - y;
      viewports.set(
        id,
        children.length ? { x, y, width, height } : { x: 0, y: 0, width: 1, height: 1 },
      );
    }
    const origin = viewports.get(id);
    const page = {
      id,
      type: 'group',
      name: p.name,
      x: offset,
      y: 0,
      width: origin.width,
      height: origin.height,
      children: [],
      hidden: !p.visible,
    };
    if (p.locked) page.locks = locks;
    doc.nodes[id] = page;
    doc.children.push(id);
    visit(p, page, p.locked, origin);
    offset += page.width + 100;
  }
  for (const layer of layers) links(layer, ids, prototype ? doc.nodes : undefined);
  const design = serializeDesign(doc);
  const parsed = parseDesign(design);
  if (!parsed.ok)
    throw new Error('Invalid AK projection: ' + JSON.stringify(parsed.diagnostics.slice(0, 2)));
  return {
    design,
    document: parsed.document,
    prototype,
    layers,
    viewports,
    sourceOnly: [...records.entries()]
      .filter(([key]) => !ids.has(key))
      .map(([, r]) => ({ index: r.index, kind: r.raw.type })),
  };
}
