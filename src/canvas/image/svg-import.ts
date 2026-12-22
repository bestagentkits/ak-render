/**
 * SVG to typed layers. Nothing of the file is passed through: what is
 * understood becomes groups, paths, rectangles, ellipses and pictures, and
 * everything else is dropped or approximated and named in the report. A file
 * that reaches outside itself, declares a document type or passes a limit is
 * refused whole.
 */
import type { Command } from '../../design/commands/types.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import type {
  Asset,
  DesignDocument,
  DesignNode,
  Paint,
  PathNode,
  Stroke,
} from '../../design/types.js';
import { base64Bytes, decodeBase64 } from '../../spec/embedded-assets.js';
import { apply, IDENTITY, type Matrix, multiply, tidy } from '../geometry/index.js';
import { type Placement, unusedId } from '../vector/edit.js';
import type { Color } from '../vector/paint.js';
import { mapSubpaths, pathBounds, pointCount } from '../vector/path.js';
import { parsePathData } from '../vector/path-data.js';
import { ellipseSubpath, rectangleSubpath } from '../vector/primitives.js';
import type { Point, Subpath } from '../vector/types.js';
import { imageAsset } from './edit.js';
import { IMAGE_LIMITS } from './probe.js';
import { parseXml, type XmlElement, XmlRefusal } from './svg-tokenizer.js';
import { cssColor, hexWithAlpha, length, numberList, parseTransform } from './svg-values.js';

export const SVG_LIMITS = {
  /** Points of all paths together. */
  points: 50_000,
  /** Report entries listed; the rest are counted. */
  report: 500,
} as const;

export interface SvgReportEntry {
  /** The element's `id`, when it has one. */
  id?: string;
  /** Where it is, such as `svg/g[2]/path[1]`. */
  path: string;
  /** The layer it became, when there is one. */
  nodeId?: string;
  /** The element or attribute. */
  what: string;
  reason: string;
}

export interface SvgImport {
  ok: true;
  /** The root group first, then every other layer; the root sits at 0, 0. */
  nodes: DesignNode[];
  assets: Record<string, Asset>;
  width: number;
  height: number;
  report: SvgReportEntry[];
  /** Report entries past the listing limit. */
  unlisted: number;
}

export type SvgImportResult =
  | SvgImport
  | {
      ok: false;
      code: 'SVG_TOO_LARGE' | 'SVG_LIMIT' | 'SVG_UNSAFE' | 'SVG_INVALID';
      message: string;
    };

