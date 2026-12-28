// Shared by the scrubber, standalone SVG and the frame encoder.
// Time is an absolute input. No animation state is stored in the native file.

import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { frameSvg } from '../../dist/canvas/io/export-svg.js';
import { samplePath } from '../../dist/deck/motion/timeline.js';
import { applyCommands } from '../../dist/design/commands/apply.js';
import { effectiveLocks } from '../../dist/design/commands/locks.js';
import { parseDesign } from '../../dist/design/parse.js';
import { nodeOf } from '../../dist/design/tree.js';

export function check(condition, message) {
  if (!condition) throw new Error(message);
}

export function keys(obj, allowed) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj), 'Expected a record');
  for (const key of Object.keys(obj)) check(allowed.includes(key), `Unknown field ${key}`);
}

function number(value, min, max) {
  check(
    Number.isFinite(value) && value >= min && value <= max,
    `Expected a number between ${min} and ${max}`,
  );
}

function point(p) {
  number(p.x, -1280, 2560);
  number(p.y, -720, 1440);
}

function validateMorph(node, parts) {
  check(
    node.type === 'path' && Array.isArray(parts) && parts.length === node.subpaths.length,
    'Morph needs matching paths',
  );
  for (const [i, part] of parts.entries()) {
    keys(part, ['closed', 'points']);
    const source = node.subpaths[i];
    check(
      part.closed === source.closed &&
        Array.isArray(part.points) &&
        part.points.length === source.points.length,
      'Morph topology changed',
    );
    for (const [j, p] of part.points.entries()) {
      keys(p, ['x', 'y', 'in', 'out']);
      point(p);
      for (const key of ['in', 'out']) {
        check(
          (p[key] === undefined) === (source.points[j][key] === undefined),
          'Morph handles must match',
        );
        if (p[key] !== undefined) {
          keys(p[key], ['x', 'y']);
          point(p[key]);
        }
      }
    }
  }
}

export function validateMotion(project) {
  const { design, frame, tracks, durationMs, policy } = project;
  check(['full', 'reduced', 'none'].includes(policy), 'Unknown motion policy');
  number(durationMs, 100, 10000);
  check(Number.isInteger(durationMs), 'Use whole milliseconds');
  const parsed = parseDesign(JSON.stringify(design));
  check(
    parsed.ok && !parsed.diagnostics.length,
    'Expected a valid native design with no unsupported fields',
  );
  check(typeof frame === 'string', 'Expected a frame ID');
  const root = nodeOf(design, frame);
  check(
    root &&
      design.children.length === 1 &&
      design.children[0] === frame &&
      ['artboard', 'frame'].includes(root.type) &&
      root.clip === true &&
      !root.rotation &&
      !root.flipX &&
      !root.flipY,
    'Use one upright clipped artboard or frame',
  );
  check(
    [root.width, root.height].every((n) => n >= 64 && n % 2 === 0) &&
      root.width <= 1280 &&
      root.height <= 720,
    'Use even dimensions between 64 and 1280 × 720',
  );
  check(
    Object.keys(design.nodes).length <= 128 && !Object.keys(design.assets ?? {}).length,
    'Use up to 128 local text and vector layers',
  );
  for (const node of Object.values(design.nodes)) {
    check(
      ['artboard', 'frame', 'group', 'text', 'shape', 'path'].includes(node.type) &&
        !node.layout &&
        !node.layoutItem &&
        !node.motion &&
        !node.links &&
        !node.constraints,
      'Use free text, shapes or paths without other motion or bindings',
    );
  }
  check(
    Object.values(design.nodes).some((node) => ['shape', 'path', 'text'].includes(node.type)),
    'Include at least one editable layer',
  );
  check(Array.isArray(tracks) && tracks.length <= 32, 'Use at most 32 motion tracks');
  const used = new Set();
  for (const track of tracks) {
    keys(track, ['layer', 'keyframes', 'path', 'morph']);
    const { layer, keyframes, path, morph } = track;
    check(typeof layer === 'string', 'Use a stable layer ID');
    const node = nodeOf(design, layer);
    check(
      node && ['shape', 'path', 'text'].includes(node.type) && !used.has(layer),
      'Use one track per text or vector layer',
    );
    used.add(layer);
    const locks = effectiveLocks(design, layer);
    check(
      Array.isArray(keyframes) &&
        keyframes.length >= 2 &&
        keyframes.length <= 32 &&
        keyframes[0]?.offset === 0 &&
        keyframes.at(-1)?.offset === 1,
      'Use 2 to 32 keyframes from offset 0 to 1',
    );
    let previous = -1;
    for (const key of keyframes) {
      keys(key, ['offset', 'x', 'y', 'rotation', 'opacity', 'shape']);
      number(key.offset, 0, 1);
      check(
        key.offset > previous &&
          Math.round(key.offset * durationMs) > Math.round(previous * durationMs),
        'Offsets must strictly increase',
      );
      check(
        Math.abs(Math.round(key.offset * durationMs) - key.offset * durationMs) < 1e-8,
        'Keyframes must land on whole milliseconds',
      );
      previous = key.offset;
      for (const value of Object.values(key))
        check(Number.isFinite(value), 'Expected numeric keyframes');
      number(key.x ?? 0, -1280, 1280);
      number(key.y ?? 0, -720, 720);
      number((key.rotation ?? 0) + (node.rotation ?? 0), -360, 360);
      number(key.opacity ?? 1, 0, 1);
      number(key.shape ?? 0, 0, 1);
      check(morph || !key.shape, 'Shape amount requires a morph target');
      check(
        !locks.includes('geometry') || (!path && !key.x && !key.y && !key.rotation),
        `Geometry is locked on ${layer}`,
      );
      check(!locks.includes('style') || (key.opacity ?? 1) === 1, `Style is locked on ${layer}`);
    }
    if (path !== undefined) {
      check(
        Array.isArray(path) && path.length >= 2 && path.length <= 64,
        'Use 2 to 64 path points',
      );
      for (const p of path) {
        keys(p, ['x', 'y', 'c1', 'c2']);
        point(p);
        for (const value of [p.c1, p.c2])
          if (value !== undefined) {
            keys(value, ['x', 'y']);
            point(value);
          }
      }
    }
    if (morph !== undefined) {
      check(
        !locks.includes('content') && !locks.includes('geometry'),
        `Path is locked on ${layer}`,
      );
      validateMorph(node, morph);
    }
  }
}

