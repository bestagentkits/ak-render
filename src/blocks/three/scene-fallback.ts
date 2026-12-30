/**
 * The static scene: what a reader sees with no JavaScript, no WebGL, in print
 * before the live frame exists, and in a screenshot of the source.
 *
 * The compiler projects every object through the same camera the runtime uses
 * and draws a labelled, shaded SVG still (floor, contact shadows and solids),
 * so the poster agrees with the live scene without a browser. Numbers are
 * rounded, so output stays byte-deterministic.
 */

import { stableHash } from '../../hash.js';
import type { JsonValue } from '../../json.js';
import { escapeAttribute, escapeText } from '../../render/escape.js';
import {
  boxFaces,
  circle,
  type Face,
  hull,
  icosahedronFaces,
  type Point,
  torusKnot,
} from './scene-shapes.js';

export type Vec3 = [number, number, number];

export interface SceneCamera {
  position: Vec3;
  target: Vec3;
  fov: number;
}

export interface PlacedObject {
  id: string;
  label: string;
  description: string;
  shape: string;
  tone: string;
  size: number;
  world: Vec3;
  scale: number;
  /** Box edge lengths when they differ per axis (a model's bounds); a cube of size otherwise. */
  extent?: Vec3;
  /** The object's own Euler XYZ degrees, when it is turned. */
  rotation?: Vec3;
}

const DEG = Math.PI / 180;

export function vec(value: JsonValue | undefined, fallback: Vec3): Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number')
    ? (value as Vec3)
    : fallback;
}

