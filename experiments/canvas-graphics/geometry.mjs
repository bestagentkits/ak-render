// Clipper works on an integer grid. Never approximate curves or cross a
// process boundary without a point budget.
import Clipper from 'clipper-lib';
import { nodeOutline } from '../../dist/canvas/vector/bounds-hit.js';
import { layerPaint } from '../../dist/canvas/vector/paint.js';
import {
  flatten,
  mapSubpaths,
  pathBounds,
  segmentsOf,
  stepsFor,
} from '../../dist/canvas/vector/path.js';
import { apply, localMatrix } from '../../dist/design/index.js';

export function requireInput(ok, message) {
  if (!ok) throw new Error(message);
}

export function fields(value, names) {
  requireInput(value && typeof value === 'object' && !Array.isArray(value), 'Expected an object');
  for (const key of Object.keys(value))
    requireInput(names.includes(key), `Unsupported field ${key}`);
}

export function pathBox(subpaths) {
  const box = pathBounds(subpaths);
  requireInput(box, 'Empty path');
  return { ...box, subpaths: mapSubpaths(subpaths, (p) => ({ x: p.x - box.x, y: p.y - box.y })) };
}

const grid = 256;
const tolerance = 0.1;
const modes = new Map([
  ['union', Clipper.ClipType.ctUnion],
  ['intersect', Clipper.ClipType.ctIntersection],
  ['subtract', Clipper.ClipType.ctDifference],
  ['xor', Clipper.ClipType.ctXor],
]);

function polygon(doc, node, stroke) {
  requireInput(!layerPaint(doc, node).unresolved.length, 'Resolve missing paint tokens');
  const outline = nodeOutline(doc, node, node);
  requireInput(
    outline && !node.shadows?.length && !node.motion && !node.links?.length,
    'Use an ordinary shape or path without effects or interactions',
  );
  let budget = 512;
  const m = localMatrix(node);
  const paths = outline.subpaths.map((sub) => {
    requireInput(sub.closed || stroke, 'Boolean operands must be closed');
    for (const s of segmentsOf(sub)) {
      budget -= s.straight ? 1 : stepsFor(s, tolerance);
      requireInput(budget >= 0, 'More than 512 segments on one operand');
    }
    const points = flatten(sub, tolerance);
    if (sub.closed) points.pop();
    const path = points.map((p) => {
      const q = apply(m, p);
      return { X: Math.round(q.x * grid), Y: Math.round(q.y * grid) };
    });
    requireInput(
      path.length >= (sub.closed ? 3 : 2) &&
        path.every((p, i) => {
          if (!sub.closed && !i) return true;
          const prior = path[(i + path.length - 1) % path.length];
          return p.X !== prior.X || p.Y !== prior.Y;
        }),
      'Degenerate or sub-grid edge',
    );
    return path;
  });
  return {
    paths,
    closed: outline.subpaths.map((s) => s.closed),
    rule:
      outline.fillRule === 'evenodd'
        ? Clipper.PolyFillType.pftEvenOdd
        : Clipper.PolyFillType.pftNonZero,
  };
}

function boolean(doc, [first, second], op) {
  const [a, b] = [first, second].map((node) => {
    requireInput(
      node.fills?.length === 1 && node.fills[0].kind === 'solid' && !node.strokes?.length,
      'Use one solid fill without a stroke',
    );
    return polygon(doc, node, false);
  });
  const clip = new Clipper.Clipper(Clipper.Clipper.ioStrictlySimple);
  for (const path of a.paths)
    requireInput(clip.AddPath(path, Clipper.PolyType.ptSubject, true), 'Invalid subject');
  for (const path of b.paths)
    requireInput(clip.AddPath(path, Clipper.PolyType.ptClip, true), 'Invalid clip');
  const paths = [];
  requireInput(clip.Execute(modes.get(op), paths, a.rule, b.rule), 'Boolean operation failed');
  return {
    paths,
    fill: first.fills[0],
    note: 'Result takes the first operand’s solid fill and opacity.',
  };
}