const mix = (a, b, t) => (t === 1 ? b : a + (b - a) * t);
const move = (a, b, t) => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) });

// The same cubic samples and distance-based pacing as #241.
function along(path, t) {
  if (t === 0) return path[0];
  if (t === 1) return path.at(-1);
  const points = samplePath(path);
  const distances = points.map((p, i) =>
    i ? Math.hypot(p.x - points[i - 1].x, p.y - points[i - 1].y) : 0,
  );
  let wanted = t * distances.reduce((sum, d) => sum + d, 0);
  for (let i = 1; i < points.length; i++) {
    if (distances[i] > 0 && wanted <= distances[i])
      return move(points[i - 1], points[i], wanted / distances[i]);
    wanted -= distances[i];
  }
  return points.at(-1);
}

function shape(source, target, t) {
  return source.map((part, i) => ({
    ...part,
    points: part.points.map((p, j) => {
      const q = target[i].points[j];
      return {
        ...p,
        ...move(p, q, t),
        ...(p.in ? { in: move(p.in, q.in, t) } : {}),
        ...(p.out ? { out: move(p.out, q.out, t) } : {}),
      };
    }),
  }));
}

export function freeze(project, ms) {
  number(ms, 0, project.durationMs);
  const offset = ms / project.durationMs;
  const commands = project.tracks.map(({ layer, keyframes, path, morph }) => {
    const node = project.design.nodes[layer];
    const right = keyframes.findIndex((frame, i) => i > 0 && frame.offset >= offset);
    const a = keyframes[right - 1],
      b = keyframes[right];
    const t = (offset - a.offset) / (b.offset - a.offset);
    const at = (field, fallback = 0) => mix(a[field] ?? fallback, b[field] ?? fallback, t);
    const origin = path ? along(path, offset) : node;
    const props = { x: origin.x + at('x'), y: origin.y + at('y') };
    if (node.rotation !== undefined || at('rotation'))
      props.rotation = (node.rotation ?? 0) + at('rotation');
    if (node.opacity !== undefined || at('opacity', 1) !== 1)
      props.opacity = (node.opacity ?? 1) * at('opacity', 1);
    if (morph) props.subpaths = shape(node.subpaths, morph, at('shape'));
    return { type: 'set', id: layer, props };
  });
  if (!commands.length) return project.design;
  const result = applyCommands(project.design, commands, { allowLockChanges: false });
  check(result.ok, result.message);
  return result.document;
}

export function snapshot(project, ms) {
  const design = freeze(project, ms);
  const frame = prepareFrame(design, project.frame, 'svg');
  check(!frame.notDrawn.size, 'Resolve unsupported layer effects before playback');
  return frameSvg(frame);
}