export interface SvgImportOptions {
  /** Layers are named `<prefix>-<n>`. */
  idPrefix?: string;
  /** The design they will go into: its ids are avoided and its pictures reused. */
  into?: DesignDocument;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** A layer with its box in the drawing's space, before boxes are made relative. */
interface Built {
  node: DesignNode;
  box: Box;
  children: Built[];
}

const INHERITED = [
  'color',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'visibility',
  'paint-order',
] as const;
const LOCAL = ['opacity', 'display', 'transform', 'stop-color', 'stop-opacity'] as const;
const STYLES = new Set<string>([...INHERITED, ...LOCAL]);

const GEOMETRY: Record<string, string[]> = {
  svg: ['x', 'y', 'width', 'height', 'viewBox', 'preserveAspectRatio'],
  symbol: ['x', 'y', 'width', 'height', 'viewBox', 'preserveAspectRatio'],
  g: [],
  a: ['href', 'xlink:href', 'target', 'rel'],
  path: ['d', 'pathLength'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
  image: ['x', 'y', 'width', 'height', 'href', 'xlink:href', 'preserveAspectRatio'],
  use: ['x', 'y', 'width', 'height', 'href', 'xlink:href'],
};
/** Attributes that change nothing that is drawn. */
const SILENT =
  /^(xmlns(:.*)?|xml:.*|id|class|version|baseProfile|role|focusable|tabindex|data-.*|aria-.*|inkscape:.*|sodipodi:.*|serif:.*|enable-background|overflow|xlink:title|t)$/;

const DROPPED: Record<string, string> = {
  script: 'scripts are never kept',
  foreignObject: 'embedded markup is never kept',
  style: 'style sheets are not applied',
  mask: 'masks are not supported',
  clipPath: 'clipping paths are not supported',
  filter: 'filters are not supported',
  pattern: 'patterns are not supported',
  marker: 'markers are not supported',
  text: 'text is not imported; convert it to outlines first',
  animate: 'animation is not kept',
  animateMotion: 'animation is not kept',
  animateTransform: 'animation is not kept',
  animateColor: 'animation is not kept',
  set: 'animation is not kept',
};

const round = (v: number) => tidy(v, 4);

/**
 * Refuses any reference that leaves the file, wherever it is written, before
 * anything is built. A link of an `<a>` loads nothing and is only dropped.
 */
function refuseExternal(element: XmlElement): void {
  const external = (what: string) => {
    throw new XmlRefusal('SVG_UNSAFE', `the file refers to something outside itself (${what})`);
  };
  const scan = (value: string) => {
    if (/@import/i.test(value)) external('@import');
    for (const found of value.matchAll(/url\(\s*(["']?)\s*([^)"']*)/gi))
      if (!(found[2] as string).startsWith('#')) external('url()');
  };
  const name = element.name.replace(/^svg:/, '');
  for (const [key, value] of element.attributes) {
    if (/^(xlink:)?(href|src)$/.test(key) && name !== 'a') {
      const target = value.trim();
      const embedded = name === 'image' && /^data:/i.test(target);
      if (target && !target.startsWith('#') && !embedded) external(`${name} ${key}`);
    } else if (!key.startsWith('xmlns')) scan(value);
  }
  if (name === 'style') scan(element.text);
  for (const child of element.children) refuseExternal(child);
}

type Style = Partial<Record<(typeof INHERITED)[number] | (typeof LOCAL)[number], string>>;

class Importer {
  readonly report: SvgReportEntry[] = [];
  unlisted = 0;
  readonly assets: Record<string, Asset> = {};
  private readonly ids = new Map<string, XmlElement>();
  private readonly used = new Set<string>();
  /** Looked up once, however many layers use the gradient. */
  private readonly gradients = new Map<XmlElement, ReturnType<Importer['gradient']>>();
  private points = 0;
  private visits = 0;
  private assetBytes = 0;
  private counter = 0;
  private viewport = { width: 300, height: 150 };

  constructor(private readonly options: SvgImportOptions) {}

  note(element: XmlElement, path: string, what: string, reason: string, nodeId?: string): void {
    if (this.report.length >= SVG_LIMITS.report) {
      this.unlisted += 1;
      return;
    }
    const id = element.attributes.get('id');
    this.report.push({
      ...(id ? { id: id.slice(0, 100) } : {}),
      path,
      ...(nodeId ? { nodeId } : {}),
      what: what.slice(0, 100),
      reason,
    });
  }

  index(element: XmlElement): void {
    const id = element.attributes.get('id');
    if (id && !this.ids.has(id)) this.ids.set(id, element);
    for (const child of element.children) this.index(child);
  }

  private nextId(): string {
    const stem = this.options.idPrefix ?? 'svg';
    const taken = (c: string) =>
      this.used.has(c) || Object.hasOwn(this.options.into?.nodes ?? {}, c);
    let id: string;
    do {
      this.counter += 1;
      id = `${stem}-${this.counter}`;
    } while (taken(id));
    this.used.add(id);
    return id;
  }

  private styleOf(element: XmlElement, inherited: Style): Style {
    const own: Style = {};
    for (const key of STYLES) {
      const value = element.attributes.get(key);
      if (value !== undefined) own[key as keyof Style] = value.trim();
    }
    // `style` wins over the presentation attribute of the same name.
    for (const declaration of (element.attributes.get('style') ?? '').split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      const key = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration
        .slice(colon + 1)
        .replace(/!\s*important/i, '')
        .trim();
      if (STYLES.has(key)) own[key as keyof Style] = value;
    }
    const style: Style = {};
    for (const key of INHERITED) if (inherited[key] !== undefined) style[key] = inherited[key];
    for (const [key, value] of Object.entries(own))
      if (value !== 'inherit') style[key as keyof Style] = value;
    for (const key of LOCAL)
      if (own[key] === 'inherit' && inherited[key] !== undefined) style[key] = inherited[key];
    return style;
  }

  /** Attributes that were not used, so that nothing is lost silently. */
  private leftovers(element: XmlElement, tag: string, path: string, nodeId?: string): void {
    const geometry = GEOMETRY[tag] ?? [];
    const say = (what: string, reason: string) => this.note(element, path, what, reason, nodeId);
    for (const [key, value] of element.attributes) {
      if (key === 'style') {
        for (const declaration of value.split(';')) {
          const property = declaration.split(':')[0]?.trim().toLowerCase();
          if (property && !STYLES.has(property) && !property.startsWith('-inkscape'))
            say(property, 'this style property is not applied');
        }
      } else if (/^on/i.test(key)) say(key, 'event handlers are never kept');
      else if (!STYLES.has(key) && !geometry.includes(key) && !SILENT.test(key))
        say(
          key,
          /^(mask|clip-path|filter|marker.*)$/.test(key)
            ? 'not supported, so the layer is drawn without it'
            : 'this attribute is not applied',
        );
    }
  }

  private color(value: string, style: Style, element: XmlElement, path: string): Color | undefined {
    if (value.toLowerCase() === 'currentcolor') {
      const current = style.color && cssColor(style.color);
      if (current) return current;
      this.note(element, path, 'currentColor', 'no colour is set, so it is drawn black');
      return { color: '#000000', alpha: 1 };
    }
    return cssColor(value);
  }

  /** The stops and attributes of a gradient, following `href` to what it inherits. */
  private gradient(element: XmlElement): {
    attributes: Map<string, string>;
    stops: XmlElement[];
  } {
    const known = this.gradients.get(element);
    if (known) return known;
    const attributes = new Map<string, string>();
    let stops: XmlElement[] = [];
    const seen = new Set<XmlElement>();
    for (let at: XmlElement | undefined = element; at && !seen.has(at); ) {
      seen.add(at);
      for (const [key, value] of at.attributes)
        if (!attributes.has(key)) attributes.set(key, value);
      if (stops.length === 0) stops = at.children.filter((c) => c.name.endsWith('stop'));
      const href: string | undefined = at.attributes.get('href') ?? at.attributes.get('xlink:href');
      at = href?.startsWith('#') ? this.ids.get(href.slice(1)) : undefined;
    }
    // One past what is kept, to know that some were left out.
    const found = { attributes, stops: stops.slice(0, 101) };
    this.gradients.set(element, found);
    return found;
  }

  private paint(
    value: string,
    style: Style,
    element: XmlElement,
    path: string,
    geometry: { local: Box; toCanvas: Matrix; box: Box },
    nodeId: string,
  ): Paint | undefined {
    const say = (what: string, reason: string) => this.note(element, path, what, reason, nodeId);
    const text = value.trim();
    if (text === 'none') return undefined;
    const reference = /^url\(\s*["']?#([^"')\s]+)["']?\s*\)\s*(.*)$/i.exec(text);
    if (!reference) {
      const color = this.color(text, style, element, path);
      if (!color) {
        say(text, 'this colour cannot be read, so it is not painted');
        return undefined;
      }
      return { kind: 'solid', color: hexWithAlpha(color, color.alpha) };
    }
    const target = this.ids.get(reference[1] as string);
    const kind = target?.name.replace(/^svg:/, '');
    if (!target || (kind !== 'linearGradient' && kind !== 'radialGradient')) {
      const fallback = (reference[2] as string).trim();
      say('url()', `only gradients can be referred to${fallback ? '; its fallback is used' : ''}`);
      return fallback ? this.paint(fallback, style, element, path, geometry, nodeId) : undefined;
    }
    const { attributes, stops: found } = this.gradient(target);
    let at = 0;
    const stops = found.map((stop) => {
      const own = this.styleOf(stop, style);
      const offset = stop.attributes.get('offset') ?? '0';
      const n = Number.parseFloat(offset) / (offset.trim().endsWith('%') ? 100 : 1);
      // Offsets never go back.
      at = Math.min(1, Math.max(at, Number.isFinite(n) ? n : 0));
      const color = this.color(own['stop-color'] ?? '#000000', own, stop, path) ?? {
        color: '#000000',
        alpha: 1,
      };
      const opacity = Number.parseFloat(own['stop-opacity'] ?? '1');
      const alpha =
        color.alpha * (Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 1);
      return { at: round(at), color: hexWithAlpha(color, alpha) };
    });
    if (stops.length === 0) return undefined;
    if (stops.length === 1) return { kind: 'solid', color: (stops[0] as { color: string }).color };
    if (stops.length > 100) {
      say('gradient', 'only the first 100 stops are kept');
      stops.length = 100;
    }

    const boxUnits = attributes.get('gradientUnits') !== 'userSpaceOnUse';
    const { local, toCanvas, box } = geometry;
    if ((attributes.get('spreadMethod') ?? 'pad') !== 'pad')
      say('spreadMethod', 'the gradient is padded instead');
    const transform = attributes.get('gradientTransform');
    const extra = transform ? parseTransform(transform) : IDENTITY;
    if (!extra) say('gradientTransform', 'it cannot be read and is left out');
    const units: Matrix = boxUnits
      ? [local.width || 1, 0, 0, local.height || 1, local.x, local.y]
      : IDENTITY;
    // Gradient space to fractions of the layer's box.
    const map = [units, extra ?? IDENTITY].reduce<Matrix>(
      (m, next) => multiply(m, next),
      multiply(
        [1 / (box.width || 1), 0, 0, 1 / (box.height || 1), 0, 0],
        multiply([1, 0, 0, 1, -box.x, -box.y], toCanvas),
      ),
    );
    const read = (name: string, fallback: string, whole: number) => {
      const raw = attributes.get(name) ?? fallback;
      // In box units a percentage and a fraction mean the same.
      const n = boxUnits ? length(raw, 1) : length(raw, whole);
      return n ?? 0;
    };
    const { width, height } = this.viewport;
    const diagonal = Math.hypot(width, height) / Math.SQRT2;
    const tidyPoint = (p: Point) => ({ x: round(p.x), y: round(p.y) });
    const determinant = map[0] * map[3] - map[1] * map[2];
    if (Math.abs(determinant) < 1e-12)
      return { kind: 'solid', color: stops.at(-1)?.color ?? '#000000' };

    if (kind === 'linearGradient') {
      const p1 = { x: read('x1', '0%', width), y: read('y1', '0%', height) };
      const p2 = { x: read('x2', '100%', width), y: read('y2', '0%', height) };
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const squared = dx * dx + dy * dy;
      if (squared < 1e-12) return { kind: 'solid', color: stops.at(-1)?.color ?? '#000000' };
      // The colour changes across lines, which a skew or unequal scale tilts:
      // the gradient vector maps by the inverse transpose.
      const gx = (map[3] * dx - map[1] * dy) / determinant / squared;
      const gy = (-map[2] * dx + map[0] * dy) / determinant / squared;
      const from = apply(map, p1);
      const size = gx * gx + gy * gy;
      return {
        kind: 'linear',
        stops,
        from: tidyPoint(from),
        to: tidyPoint({ x: from.x + gx / size, y: from.y + gy / size }),
      };
    }
    const centre = { x: read('cx', '50%', width), y: read('cy', '50%', height) };
    const radius = read('r', '50%', diagonal);
    const focus = {
      x: attributes.has('fx') ? read('fx', '50%', width) : centre.x,
      y: attributes.has('fy') ? read('fy', '50%', height) : centre.y,
    };
    if (focus.x !== centre.x || focus.y !== centre.y || attributes.has('fr'))
      say('radialGradient', 'the focal point is moved to the centre');
    const along = Math.hypot(map[0], map[1]);
    const across = Math.hypot(map[2], map[3]);
    if (
      Math.abs(along - across) > 1e-6 * Math.max(along, across) ||
      Math.abs(map[0] * map[2] + map[1] * map[3]) > 1e-6 * along * across
    )
      say('radialGradient', 'its stretched or slanted shape is approximated by the box ellipse');
    const from = apply(map, centre);
    return {
      kind: 'radial',
      stops,
      from: tidyPoint(from),
      to: tidyPoint({ x: from.x + radius * Math.sqrt(Math.abs(determinant)), y: from.y }),
    };
  }

  /** Paint, opacity and visibility shared by every drawn layer. */
  private decorate(
    node: DesignNode,
    style: Style,
    element: XmlElement,
    path: string,
    geometry: { local: Box; toCanvas: Matrix; box: Box },
    area: boolean,
  ): void {
    const say = (what: string, reason: string) => this.note(element, path, what, reason, node.id);
    const opacity = (value: string | undefined) => {
      const n = Number.parseFloat(value ?? '1') / (value?.endsWith('%') ? 100 : 1);
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
    };
    if (opacity(style.opacity) < 1) node.opacity = opacity(style.opacity);
    if (style.visibility === 'hidden' || style.visibility === 'collapse') node.hidden = true;
    const withOpacity = (paint: Paint | undefined, value: string | undefined) =>
      paint && opacity(value) < 1 ? { ...paint, opacity: opacity(value) } : paint;
    const fill =
      area &&
      withOpacity(
        this.paint(style.fill ?? '#000000', style, element, path, geometry, node.id),
        style['fill-opacity'],
      );
    if (fill) node.fills = [fill];
    const paint = withOpacity(
      this.paint(style.stroke ?? 'none', style, element, path, geometry, node.id),
      style['stroke-opacity'],
    );
    const width = length(style['stroke-width'] ?? '1', this.viewport.width) ?? 1;
    if (!paint || width <= 0) return;
    const [a, b, c, d] = geometry.toCanvas;
    const scale = Math.sqrt(Math.abs(a * d - b * c));
    const x = Math.hypot(a, b);
    const y = Math.hypot(c, d);
    if (Math.abs(x - y) > 1e-6 * Math.max(x, y) || Math.abs(a * c + b * d) > 1e-6 * x * y)
      say('stroke-width', 'the stroke is stretched unevenly in the file; one width is used');
    const stroke: Stroke = { paint, width: round(width * scale) };
    const cap = style['stroke-linecap'];
    if (cap === 'round' || cap === 'square') stroke.cap = cap;
    const join = style['stroke-linejoin'];
    if (join === 'round' || join === 'bevel') stroke.join = join;
    else if (join && join !== 'miter') say('stroke-linejoin', 'a miter join is used');
    const dash = style['stroke-dasharray'];
    if (dash && dash !== 'none') {
      const values = numberList(dash).map((v) => round(v * scale));
      if (values.length > 0 && values.length <= 32 && values.every((v) => v >= 0))
        stroke.dash = values;
      else say('stroke-dasharray', 'it cannot be used, so the line is solid');
    }
    if (Number.parseFloat(style['stroke-dashoffset'] ?? '0'))
      say('stroke-dashoffset', 'dashes start at the beginning of the line');
    if (join !== 'round' && join !== 'bevel' && style['stroke-miterlimit'])
      if (Number.parseFloat(style['stroke-miterlimit']) !== 4)
        say('stroke-miterlimit', 'a miter limit of 4 is used');
    if (style['paint-order'] && style['paint-order'] !== 'normal')
      say('paint-order', 'strokes are drawn over fills');
    node.strokes = [stroke];
  }

  private transformOf(element: XmlElement, style: Style, path: string): Matrix {
    if (!style.transform || style.transform === 'none') return IDENTITY;
    const found = parseTransform(style.transform);
    if (!found) this.note(element, path, 'transform', 'it cannot be read and is left out');
    return found ?? IDENTITY;
  }

  private name(element: XmlElement): { name?: string } {
    const title = element.children.find((c) => c.name === 'title')?.text.trim();
    const name = (title || element.attributes.get('id') || '').slice(0, 200);
    return name ? { name } : {};
  }

  private bounded(box: Box): Box {
    const values = [box.x, box.y, box.width, box.height];
    if (!values.every((v) => Number.isFinite(v) && Math.abs(v) <= DESIGN_LIMITS.coordinate))
      throw new XmlRefusal('SVG_LIMIT', 'a shape lies past the coordinate limit');
    return { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) };
  }

  /** The matrix that fits a `viewBox` into a `width` by `height` viewport. */
  private viewBox(element: XmlElement, width: number, height: number, path: string): Matrix {
    const box = numberList(element.attributes.get('viewBox') ?? '');
    if (box.length !== 4 || !box.every(Number.isFinite)) return IDENTITY;
    const [x, y, w, h] = box as [number, number, number, number];
    if (w <= 0 || h <= 0) return IDENTITY;
    const ratio = (element.attributes.get('preserveAspectRatio') ?? 'xMidYMid').trim();
    let kx = width / w;
    let ky = height / h;
    if (!ratio.startsWith('none')) {
      const slice = ratio.endsWith('slice');
      if (slice && kx !== ky)
        this.note(element, path, 'preserveAspectRatio', 'what overflows the view is not cut off');
      kx = slice ? Math.max(kx, ky) : Math.min(kx, ky);
      ky = kx;
    }
    const align = (name: string) => (name === 'Min' ? 0 : name === 'Max' ? 1 : 0.5);
    const found = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(ratio);
    const ax = align(found?.[1] ?? 'Mid');
    const ay = align(found?.[2] ?? 'Mid');
    return [kx, 0, 0, ky, (width - w * kx) * ax - x * kx, (height - h * ky) * ay - y * ky];
  }

  root(element: XmlElement): { built: Built | undefined; width: number; height: number } {
    const style = this.styleOf(element, {});
    const view = numberList(element.attributes.get('viewBox') ?? '');
    const sized = (name: 'width' | 'height', index: number) => {
      const own = length(element.attributes.get(name), view[index]);
      if (own !== undefined && own > 0) return own;
      return (view[index] ?? 0) > 0 ? (view[index] as number) : undefined;
    };
    const width = sized('width', 2);
    const height = sized('height', 3);
    if (width === undefined || height === undefined)
      this.note(element, 'svg', 'size', 'the file gives no size, so 300 by 150 is assumed');
    const size = this.bounded({ x: 0, y: 0, width: width ?? 300, height: height ?? 150 });
    this.viewport =
      view.length === 4 && (view[2] as number) > 0 && (view[3] as number) > 0
        ? { width: view[2] as number, height: view[3] as number }
        : { width: size.width, height: size.height };
    const matrix = this.viewBox(element, size.width, size.height, 'svg');
    const id = this.nextId();
    const children = this.children(element, style, matrix, 'svg', new Set());
    const node = {
      id,
      type: 'group',
      ...this.name(element),
      children: [],
    } as unknown as DesignNode;
    const opacity = Number.parseFloat(style.opacity ?? '1');
    if (opacity >= 0 && opacity < 1) node.opacity = opacity;
    if (style.display === 'none') node.hidden = true;
    this.leftovers(element, 'svg', 'svg', id);
    // The root keeps the size of the drawing, whatever its shapes cover.
    return {
      built: children.length ? { node, box: size, children } : undefined,
      width: size.width,
      height: size.height,
    };
  }

  private children(
    element: XmlElement,
    style: Style,
    matrix: Matrix,
    path: string,
    uses: ReadonlySet<XmlElement>,
  ): Built[] {
    const seen = new Map<string, number>();
    const out: Built[] = [];
    for (const child of element.children) {
      const tag = child.name.replace(/^svg:/, '');
      const n = seen.get(tag) ?? 0;
      seen.set(tag, n + 1);
      const built = this.element(child, tag, style, matrix, `${path}/${tag}[${n}]`, uses);
      if (built) out.push(built);
    }
    return out;
  }

  /** What is inside `<defs>` draws nothing; unsupported definitions are still named. */
  private definitions(element: XmlElement, path: string): void {
    element.children.forEach((child, i) => {
      const tag = child.name.replace(/^svg:/, '');
      const reason = DROPPED[tag];
      if (reason) this.note(child, `${path}/${tag}[${i}]`, tag, reason);
      else this.definitions(child, `${path}/${tag}[${i}]`);
    });
  }

  private element(
    element: XmlElement,
    tag: string,
    inherited: Style,
    parent: Matrix,
    path: string,
    uses: ReadonlySet<XmlElement>,
  ): Built | undefined {
    this.visits += 1;
    // `<use>` can multiply a small file without end.
    if (this.visits > 10_000) throw new XmlRefusal('SVG_LIMIT', 'the drawing expands too far');
    if (tag === 'title' || tag === 'desc') return undefined;
    const reason = DROPPED[tag];
    if (reason) {
      this.note(element, path, tag, reason);
      return undefined;
    }
    if (tag === 'defs' || tag === 'symbol') {
      this.definitions(element, path);
      return undefined;
    }
    if (tag === 'linearGradient' || tag === 'radialGradient') return undefined;
    if (!Object.hasOwn(GEOMETRY, tag)) {
      this.note(element, path, tag, 'this element is not supported');
      return undefined;
    }
    const style = this.styleOf(element, inherited);
    let matrix = multiply(parent, this.transformOf(element, style, path));
    const id = this.nextId();
    const shared = { id, ...this.name(element) };
    const hidden = style.display === 'none';
    const { width: vw, height: vh } = this.viewport;
    const read = (key: string, whole: number, fallback = 0) => {
      const raw = element.attributes.get(key);
      if (raw === undefined) return fallback;
      const found = length(raw, whole);
      if (found === undefined) this.note(element, path, key, 'it cannot be read', id);
      return found ?? fallback;
    };
    const group = (children: Built[]): Built | undefined => {
      this.leftovers(element, tag, path, children.length ? id : undefined);
      if (children.length === 0) return undefined;
      const boxes = children.map((c) => c.box);
      const x = Math.min(...boxes.map((b) => b.x));
      const y = Math.min(...boxes.map((b) => b.y));
      const box = this.bounded({
        x,
        y,
        width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
        height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
      });
      const node = { ...shared, type: 'group', children: [] } as unknown as DesignNode;
      const opacity = Number.parseFloat(style.opacity ?? '1');
      if (opacity >= 0 && opacity < 1) node.opacity = opacity;
      if (hidden) node.hidden = true;
      return { node, box, children };
    };

    if (tag === 'g' || tag === 'a') {
      if (tag === 'a')
        this.note(element, path, 'a', 'the link is removed and its content kept', id);
      return group(this.children(element, style, matrix, path, uses));
    }
    if (tag === 'svg') {
      const w = read('width', vw, vw);
      const h = read('height', vh, vh);
      matrix = multiply(
        multiply(matrix, [1, 0, 0, 1, read('x', vw), read('y', vh)]),
        this.viewBox(element, w, h, path),
      );
      return group(this.children(element, style, matrix, path, uses));
    }
    if (tag === 'use') {
      const href = element.attributes.get('href') ?? element.attributes.get('xlink:href') ?? '';
      const target = this.ids.get(href.slice(1));
      if (!target || uses.has(target) || uses.size >= 8) {
        this.note(element, path, 'use', target ? 'it refers to itself' : 'its target is missing');
        return undefined;
      }
      matrix = multiply(matrix, [1, 0, 0, 1, read('x', vw), read('y', vh)]);
      const inner = new Set([...uses, target]);
      const kind = target.name.replace(/^svg:/, '');
      let children: Built[];
      if (kind === 'symbol' || kind === 'svg') {
        const w = read('width', vw, length(target.attributes.get('width'), vw) ?? vw);
        const h = read('height', vh, length(target.attributes.get('height'), vh) ?? vh);
        children = this.children(
          target,
          this.styleOf(target, style),
          multiply(matrix, this.viewBox(target, w, h, path)),
          path,
          inner,
        );
      } else {
        const built = this.element(target, kind, style, matrix, path, inner);
        children = built ? [built] : [];
      }
      return group(children);
    }
    if (tag === 'image') {
      const built = this.image(element, style, matrix, path, shared, read);
      this.leftovers(element, tag, path, built && id);
      this.definitions(element, path);
      if (built && hidden) built.node.hidden = true;
      return built;
    }

    let subpaths: Subpath[] = [];
    let primitive: 'rectangle' | 'ellipse' | undefined;
    let radius = 0;
    let local: Box | undefined;
    const [a, b, c, d] = matrix;
    const upright = b === 0 && c === 0 && a > 0 && d > 0;
    const move = (subs: Subpath[], dx: number, dy: number) =>
      mapSubpaths(subs, (p) => ({ x: p.x + dx, y: p.y + dy }));
    if (tag === 'path') {
      const parsed = parsePathData(element.attributes.get('d') ?? '', {
        points: SVG_LIMITS.points - this.points,
        subpaths: 1_000,
      });
      if (parsed.error === 'too-many-points' || parsed.error === 'too-many-subpaths')
        throw new XmlRefusal(
          'SVG_LIMIT',
          `more than ${SVG_LIMITS.points} points, or 1000 parts in one path`,
        );
      if (parsed.error)
        this.note(element, path, 'd', 'the path data is wrong partway; the rest is left out', id);
      subpaths = parsed.subpaths.filter((s) => s.points.length >= 2);
    } else if (tag === 'rect') {
      const size = { width: read('width', vw), height: read('height', vh) };
      if (size.width > 0 && size.height > 0) {
        const x = read('x', vw);
        const y = read('y', vh);
        let rx = read('rx', vw, -1);
        let ry = read('ry', vh, -1);
        if (rx < 0) rx = ry;
        if (ry < 0) ry = rx;
        rx = Math.min(Math.max(0, rx), size.width / 2);
        ry = Math.min(Math.max(0, ry), size.height / 2);
        local = { x, y, ...size };
        if (rx === ry) {
          const r = rx;
          subpaths = move([rectangleSubpath(size, [r, r, r, r])], x, y);
          // A parametric rectangle keeps its corners only under an equal scale.
          if (upright && (r === 0 || a === d)) {
            primitive = 'rectangle';
            radius = r * a;
          }
        } else {
          const kx = rx / Math.max(rx, ry, 1e-9);
          const ky = ry / Math.max(rx, ry, 1e-9);
          const r = Math.max(rx, ry);
          const unit = rectangleSubpath(
            { width: size.width / (kx || 1), height: size.height / (ky || 1) },
            [r, r, r, r],
          );
          subpaths = move(
            mapSubpaths([unit], (p) => ({ x: p.x * (kx || 1), y: p.y * (ky || 1) })),
            x,
            y,
          );
        }
      }
    } else if (tag === 'circle' || tag === 'ellipse') {
      const rx = tag === 'circle' ? read('r', Math.hypot(vw, vh) / Math.SQRT2) : read('rx', vw);
      const ry = tag === 'circle' ? rx : read('ry', vh);
      if (rx > 0 && ry > 0) {
        const x = read('cx', vw) - rx;
        const y = read('cy', vh) - ry;
        local = { x, y, width: 2 * rx, height: 2 * ry };
        subpaths = move([ellipseSubpath({ width: 2 * rx, height: 2 * ry })], x, y);
        if (upright) primitive = 'ellipse';
      }
    } else if (tag === 'line') {
      subpaths = [
        {
          closed: false,
          points: [
            { x: read('x1', vw), y: read('y1', vh) },
            { x: read('x2', vw), y: read('y2', vh) },
          ],
        },
      ];
    } else {
      const numbers = numberList(element.attributes.get('points') ?? '');
      const points: Point[] = [];
      for (let i = 0; i + 1 < numbers.length; i += 2) {
        const p = { x: numbers[i] as number, y: numbers[i + 1] as number };
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) break;
        points.push(p);
      }
      if (points.length * 2 !== numbers.length)
        this.note(element, path, 'points', 'the list is wrong partway; the rest is left out', id);
      if (points.length >= 2) subpaths = [{ closed: tag === 'polygon', points }];
    }

    local ??= pathBounds(subpaths);
    if (!local || subpaths.length === 0) {
      this.note(element, path, tag, 'it has nothing to draw');
      return undefined;
    }
    this.points += pointCount(subpaths);
    if (this.points > SVG_LIMITS.points)
      throw new XmlRefusal('SVG_LIMIT', `more than ${SVG_LIMITS.points} path points`);
    // Transforms are written into the points, so layers carry none.
    const placed = mapSubpaths(subpaths, (p) => apply(matrix, p));
    const box = this.bounded(pathBounds(placed) as Box);
    const relative = mapSubpaths(placed, (p) => ({
      x: round(p.x - box.x),
      y: round(p.y - box.y),
    }));
    for (const sub of relative)
      for (const p of sub.points) {
        const values = [p.x, p.y, p.in?.x, p.in?.y, p.out?.x, p.out?.y];
        if (values.some((v) => v !== undefined && !(Math.abs(v) <= DESIGN_LIMITS.coordinate)))
          throw new XmlRefusal('SVG_LIMIT', 'a point lies past the coordinate limit');
      }
    const node = (
      primitive
        ? {
            ...shared,
            type: 'shape',
            shape: primitive,
            ...(radius > 0 ? { radius: round(radius) } : {}),
          }
        : {
            ...shared,
            type: 'path',
            subpaths: relative,
            ...(style['fill-rule'] === 'evenodd' ? { fillRule: 'evenodd' } : {}),
          }
    ) as PathNode;
    this.decorate(node, style, element, path, { local, toCanvas: matrix, box }, tag !== 'line');
    if (hidden) node.hidden = true;
    this.leftovers(element, tag, path, id);
    // Animation and the like written inside a shape.
    this.definitions(element, path);
    return { node, box, children: [] };
  }

  private image(
    element: XmlElement,
    style: Style,
    matrix: Matrix,
    path: string,
    shared: { id: string; name?: string },
    read: (key: string, whole: number, fallback?: number) => number,
  ): Built | undefined {
    const say = (reason: string) => {
      this.note(element, path, 'image', reason);
      return undefined;
    };
    const href = element.attributes.get('href') ?? element.attributes.get('xlink:href') ?? '';
    const data = /^data:image\/(?:png|jpe?g|webp);base64,/i.exec(href);
    if (!data) return say('only embedded PNG, JPEG and WebP pictures are imported');
    const base64 = href.slice(data[0].length).replace(/\s+/g, '');
    if (base64Bytes(base64) > IMAGE_LIMITS.bytes) return say('the picture is larger than 16 MB');
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(base64);
    } catch {
      return say('its data is not base64');
    }
    const into = this.options.into;
    const held = { ...into, assets: { ...into?.assets, ...this.assets } } as DesignDocument;
    const asset = imageAsset(held, bytes);
    if (!asset.ok) return say(asset.message);
    if (asset.command?.type === 'setAsset' && asset.command.asset) {
      this.assets[asset.id] = asset.command.asset;
      this.assetBytes += bytes.length;
    }
    const w = read('width', this.viewport.width, asset.natural.width);
    const h = read('height', this.viewport.height, asset.natural.height);
    if (!(w > 0 && h > 0)) return say('it has no size');
    const x = read('x', this.viewport.width);
    const y = read('y', this.viewport.height);
    const [a, b, c, d] = matrix;
    const sx = Math.hypot(a, b);
    const sy = Math.hypot(c, d);
    if (Math.abs(a * c + b * d) > 1e-6 * sx * sy)
      this.note(element, path, 'transform', 'a slanted picture is drawn upright', shared.id);
    const mirrored = a * d - b * c < 0;
    const centre = apply(matrix, { x: x + w / 2, y: y + h / 2 });
    const box = this.bounded({
      x: centre.x - (w * sx) / 2,
      y: centre.y - (h * sy) / 2,
      width: w * sx,
      height: h * sy,
    });
    const rotation = round((Math.atan2(b, a) * 180) / Math.PI);
    const ratio = element.attributes.get('preserveAspectRatio') ?? 'xMidYMid';
    const node = {
      ...shared,
      type: 'image',
      asset: asset.id,
      fit: ratio.startsWith('none') ? 'fill' : ratio.endsWith('slice') ? 'cover' : 'contain',
      ...(rotation ? { rotation } : {}),
      ...(mirrored ? { flipY: true } : {}),
    } as DesignNode;
    const opacity = Number.parseFloat(style.opacity ?? '1');
    if (opacity >= 0 && opacity < 1) node.opacity = opacity;
    if (style.visibility === 'hidden') node.hidden = true;
    return { node, box, children: [] };
  }
}

/** Boxes become relative to the parent, and the layers are listed parents first. */
function assemble(built: Built, origin: Point, out: DesignNode[]): void {
  const node = {
    ...built.node,
    x: round(built.box.x - origin.x),
    y: round(built.box.y - origin.y),
    width: built.box.width,
    height: built.box.height,
  } as DesignNode & { children?: string[] };
  if (built.node.type === 'group') node.children = built.children.map((c) => c.node.id);
  out.push(node);
  for (const child of built.children) assemble(child, built.box, out);
}

export function importSvg(
  source: string | Uint8Array,
  options: SvgImportOptions = {},
): SvgImportResult {
  try {
    const root = parseXml(source);
    if (root.name.replace(/^svg:/, '') !== 'svg')
      return { ok: false, code: 'SVG_INVALID', message: 'the file is not an SVG' };
    refuseExternal(root);
    const importer = new Importer(options);
    importer.index(root);
    const { built, width, height } = importer.root(root);
    if (!built)
      return { ok: false, code: 'SVG_INVALID', message: 'nothing in the file can be drawn' };
    const nodes: DesignNode[] = [];
    assemble(built, { x: 0, y: 0 }, nodes);
    // Pictures of layers that were dropped after being read are not kept.
    const used = new Set(nodes.map((n) => (n as { asset?: string }).asset));
    const assets = Object.fromEntries(
      Object.entries(importer.assets).filter(([id]) => used.has(id)),
    );
    return {
      ok: true,
      nodes,
      assets,
      width,
      height,
      report: importer.report,
      unlisted: importer.unlisted,
    };
  } catch (error) {
    if (!(error instanceof XmlRefusal)) throw error;
    return { ok: false, code: error.code, message: error.message };
  }
}

export type SvgCommandsResult =
  | (Omit<SvgImport, 'nodes' | 'assets'> & { commands: Command[]; id: string })
  | Exclude<SvgImportResult, SvgImport>;

/** An import as one batch: the pictures, then the layers, at `x`, `y` in `parent`. */
export function importSvgCommands(
  doc: DesignDocument,
  source: string | Uint8Array,
  place: Placement & { x: number; y: number },
): SvgCommandsResult {
  const result = importSvg(source, { into: doc, ...(place.id ? { idPrefix: place.id } : {}) });
  if (!result.ok) return result;
  const { nodes, assets, ...rest } = result;
  const root = nodes[0] as DesignNode;
  // A wanted id names the root layer; the others are numbered after it.
  const id = place.id ? unusedId(doc.nodes, place.id) : root.id;
  const placed = {
    ...root,
    id,
    x: place.x,
    y: place.y,
    ...(place.name ? { name: place.name } : {}),
  } as DesignNode;
  const commands: Command[] = Object.entries(assets).map(([asset, value]) => ({
    type: 'setAsset',
    id: asset,
    asset: value,
  }));
  commands.push({
    type: 'insert',
    parent: place.parent ?? null,
    ...(place.index === undefined ? {} : { index: place.index }),
    nodes: [placed, ...nodes.slice(1)],
  });
  const report = rest.report.map((r) => (r.nodeId === root.id ? { ...r, nodeId: id } : r));
  return { ...rest, report, commands, id };
}