function outline(doc, source) {
  const stroke = source.strokes?.[0];
  requireInput(
    source.strokes?.length === 1 &&
      !source.fills?.length &&
      stroke.paint.kind === 'solid' &&
      typeof stroke.width === 'number' &&
      stroke.width >= (1 / grid) * 2 &&
      stroke.width <= 2048 &&
      !stroke.dash?.length &&
      (!stroke.align || stroke.align === 'center') &&
      stroke.join !== 'bevel',
    'Outline needs one solid centered stroke, butt, square or round caps, miter or round joins and no fill',
  );
  const { paths, closed } = polygon(doc, source, true);
  const cap =
    stroke.cap === 'round'
      ? Clipper.EndType.etOpenRound
      : stroke.cap === 'square'
        ? Clipper.EndType.etOpenSquare
        : Clipper.EndType.etOpenButt;
  const join = stroke.join === 'round' ? Clipper.JoinType.jtRound : Clipper.JoinType.jtMiter;
  const offset = new Clipper.ClipperOffset(4, grid * tolerance);
  for (const [i, p] of paths.entries())
    offset.AddPath(p, join, closed[i] ? Clipper.EndType.etClosedLine : cap);
  const result = [];
  offset.Execute(result, (stroke.width * grid) / 2);
  return {
    paths: result,
    fill: stroke.paint,
    note: 'Stroke converted to a filled outline. Sharp miter fallbacks can differ.',
  };
}

export function combine(doc, nodes, action) {
  const { paths, fill, note } =
    action.op === 'outline' ? outline(doc, nodes[0]) : boolean(doc, nodes, action.op);
  requireInput(
    paths.length > 0 && paths.length <= 1000 && paths.reduce((n, p) => n + p.length, 0) <= 20000,
    'Empty or oversized result. Original layers retained',
  );
  const parts = paths.map((path) => ({
    closed: true,
    points: path.map((p) => ({ x: p.X / grid, y: p.Y / grid })),
  }));
  return {
    node: {
      type: 'path',
      id: action.id,
      ...pathBox(parts),
      fillRule: 'nonzero',
      fills: [fill],
      opacity: nodes[0].opacity ?? 1,
    },
    note: `${note} Curves sampled at 0.1 design units on a 1/256 grid.`,
  };
}

const same = (a, b) => a.x === b.x && a.y === b.y;
function point(p) {
  fields(p, ['x', 'y']);
  requireInput(Number.isFinite(p.x) && Number.isFinite(p.y), 'Expected finite x and y');
  return { x: p.x, y: p.y };
}

// Shared endpoints are the graph. Edge order is native subpath order. A
// junction can have more than two outgoing edges, each with its own handles.
export function network(action) {
  const { id, vertices, edges, color, width } = action;
  requireInput(
    Array.isArray(vertices) &&
      vertices.length >= 2 &&
      vertices.length <= 1000 &&
      Array.isArray(edges) &&
      edges.length >= 1 &&
      edges.length <= 1000,
    'Invalid network size',
  );
  const points = vertices.map(point);
  requireInput(
    new Set(points.map((p) => [p.x, p.y].join(','))).size === vertices.length,
    'Coincident vertices',
  );
  const used = new Set();
  const subpaths = edges.map((edge) => {
    fields(edge, ['from', 'to', 'out', 'in']);
    const { from, to } = edge;
    for (const id of [from, to]) {
      requireInput(Number.isInteger(id) && points[id] && from !== to, 'Invalid network endpoint');
      used.add(id);
    }
    return {
      closed: false,
      points: [
        { ...points[from], ...(edge.out ? { out: point(edge.out) } : {}) },
        { ...points[to], ...(edge.in ? { in: point(edge.in) } : {}) },
      ],
    };
  });
  requireInput(used.size === points.length, 'Isolated network vertex');
  requireInput(
    typeof width === 'number' && width > 0 && typeof color === 'string',
    'Network stroke needs width and color',
  );
  return {
    id,
    type: 'path',
    ...pathBox(subpaths),
    strokes: [{ paint: { kind: 'solid', color }, width, cap: 'round', join: 'round' }],
  };
}

export function moveVertex(node, action) {
  requireInput(
    node.type === 'path' && node.subpaths.every((part) => !part.closed && part.points.length === 2),
    'Expected an edge network',
  );
  const from = point(action.from);
  const to = point(action.to);
  const points = node.subpaths.flatMap((part) => part.points);
  requireInput(
    points.some((p) => same(p, from)) && !points.some((p) => same(p, to)),
    'Missing vertex or destination already occupied',
  );
  const delta = (p) => ({ x: p.x + to.x - from.x, y: p.y + to.y - from.y });
  const subpaths = node.subpaths.map((part) => ({
    ...part,
    points: part.points.map((p) =>
      same(p, from)
        ? {
            ...p,
            ...to,
            ...(p.in ? { in: delta(p.in) } : {}),
            ...(p.out ? { out: delta(p.out) } : {}),
          }
        : p,
    ),
  }));
  // Refit the path box, keeping every stationary point in parent space.
  const fitted = pathBox(subpaths);
  const center = apply(localMatrix(node), {
    x: fitted.x + fitted.width / 2,
    y: fitted.y + fitted.height / 2,
  });
  return [
    {
      type: 'set',
      id: node.id,
      props: { ...fitted, x: center.x - fitted.width / 2, y: center.y - fitted.height / 2 },
    },
  ];
}