/** Rotate by Euler XYZ degrees, the order Three.js uses by default. */
function rotate(p: Vec3, r: Vec3): Vec3 {
  let [x, y, z] = p;
  const [a, b, c] = [r[0] * DEG, r[1] * DEG, r[2] * DEG];
  // Object3D applies Rz * Ry * Rx to a local point: X first.
  [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
  [x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)];
  [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
  return [x, y, z];
}

interface Frame {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
  parent?: string;
}

/** World positions of every object, applying the parent chain. */
export function placeObjects(objects: readonly Record<string, JsonValue>[]): PlacedObject[] {
  const frames = new Map<string, Frame>();
  for (const object of objects) {
    frames.set(String(object.id), {
      position: vec(object.position, [0, 0, 0]),
      rotation: vec(object.rotation, [0, 0, 0]),
      scale: vec(object.scale, [1, 1, 1]),
      ...(typeof object.parent === 'string' ? { parent: object.parent } : {}),
    });
  }
  const worldOf = (id: string, guard: number): { p: Vec3; s: number } => {
    const frame = frames.get(id);
    if (frame === undefined || guard > 16) return { p: [0, 0, 0], s: 1 };
    const own = Math.max(...frame.scale);
    if (frame.parent === undefined || !frames.has(frame.parent))
      return { p: frame.position, s: own };
    const parent = frames.get(frame.parent) as Frame;
    const up = worldOf(frame.parent, guard + 1);
    const local = rotate(
      [
        frame.position[0] * parent.scale[0],
        frame.position[1] * parent.scale[1],
        frame.position[2] * parent.scale[2],
      ],
      parent.rotation,
    );
    // The parent's own rotation is folded in above; its ancestors' rotations are
    // approximated by translation only, which is enough for a labelled plan.
    return { p: [up.p[0] + local[0], up.p[1] + local[1], up.p[2] + local[2]], s: up.s * own };
  };
  return objects.map((object) => {
    const id = String(object.id);
    const world = worldOf(id, 0);
    return {
      id,
      label: typeof object.label === 'string' ? object.label : id,
      description: typeof object.description === 'string' ? object.description : '',
      shape: typeof object.shape === 'string' ? object.shape : 'box',
      tone: typeof object.tone === 'string' ? object.tone : 'accent',
      size: typeof object.size === 'number' ? object.size : 1,
      world: world.p,
      scale: world.s,
      ...(Array.isArray(object.extent) ? { extent: vec(object.extent, [1, 1, 1]) } : {}),
      ...(Array.isArray(object.rotation) && object.rotation.length === 3
        ? { rotation: vec(object.rotation, [0, 0, 0]) }
        : {}),
    };
  });
}

const W = 640;
const H = 360;
const round = (n: number) => Math.round(n * 10) / 10;

/** Perspective projection of a world point; null when behind the camera. */
export function project(
  p: Vec3,
  camera: SceneCamera,
): { x: number; y: number; depth: number } | null {
  const [cx, cy, cz] = camera.position;
  const forward = normalize([camera.target[0] - cx, camera.target[1] - cy, camera.target[2] - cz]);
  const right = normalize(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const d: Vec3 = [p[0] - cx, p[1] - cy, p[2] - cz];
  const depth = dot(d, forward);
  if (depth <= 0.01) return null;
  const f = H / 2 / Math.tan((camera.fov * DEG) / 2);
  return { x: W / 2 + (dot(d, right) * f) / depth, y: H / 2 - (dot(d, up) * f) / depth, depth };
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

// Key light from above and slightly in front, so the top reads brightest.
const LIGHT = normalize([-0.45, 1, 0.6]);
const opacity = (n: number) => Math.round(n * 100) / 100;

/** Screen points as an SVG list. */
const list = (points: readonly Point[]): string =>
  points.map((p) => `${round(p.x)},${round(p.y)}`).join(' ');

/** An object's local point in the world. */
function placed(object: PlacedObject, local: Vec3): Vec3 {
  const p = object.rotation === undefined ? local : rotate(local, object.rotation);
  return [object.world[0] + p[0], object.world[1] + p[1], object.world[2] + p[2]];
}

function halves(object: PlacedObject): Vec3 {
  const half = (object.size * object.scale) / 2;
  return object.extent
    ? [object.extent[0] / 2, object.extent[1] / 2, object.extent[2] / 2]
    : [half, half, half];
}

/** One object, ready to draw: what bounds it in the world and how to paint it. */
interface Solid {
  /** World points that bound the shape: its footprint, its underside and its label's place. */
  readonly extent: readonly Vec3[];
  /** Markup and the screen points it covers, or null when any is behind the camera. */
  draw(): { markup: string; points: readonly Point[] } | null;
}

function screen(points: readonly Vec3[], camera: SceneCamera) {
  const out = points.map((point) => project(point, camera));
  return out.every((p) => p !== null) ? (out as { x: number; y: number; depth: number }[]) : null;
}

/** Flat-shaded faces that look at the camera; `solid` hides the far side. */
function faceted(
  object: PlacedObject,
  camera: SceneCamera,
  faces: readonly Face[],
  solid = true,
): Solid {
  const world = faces.map((face) => ({
    corners: face.corners.map((corner) => placed(object, corner)),
    normal: object.rotation === undefined ? face.normal : rotate(face.normal, object.rotation),
  }));
  const extent = world.flatMap((face) => face.corners);
  return {
    extent,
    draw() {
      let markup = '';
      const covered: Point[] = [];
      for (const face of world) {
        const first = face.corners[0] as Vec3;
        const toCamera: Vec3 = [
          camera.position[0] - first[0],
          camera.position[1] - first[1],
          camera.position[2] - first[2],
        ];
        const facing = dot(face.normal, toCamera);
        if (solid && facing <= 0) continue;
        const points = screen(face.corners, camera);
        if (points === null) return null;
        covered.push(...points);
        const corners = list(points);
        const light = Math.max(0, dot(face.normal, LIGHT) * (facing < 0 ? -1 : 1));
        const shade = opacity(0.34 * (1 - light));
        const glow = opacity(Math.max(0, light - 0.55) * 0.4);
        markup +=
          `<polygon class="ak-3d-face" points="${corners}"/><polygon class="ak-3d-sheen" points="${corners}" fill="url(#ak-3d-sheen)"/>` +
          (shade > 0
            ? `<polygon class="ak-3d-shade" points="${corners}" fill-opacity="${shade}"/>`
            : '') +
          (glow > 0
            ? `<polygon class="ak-3d-sheen" points="${corners}" fill="#fff" fill-opacity="${glow}"/>`
            : '');
      }
      return { markup, points: covered };
    },
  };
}

function ball(object: PlacedObject, camera: SceneCamera): Solid {
  const r = halves(object)[0];
  const [x, y, z] = object.world;
  return {
    extent: [
      [x - r, y - r, z],
      [x + r, y + r, z],
      [x, y, z - r],
      [x, y, z + r],
    ],
    draw() {
      const at = project(object.world, camera);
      if (at === null) return null;
      const radius = (r * H) / 2 / Math.tan((camera.fov * DEG) / 2) / at.depth;
      const disc = `cx="${round(at.x)}" cy="${round(at.y)}" r="${round(radius)}"`;
      return {
        markup: `<circle class="ak-3d-face ak-3d-round" ${disc}/><circle class="ak-3d-sheen" ${disc} fill="url(#ak-3d-ball-shade)"/><circle class="ak-3d-sheen" ${disc} fill="url(#ak-3d-ball-light)"/>`,
        points: [
          { x: at.x - radius, y: at.y - radius },
          { x: at.x + radius, y: at.y + radius },
        ],
      };
    },
  };
}

/** A cylinder, or a cone when the top is a single point. */
function column(object: PlacedObject, camera: SceneCamera, cone: boolean): Solid {
  const half = halves(object);
  const top = cone
    ? [placed(object, [0, half[1], 0])]
    : circle(half[0], 32, 'xz', half[1]).map((p) => placed(object, p));
  const base = circle(half[0], 32, 'xz', -half[1]).map((p) => placed(object, p));
  const axis: Vec3 = object.rotation === undefined ? [0, 1, 0] : rotate([0, 1, 0], object.rotation);
  const sees = (centre: Vec3, direction: number): boolean =>
    dot(axis, [
      camera.position[0] - centre[0],
      camera.position[1] - centre[1],
      camera.position[2] - centre[2],
    ]) *
      direction >
    0;
  return {
    extent: [...top, ...base],
    draw() {
      const upper = screen(top, camera);
      const lower = screen(base, camera);
      if (upper === null || lower === null) return null;
      const outline = hull([...upper, ...lower]);
      const around = list(outline);
      let markup = `<polygon class="ak-3d-face ak-3d-round" points="${around}"/><polygon class="ak-3d-sheen" points="${around}" fill="url(#ak-3d-side)"/>`;
      const cap = (points: readonly Point[], paint: string): string =>
        `<polygon class="ak-3d-face ak-3d-round" points="${list(points)}"/><polygon class="ak-3d-sheen" points="${list(points)}" ${paint}/>`;
      if (!cone && sees(placed(object, [0, half[1], 0]), 1))
        markup += cap(upper, 'fill="#fff" fill-opacity=".18"');
      if (sees(placed(object, [0, -half[1], 0]), -1))
        markup += cap(lower, 'fill="#000" fill-opacity=".3"');
      return { markup, points: outline };
    },
  };
}

/**
 * A tube swept along a closed path: each stretch is a dark rim, the tone and a
 * highlight, painted far to near so a knot crosses over itself correctly.
 */
function tube(
  object: PlacedObject,
  camera: SceneCamera,
  path: readonly Vec3[],
  radius: number,
  stretches: number,
): Solid {
  const world = path.map((p) => placed(object, p));
  return {
    extent: world,
    draw() {
      const points = screen(world, camera);
      const centre = project(object.world, camera);
      if (points === null || centre === null) return null;
      const width = (2 * radius * H) / 2 / Math.tan((camera.fov * DEG) / 2) / centre.depth;
      const size = points.length / stretches;
      // Each stretch runs one point into the next, so no seam shows between them.
      const length = stretches === 1 ? size : size + 2;
      const pieces = Array.from({ length: stretches }, (_, index) => {
        const run = Array.from(
          { length },
          (_, step) => points[(index * size + step) % points.length] as (typeof points)[number],
        );
        return { run, depth: run.reduce((total, p) => total + p.depth, 0) / run.length, index };
      }).sort((a, b) => b.depth - a.depth || a.index - b.index);
      const shift = (dx: number, dy: number): string =>
        ` transform="translate(${round(width * dx)} ${round(width * dy)})"`;
      const markup = pieces
        .map(({ run }) => {
          const d = `M${run.map((p) => `${round(p.x)} ${round(p.y)}`).join('L')}${stretches === 1 ? 'Z' : ''}`;
          const line = `fill="none" stroke-linejoin="round" d="${d}"`;
          const paint = (colour: string, alpha: number, share: number, move = ''): string =>
            `<path ${line} stroke="${colour}" stroke-opacity="${alpha}" stroke-width="${round(width * share)}"${move}/>`;
          return (
            `<path ${line} stroke="#000" stroke-opacity=".4" stroke-width="${round(width + 1.6)}"/>` +
            `<path ${line} stroke-width="${round(width)}"/>` +
            paint('#000', 0.2, 0.46, shift(0.06, 0.22)) +
            paint('#fff', 0.16, 0.5, shift(-0.07, -0.14)) +
            paint('#fff', 0.34, 0.16, shift(-0.12, -0.2))
          );
        })
        .join('');
      const pad = width / 2;
      return {
        markup,
        points: points.flatMap((p) => [
          { x: p.x - pad, y: p.y - pad },
          { x: p.x + pad, y: p.y + pad },
        ]),
      };
    },
  };
}

function solidOf(object: PlacedObject, camera: SceneCamera): Solid {
  const size = object.size * object.scale;
  switch (object.shape) {
    case 'sphere':
      return ball(object, camera);
    case 'icosahedron':
      return faceted(object, camera, icosahedronFaces(size / 2));
    case 'cylinder':
      return column(object, camera, false);
    case 'cone':
      return column(object, camera, true);
    case 'torus':
      return tube(object, camera, circle(size / 2, 48, 'xy'), size / 6, 1);
    case 'torus-knot':
      return tube(object, camera, torusKnot(size / 3, 96), size / 10, 24);
    case 'plane': {
      const [x, y] = halves(object);
      const corners: Vec3[] = [
        [-x, -y, 0],
        [x, -y, 0],
        [x, y, 0],
        [-x, y, 0],
      ];
      return faceted(object, camera, [{ normal: [0, 0, 1], corners }], false);
    }
    default:
      return faceted(object, camera, boxFaces(halves(object)));
  }
}

/** A polygon lying on the floor, or nothing when part of it is behind the camera. */
function onFloor(points: readonly Vec3[], camera: SceneCamera, paint: string): string {
  const projected = screen(points, camera);
  return projected === null ? '' : `<polygon points="${list(projected)}" ${paint}/>`;
}

/**
 * The ground the scene stands on: the authored base plate when there is one,
 * ruled so it reads in perspective, or else a soft disc under the subject.
 */
function floorMarkup(
  plate: PlacedObject | undefined,
  level: number,
  subjects: readonly Solid[],
  camera: SceneCamera,
): string {
  if (plate !== undefined) {
    const [x, y] = halves(plate);
    const at = (u: number, v: number): Vec3 => placed(plate, [u * x, v * y, 0]);
    const rule = [-0.6, -0.2, 0.2, 0.6]
      .flatMap((t) => [
        [at(t, -1), at(t, 1)],
        [at(-1, t), at(1, t)],
      ])
      .map((ends) => {
        const points = screen(ends, camera);
        return points === null
          ? ''
          : `<polyline points="${list(points)}" fill="none" stroke="currentColor" stroke-opacity=".08"/>`;
      })
      .join('');
    return `${onFloor(
      [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)],
      camera,
      'fill="url(#ak-3d-floor)" stroke="currentColor" stroke-opacity=".22"',
    )}${rule}`;
  }
  const points = subjects.flatMap((solid) => solid.extent);
  if (points.length === 0) return '';
  const middle = (axis: 0 | 2): number => {
    const values = points.map((p) => p[axis]);
    return (Math.min(...values) + Math.max(...values)) / 2;
  };
  const [x, z] = [middle(0), middle(2)];
  const reach = Math.max(...points.map((p) => Math.sqrt((p[0] - x) ** 2 + (p[2] - z) ** 2)));
  const disc = circle(reach * 1.45, 48, 'xz', level).map((p): Vec3 => [p[0] + x, p[1], p[2] + z]);
  return onFloor(disc, camera, 'fill="url(#ak-3d-floor)"');
}

/** The soft shadow an object drops on the floor, wider and fainter the higher it floats. */
function contactShadow(solid: Solid, level: number, camera: SceneCamera): string {
  const xs = solid.extent.map((p) => p[0]);
  const zs = solid.extent.map((p) => p[2]);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2;
  const z = (Math.min(...zs) + Math.max(...zs)) / 2;
  const reach = Math.max(Math.max(...xs) - x, Math.max(...zs) - z);
  if (reach <= 0) return '';
  const gap = Math.max(0, Math.min(...solid.extent.map((p) => p[1])) - level);
  const spread = reach * (1.35 + Math.min(1, gap / (reach * 4)));
  const strength = opacity(Math.max(0.3, 1 - gap / (reach * 5)));
  const disc = circle(spread, 24, 'xz', level).map((p): Vec3 => [p[0] + x, p[1], p[2] + z]);
  return onFloor(disc, camera, `fill="url(#ak-3d-contact)" fill-opacity="${strength}"`);
}

const stop = (offset: number, colour: string, alpha: number): string =>
  `<stop offset="${offset}" stop-color="${colour}" stop-opacity="${alpha}"/>`;

const GRADIENTS: Readonly<Record<string, readonly [tag: string, at: string, stops: string]>> = {
  'ak-3d-sheen': [
    'linearGradient',
    'x1="0" y1="0" x2="0" y2="1"',
    stop(0, '#fff', 0.28) + stop(1, '#fff', 0),
  ],
  'ak-3d-side': [
    'linearGradient',
    'x1="0" y1="0" x2="1" y2="0"',
    stop(0, '#000', 0.08) +
      stop(0.28, '#fff', 0.34) +
      stop(0.55, '#fff', 0) +
      stop(1, '#000', 0.46),
  ],
  'ak-3d-ball-light': [
    'radialGradient',
    'cx=".34" cy=".28" r=".52"',
    stop(0, '#fff', 0.62) + stop(1, '#fff', 0),
  ],
  'ak-3d-ball-shade': [
    'radialGradient',
    'cx=".38" cy=".32" r=".74"',
    stop(0.45, '#000', 0) + stop(1, '#000', 0.52),
  ],
  'ak-3d-floor': [
    'radialGradient',
    'cx=".5" cy=".5" r=".6"',
    stop(0, 'currentColor', 0.12) + stop(0.7, 'currentColor', 0.07) + stop(1, 'currentColor', 0.01),
  ],
  'ak-3d-contact': [
    'radialGradient',
    'cx=".5" cy=".5" r=".5"',
    stop(0, '#000', 0.34) + stop(0.55, '#000', 0.18) + stop(1, '#000', 0),
  ],
};

/**
 * The gradients the drawing refers to, under ids of its own: a poster hidden by
 * `display:none` must not take another poster's paint with it.
 */
function withDefs(body: string, key: string): string {
  const suffix = stableHash(`${key}|${body}`).slice(0, 8);
  let painted = body;
  let defs = '';
  for (const [id, [tag, at, stops]] of Object.entries(GRADIENTS)) {
    if (!body.includes(`url(#${id})`)) continue;
    painted = painted.replaceAll(`url(#${id})`, `url(#${id}-${suffix})`);
    defs += `<${tag} id="${id}-${suffix}" ${at}>${stops}</${tag}>`;
  }
  return defs === '' ? painted : `<defs>${defs}</defs>${painted}`;
}

/** A neutral plane lying flat is the floor; the live scene shows only the shadows on it. */
function isPlate(object: PlacedObject): boolean {
  if (object.shape !== 'plane' || object.tone !== 'neutral') return false;
  const normal = rotate([0, 0, 1], object.rotation ?? [0, 0, 0]);
  return Math.abs(normal[1]) > 0.9;
}

/** The labelled, shaded still of the scene. */
export function scenePoster(
  objects: readonly PlacedObject[],
  camera: SceneCamera,
  label: string,
): string {
  const plate = objects.find(isPlate);
  const drawn = objects
    .filter((object) => object.shape !== 'group')
    .filter((object) => !(object.shape === 'plane' && object.tone === 'neutral'))
    .map((object) => ({
      object,
      at: project(object.world, camera),
      solid: solidOf(object, camera),
    }))
    .filter((entry) => entry.at !== null)
    .sort(
      (a, b) => (b.at?.depth ?? 0) - (a.at?.depth ?? 0) || a.object.id.localeCompare(b.object.id),
    );
  const solids = drawn.map((entry) => entry.solid);
  const bottoms = solids.flatMap((solid) => solid.extent.map((p) => p[1]));
  const level =
    plate !== undefined ? plate.world[1] : bottoms.length > 0 ? Math.min(...bottoms) : 0;
  const floor = `${floorMarkup(plate, level, solids, camera)}${solids
    .map((solid) => contactShadow(solid, level, camera))
    .join('')}`;
  const marks = drawn
    .map(({ object, at, solid }) => {
      const shape = solid.draw();
      if (shape === null || at === null) return '';
      const low = Math.max(at.y, ...shape.points.map((p) => p.y));
      return `<g class="ak-3d-mark" data-tone="${escapeAttribute(object.tone)}">${shape.markup}<text x="${round(
        at.x,
      )}" y="${round(Math.min(H - 6, low + 17))}">${escapeText(object.label)}</text></g>`;
    })
    .join('');
  const body = `${floor === '' ? '' : `<g class="ak-3d-floor">${floor}</g>`}${marks}`;
  return `<svg class="ak-3d-poster" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeAttribute(
    label,
  )}" preserveAspectRatio="xMidYMid meet">${withDefs(body, label)}</svg>`;
}

/** Bounding radius of a drawn object; a plane is flat, so its corners set the extent. */
function radiusOf(object: PlacedObject): number {
  const half = (object.size * object.scale) / 2;
  if (object.shape === 'plane') return half * Math.SQRT2;
  if (object.shape === 'sphere' || object.shape === 'icosahedron') return half;
  // Boxes, cylinders, cones and tori: the corner of the enclosing cube.
  return half * Math.sqrt(3);
}

const FILL = 0.84;
const ELEVATION = 28 * DEG;

/**
 * Points that bound what each object shows on screen: the eight corners of its
 * enclosing cube, pulled in to the sphere for round shapes. Tighter than a
 * sphere's axis points, so the framing hugs the subject.
 */
function extremes(objects: readonly PlacedObject[]): Vec3[] {
  return objects.flatMap((object) => {
    const half = (object.size * object.scale) / 2;
    const round = object.shape === 'sphere' || object.shape === 'icosahedron';
    const h = round ? half * 0.82 : half;
    const [x, y, z] = object.world;
    const corners: Vec3[] = [];
    for (const dx of [-h, h])
      for (const dy of [-h, h]) for (const dz of [-h, h]) corners.push([x + dx, y + dy, z + dz]);
    return round
      ? [...corners, [x + half, y, z], [x - half, y, z], [x, y + half, z], [x, y - half, z]]
      : corners;
  });
}

/** Screen-space bounds of points from this camera, or null when any is behind it. */
function screenBounds(
  points: readonly Vec3[],
  camera: SceneCamera,
): { minX: number; maxX: number; minY: number; maxY: number } | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    const at = project(point, camera);
    if (at === null) return null;
    minX = Math.min(minX, at.x);
    maxX = Math.max(maxX, at.x);
    minY = Math.min(minY, at.y);
    maxY = Math.max(maxY, at.y);
  }
  return { minX, maxX, minY, maxY };
}
/** True when every point lands inside the central FILL share of the frame. */
function fits(points: readonly Vec3[], camera: SceneCamera): boolean {
  return points.every((point) => {
    const at = project(point, camera);
    return (
      at !== null &&
      Math.abs(at.x - W / 2) <= (W / 2) * FILL &&
      Math.abs(at.y - H / 2) <= (H / 2) * FILL
    );
  });
}

/** How much the pickable objects cover each other from this camera, in pixels. */
function overlap(objects: readonly PlacedObject[], camera: SceneCamera): number {
  const f = H / 2 / Math.tan((camera.fov * DEG) / 2);
  const marks = objects.flatMap((object) => {
    const at = project(object.world, camera);
    return at === null ? [] : [{ x: at.x, y: at.y, r: (radiusOf(object) * f) / at.depth }];
  });
  let total = 0;
  for (let i = 0; i < marks.length; i += 1) {
    for (let j = i + 1; j < marks.length; j += 1) {
      const a = marks[i] as (typeof marks)[number];
      const b = marks[j] as (typeof marks)[number];
      total += Math.max(0, a.r + b.r - Math.hypot(a.x - b.x, a.y - b.y));
    }
  }
  return total;
}

/**
 * The camera a scene uses: authored, or framed by the compiler. The framing
 * tries eight azimuths at a fixed elevation, keeps the one where the pickable
 * objects hide each other least, and moves in until the scene fills 80% of the
 * frame. Every step is arithmetic on the spec, so the result is deterministic.
 */
export function frameCamera(
  objects: readonly PlacedObject[],
  authored: JsonValue | undefined,
): SceneCamera {
  const given =
    authored !== null && typeof authored === 'object' && !Array.isArray(authored) ? authored : {};
  const fov = typeof given.fov === 'number' ? given.fov : 30;
  const drawn = objects.filter((object) => object.shape !== 'group');
  if (Array.isArray(given.position)) {
    return { position: vec(given.position, [0, 0, 0]), target: vec(given.target, [0, 0, 0]), fov };
  }
  // The floor frames nothing: fit the subject, and the plane only when it is all there is.
  const subject = drawn.filter((object) => object.shape !== 'plane');
  const points = extremes(subject.length > 0 ? subject : drawn);
  const aimed = Array.isArray(given.target);
  const target: Vec3 = aimed
    ? vec(given.target, [0, 0, 0])
    : points.length === 0
      ? [0, 0, 0]
      : ([0, 1, 2].map((axis) => {
          const values = points.map((point) => point[axis] as number);
          return round((Math.min(...values) + Math.max(...values)) / 2);
        }) as Vec3);
  const pickable = drawn.filter((object) => object.shape !== 'plane');
  let best: { camera: SceneCamera; score: number } | undefined;
  for (let k = 0; k < 8; k += 1) {
    const azimuth = (35 + k * 45) * DEG;
    const direction: Vec3 = [
      Math.cos(ELEVATION) * Math.sin(azimuth),
      Math.sin(ELEVATION),
      Math.cos(ELEVATION) * Math.cos(azimuth),
    ];
    const at = (distance: number, aim: Vec3): SceneCamera => ({
      position: [
        aim[0] + direction[0] * distance,
        aim[1] + direction[1] * distance,
        aim[2] + direction[2] * distance,
      ],
      target: aim,
      fov,
    });
    // The closest distance that still fits: fit is monotonic in distance.
    const closest = (aim: Vec3): SceneCamera => {
      let near = 0.5;
      let far = 4000;
      for (let step = 0; step < 40; step += 1) {
        const mid = (near + far) / 2;
        if (fits(points, at(mid, aim))) far = mid;
        else near = mid;
      }
      return at(far, aim);
    };
    let camera = closest(target);
    // Perspective pushes the subject off centre; slide the aim so the margins
    // match, then fit again. Two passes settle within a pixel.
    if (!aimed) {
      for (let pass = 0; pass < 2; pass += 1) {
        const box = screenBounds(points, camera);
        if (box === null) break;
        const depth = Math.hypot(
          camera.position[0] - camera.target[0],
          camera.position[1] - camera.target[1],
          camera.position[2] - camera.target[2],
        );
        const f = H / 2 / Math.tan((fov * DEG) / 2);
        const shiftX = (((box.minX + box.maxX) / 2 - W / 2) * depth) / f;
        const shiftY = (-((box.minY + box.maxY) / 2 - H / 2) * depth) / f;
        const forward = normalize([-direction[0], -direction[1], -direction[2]]);
        const right = normalize(cross(forward, [0, 1, 0]));
        const up = cross(right, forward);
        const aim: Vec3 = [0, 1, 2].map(
          (axis) =>
            (camera.target[axis] as number) +
            (right[axis] as number) * shiftX +
            (up[axis] as number) * shiftY,
        ) as Vec3;
        camera = closest(aim);
      }
    }
    const score = Math.round(overlap(pickable, camera));
    if (best === undefined || score < best.score) best = { camera, score };
  }
  const chosen = (best as { camera: SceneCamera }).camera;
  return {
    position: chosen.position.map((n) => round(n)) as Vec3,
    target: chosen.target.map((n) => round(n)) as Vec3,
    fov,
  };
}
