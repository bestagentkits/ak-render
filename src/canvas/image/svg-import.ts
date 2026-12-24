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
import { flatten, mapSubpaths, pathBounds } from '../vector/path.js';
import { type ParsedPathData, parsePathData } from '../vector/path-data.js';
import { ellipseSubpath, rectangleSubpath } from '../vector/primitives.js';
import type { Point, Subpath } from '../vector/types.js';
import { type AssetShelf, makeRoom, shelfOf, shelve } from './edit.js';
import { IMAGE_LIMITS } from './probe.js';
import { declarations, MAX_STYLE_VALUE, Stylesheet, withoutComments } from './svg-css.js';
import { parseXml, type XmlElement, XmlRefusal } from './svg-tokenizer.js';
import {
  cleanName,
  cssColor,
  fraction,
  hexWithAlpha,
  length,
  numberList,
  parseTransform,
} from './svg-values.js';

export const SVG_LIMITS = {
  /** Points of all paths together, counted each time `<use>` draws them. */
  points: 50_000,
  /** Characters of elements and attributes, counted each time they are drawn. */
  characters: 32_000_000,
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

const reasonToDrop = (tag: string) => (Object.hasOwn(DROPPED, tag) ? DROPPED[tag] : undefined);

/** The longest alternative text a design holds. */
const ALT_LENGTH = 2000;
const round = (v: number) => tidy(v, 4);
const bound = (v: number) =>
  Math.min(DESIGN_LIMITS.coordinate, Math.max(-DESIGN_LIMITS.coordinate, v));
const finite = (values: readonly number[]) => values.every((v) => Number.isFinite(v));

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
  if (name === 'style') {
    const css = withoutComments(element.text);
    if (css.includes('@')) throw new XmlRefusal('SVG_UNSAFE', 'style at-rules are not accepted');
    scan(css);
  }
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
type Note = [what: string, reason: string];
interface Gradient {
  attributes: Map<string, string>;
  stops: XmlElement[];
}
type Spoken = { what: 'aria-label' | 'title' | 'desc'; text: string };
type Picture = { id: string; natural: { width: number; height: number } } | { refused: string };

/** What a gradient takes from itself or from what it refers to. */
const GRADIENT_ATTRIBUTES = [
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'fx',
  'fy',
  'fr',
] as const;

/** Evenly chosen items, the first and last among them. */
const sample = <T>(items: T[], count: number): T[] =>
  items.length <= count
    ? items
    : Array.from(
        { length: count },
        (_, i) => items[Math.round((i * (items.length - 1)) / (count - 1))] as T,
      );

const union = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
};

/** The group this app writes around a shadow with spread, and nothing else. */
function isDrawnShadow(element: XmlElement, tag: string): boolean {
  return (
    tag === 'g' &&
    element.attributes.size === 2 &&
    element.attributes.get('data-ak-cast') === 'shadow' &&
    /^url\(#[A-Za-z0-9_-]*-fx\d+\)$/.test(element.attributes.get('filter') ?? '')
  );
}

/** What percentages resolve against: the view box when there is one. */
function viewportOf(view: number[], size: { width: number; height: number }) {
  const [, , width = 0, height = 0] = view;
  return view.length === 4 && width > 0 && height > 0
    ? { width, height }
    : { width: size.width, height: size.height };
}

/** What a built layer paints: its turned box, grown by as far as its stroke reaches. */
const reached = (built: Built): Box => {
  if (built.children.length > 0) return union(built.children.map(reached));
  const node = built.node as { type: string; rotation?: number; strokes?: Stroke[] };
  const sharp = node.type === 'path' || node.type === 'polygon' || node.type === 'star';
  const by = Math.max(
    0,
    ...(node.strokes ?? []).map((s) => {
      // A mitred corner reaches up to twice the width, a square cap a little past half.
      const factor = !sharp ? 0.5 : !s.join || s.join === 'miter' ? 2 : Math.SQRT1_2;
      return Number(s.width) * factor;
    }),
  );
  const { x, y, width, height } = built.box;
  const turn = ((node.rotation ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
  const w = width * cos + height * sin + 2 * by;
  const h = width * sin + height * cos + 2 * by;
  return { x: x + (width - w) / 2, y: y + (height - h) / 2, width: w, height: h };
};

const exceeds = (content: Box, view: Box) =>
  content.x < view.x - 0.01 ||
  content.y < view.y - 0.01 ||
  content.x + content.width > view.x + view.width + 0.01 ||
  content.y + content.height > view.y + view.height + 0.01;

class Importer {
  readonly report: SvgReportEntry[] = [];
  unlisted = 0;
  readonly assets: Record<string, Asset> = {};
  private readonly ids = new Map<string, XmlElement>();
  private readonly used = new Set<string>();
  // Everything below is read once per element, however often `<use>` draws it.
  private readonly gradients = new Map<XmlElement, Gradient>();
  private readonly weights = new Map<XmlElement, number>();
  private readonly declared = new Map<XmlElement, Style>();
  private readonly unread = new Map<XmlElement, Note[]>();
  private readonly hidden = new Map<XmlElement, [XmlElement, string, string, string][]>();
  private readonly paths = new Map<XmlElement, ParsedPathData>();
  private readonly lists = new Map<XmlElement, Subpath[]>();
  private readonly names = new Map<XmlElement, string>();
  private readonly labels = new Map<XmlElement, Spoken[]>();
  private readonly parents = new Map<XmlElement, XmlElement>();
  private readonly contexts = new Map<XmlElement, Style>();
  private readonly stopLists = new Map<XmlElement[], { at: number; color: string }[]>();
  /** Whether what is being built is hidden from readers. */
  private muted = false;
  private readonly transforms = new Map<string, Matrix | null>();
  private readonly dashLists = new Map<string, { values: number[]; count: number } | null>();
  private readonly pictures = new Map<XmlElement, Picture>();
  private readonly sheet = new Stylesheet(STYLES);
  private shelf: AssetShelf | undefined;
  private characters = 0;
  private points = 0;
  private visits = 0;
  private counter = 0;
  private viewport = { width: 300, height: 150 };
  private rootViewport = this.viewport;
  private readonly viewports = new Map<XmlElement, { width: number; height: number }>();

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

  index(element: XmlElement, path = 'svg'): void {
    const id = element.attributes.get('id');
    if (id && !this.ids.has(id)) this.ids.set(id, element);
    const tag = element.name.replace(/^svg:/, '');
    if (tag === 'style') this.stylesheet(element, path);
    // What is inside embedded markup styles that markup, which is not kept.
    if (tag === 'foreignObject') return;
    element.children.forEach((child, i) => {
      this.parents.set(child, element);
      this.index(child, `${path}/${child.name.slice(0, 40)}[${i}]`);
    });
  }

  private stylesheet(element: XmlElement, path: string): void {
    const type = element.attributes.get('type')?.trim().toLowerCase();
    const media = element.attributes.get('media')?.trim().toLowerCase();
    if ((type && type !== 'text/css') || (media && media !== 'all' && media !== 'screen')) {
      this.note(element, path, 'style', 'only plain CSS for the screen is applied');
      return;
    }
    const seen = new Set<string>();
    this.sheet.add(element.text, (what, kind) => {
      const key = `${kind} ${what}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (kind === 'selector')
        this.note(element, path, what, 'only tag, class and id selectors are applied');
      else if (kind === 'value') this.note(element, path, what, 'the value is too long');
      else if (what !== 'enable-background' && !what.startsWith('-inkscape'))
        this.note(element, path, what, 'this style property is not applied');
    });
  }

  private charge(characters: number): void {
    this.characters += characters;
    if (this.characters > SVG_LIMITS.characters)
      throw new XmlRefusal('SVG_LIMIT', 'the drawing repeats too much of the file');
  }

  private count(points: number): void {
    this.points += points;
    if (this.points > SVG_LIMITS.points)
      throw new XmlRefusal('SVG_LIMIT', `more than ${SVG_LIMITS.points} path points`);
  }

  /** What drawing an element once costs. A picture's bytes are only read once. */
  private weight(element: XmlElement): number {
    let found = this.weights.get(element);
    if (found === undefined) {
      found = 16 + element.name.length + element.text.length;
      for (const [key, value] of element.attributes)
        found +=
          key.length +
          (/^(xlink:)?href$/.test(key) && value.startsWith('data:') ? 0 : value.length);
      this.weights.set(element, found);
    }
    return found;
  }

  private nextId(): string {
    // Room for the number within the length of an id.
    const stem = (this.options.idPrefix ?? 'svg').slice(0, 56);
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

  /** Presentation attributes, then style rules, then the `style` attribute. */
  private cascade(element: XmlElement): Style {
    const known = this.declared.get(element);
    if (known) return known;
    const own = new Map<string, { value: string; important: boolean }>();
    for (const key of STYLES) {
      const value = element.attributes.get(key)?.trim();
      if (value !== undefined) own.set(key, { value, important: false });
    }
    for (const [key, entry] of this.sheet.match(element)) own.set(key, entry);
    for (const entry of declarations(element.attributes.get('style') ?? ''))
      if (STYLES.has(entry.property) && (entry.important || !own.get(entry.property)?.important))
        own.set(entry.property, entry);
    const style: Style = {};
    for (const [key, { value }] of own)
      if (value.length <= MAX_STYLE_VALUE) style[key as keyof Style] = value;
    this.declared.set(element, style);
    return style;
  }

  private styleOf(element: XmlElement, inherited: Style): Style {
    const own = this.cascade(element);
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
    let notes = this.unread.get(element);
    if (!notes) {
      notes = [];
      const geometry = Object.hasOwn(GEOMETRY, tag) ? (GEOMETRY[tag] as string[]) : [];
      for (const [key, value] of element.attributes) {
        if (key === 'style') {
          for (const { property, value: set } of declarations(value)) {
            if (!STYLES.has(property) && !property.startsWith('-inkscape'))
              notes.push([property, 'this style property is not applied']);
            else if (set.length > MAX_STYLE_VALUE) notes.push([property, 'the value is too long']);
          }
        } else if (/^on/i.test(key)) notes.push([key, 'event handlers are never kept']);
        else if (STYLES.has(key)) {
          if (value.length > MAX_STYLE_VALUE) notes.push([key, 'the value is too long']);
        } else if (!geometry.includes(key) && !SILENT.test(key))
          notes.push([
            key,
            /^(mask|clip-path|filter|marker.*)$/.test(key)
              ? 'not supported, so the layer is drawn without it'
              : 'this attribute is not applied',
          ]);
      }
      this.unread.set(element, notes);
    }
    // Past the listing limit the rest are only counted.
    for (let i = 0; i < notes.length; i += 1) {
      if (this.report.length >= SVG_LIMITS.report) {
        this.unlisted += notes.length - i;
        return;
      }
      const [what, reason] = notes[i] as Note;
      this.note(element, path, what, reason, nodeId);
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
  private gradient(element: XmlElement): Gradient {
    const chain: XmlElement[] = [];
    const seen = new Set<XmlElement>();
    let at: XmlElement | undefined = element;
    while (at && !this.gradients.has(at) && !seen.has(at)) {
      seen.add(at);
      chain.push(at);
      const href: string | undefined = at.attributes.get('href') ?? at.attributes.get('xlink:href');
      at = href?.startsWith('#') ? this.ids.get(href.slice(1)) : undefined;
    }
    let found: Gradient = (at && this.gradients.get(at)) ?? { attributes: new Map(), stops: [] };
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const link = chain[i] as XmlElement;
      const attributes = new Map(found.attributes);
      for (const key of GRADIENT_ATTRIBUTES) {
        // Cut here, once, as every layer painted with it reads these again.
        const value = link.attributes.get(key)?.trim();
        if (value !== undefined)
          attributes.set(key, value.length > MAX_STYLE_VALUE ? 'too long' : value);
      }
      const own = link.children.filter((c) => c.name.endsWith('stop'));
      found = { attributes, stops: own.length ? own : found.stops };
      this.gradients.set(link, found);
    }
    return found;
  }

  /** An element's style as its own ancestors give it, however it is referred to. */
  private context(element: XmlElement): Style {
    let found = this.contexts.get(element);
    if (!found) {
      const parent = this.parents.get(element);
      found = this.styleOf(element, parent ? this.context(parent) : {});
      this.contexts.set(element, found);
    }
    return found;
  }

  /** Computed once for each list of stops, however many gradients share it. */
  private stops(gradient: Gradient, path: string): { at: number; color: string }[] {
    let found = this.stopLists.get(gradient.stops);
    if (!found) {
      let last = 0;
      const all = gradient.stops.map((stop) => {
        // Offsets never go back.
        last = Math.max(last, fraction(stop.attributes.get('offset'), 0));
        return { stop, at: last };
      });
      found = sample(all, DESIGN_LIMITS.gradientStops).map(({ stop, at }) => {
        this.charge(this.weight(stop));
        const own = this.context(stop);
        const color = this.color(own['stop-color'] ?? '#000000', own, stop, path) ?? {
          color: '#000000',
          alpha: 1,
        };
        const alpha = color.alpha * fraction(own['stop-opacity'], 1);
        return { at: round(at), color: hexWithAlpha(color, alpha) };
      });
      this.stopLists.set(gradient.stops, found);
    }
    return found;
  }

  private hides(element: XmlElement): boolean {
    return element.attributes.get('aria-hidden')?.trim() === 'true';
  }

  /** What an element says to readers, the most telling first. */
  private spoken(element: XmlElement): Spoken[] {
    let found = this.labels.get(element);
    if (!found) {
      const child = (tag: string) =>
        element.children.find((c) => c.name.replace(/^svg:/, '') === tag)?.text;
      found = (
        [
          ['aria-label', element.attributes.get('aria-label')],
          ['title', child('title')],
          ['desc', child('desc')],
        ] as const
      ).flatMap(([what, raw]) => {
        const text = cleanName(raw?.trim() ?? '', ALT_LENGTH);
        return text ? [{ what, text }] : [];
      });
      this.labels.set(element, found);
    }
    return found;
  }

  /** Only a picture has a place for an accessible name; the rest is said. */
  private unspoken(element: XmlElement, path: string, nodeId: string, said = this.spoken(element)) {
    if (this.muted) return;
    for (const { what } of said)
      this.note(
        element,
        path,
        what,
        what === 'title'
          ? 'layers have no accessible name; it is only kept as the layer name'
          : 'layers have no accessible name, so it is not kept',
        nodeId,
      );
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
    // Nothing follows the bracket, so a long value cannot make this backtrack.
    const reference = /^url\(\s*["']?#([^"')\s]+)["']?\s*\)/i.exec(text);
    if (!reference) {
      const color = this.color(text, style, element, path);
      if (!color) {
        say(text, 'this colour cannot be read, so it is not painted');
        return undefined;
      }
      return { kind: 'solid', color: hexWithAlpha(color, color.alpha) };
    }
    // One fallback: a chain of references is not followed.
    const rest = text.slice(reference[0].length).trim();
    const fallback = /^url\(/i.test(rest) ? '' : rest;
    const instead = (what: string, reason: string) => {
      say(what, `${reason}${fallback ? '; its fallback is used' : ''}`);
      return fallback ? this.paint(fallback, style, element, path, geometry, nodeId) : undefined;
    };
    const target = this.ids.get(reference[1] as string);
    const kind = target?.name.replace(/^svg:/, '');
    if (!target || (kind !== 'linearGradient' && kind !== 'radialGradient')) {
      return instead('url()', 'only gradients can be referred to');
    }
    const gradient = this.gradient(target);
    const { attributes } = gradient;
    const boxUnits = attributes.get('gradientUnits') !== 'userSpaceOnUse';
    const { local, toCanvas, box } = geometry;
    if (boxUnits && !(local.width > 0 && local.height > 0)) {
      return instead('gradient', 'a shape without width or height has no box for it');
    }
    const stops = this.stops(gradient, path);
    if (stops.length === 0) return undefined;
    if (stops.length === 1) return { kind: 'solid', color: (stops[0] as { color: string }).color };
    if (gradient.stops.length > DESIGN_LIMITS.gradientStops)
      say('gradient', `only ${DESIGN_LIMITS.gradientStops} of its stops are kept`);

    if ((attributes.get('spreadMethod') ?? 'pad') !== 'pad')
      say('spreadMethod', 'the gradient is padded instead');
    const transform = attributes.get('gradientTransform');
    const extra = transform ? this.matrixOf(transform) : IDENTITY;
    if (!extra) say('gradientTransform', 'it cannot be read and is left out');
    const units: Matrix = boxUnits ? [local.width, 0, 0, local.height, local.x, local.y] : IDENTITY;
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
    // As Chromium reads them: against the viewport the gradient is defined in.
    const { width, height } = this.viewportAt(target);
    const diagonal = Math.hypot(width, height) / Math.SQRT2;
    const last: Paint = { kind: 'solid', color: stops.at(-1)?.color ?? '#000000' };
    const unusable = () => {
      say('gradient', 'its numbers cannot be used, so the last colour fills the layer');
      return last;
    };
    const ends = (from: Point, to: Point) => {
      const values = [from.x, from.y, to.x, to.y];
      if (!finite(values)) return undefined;
      if (values.some((v) => Math.abs(v) > DESIGN_LIMITS.coordinate))
        say('gradient', 'it reaches past the coordinate limit and is shortened');
      return {
        from: { x: round(bound(from.x)), y: round(bound(from.y)) },
        to: { x: round(bound(to.x)), y: round(bound(to.y)) },
      };
    };
    const determinant = map[0] * map[3] - map[1] * map[2];
    if (!finite(map) || !Number.isFinite(determinant)) return unusable();
    if (Math.abs(determinant) < 1e-12) return last;

    if (kind === 'linearGradient') {
      const p1 = { x: read('x1', '0%', width), y: read('y1', '0%', height) };
      const p2 = { x: read('x2', '100%', width), y: read('y2', '0%', height) };
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const squared = dx * dx + dy * dy;
      if (squared < 1e-12) return last;
      // The colour changes across lines, which a skew or unequal scale tilts:
      // the gradient vector maps by the inverse transpose.
      const gx = (map[3] * dx - map[1] * dy) / determinant / squared;
      const gy = (-map[2] * dx + map[0] * dy) / determinant / squared;
      const from = apply(map, p1);
      const size = gx * gx + gy * gy;
      const line = ends(from, { x: from.x + gx / size, y: from.y + gy / size });
      return line ? { kind: 'linear', stops, ...line } : unusable();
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
    const circle = ends(from, {
      x: from.x + radius * Math.sqrt(Math.abs(determinant)),
      y: from.y,
    });
    return circle ? { kind: 'radial', stops, ...circle } : unusable();
  }

  /** Paint, opacity and visibility shared by every drawn layer. */
  private decorate(
    node: DesignNode,
    style: Style,
    element: XmlElement,
    path: string,
    geometry: { local: Box; toCanvas: Matrix; box: Box },
    area: boolean,
    /** What dash lengths are multiplied by for the element's `pathLength`. */
    along: number,
  ): void {
    const say = (what: string, reason: string) => this.note(element, path, what, reason, node.id);
    const opacity = (value: string | undefined) => fraction(value, 1);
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
    const width = length(style['stroke-width'] ?? '1', this.diagonal()) ?? 1;
    if (!paint || width <= 0) return;
    const [a, b, c, d] = geometry.toCanvas;
    const scale = Math.sqrt(Math.abs(a * d - b * c));
    const x = Math.hypot(a, b);
    const y = Math.hypot(c, d);
    if (Math.abs(x - y) > 1e-6 * Math.max(x, y) || Math.abs(a * c + b * d) > 1e-6 * x * y)
      say('stroke-width', 'the stroke is stretched unevenly in the file; one width is used');
    const fit = (v: number) => {
      if (v <= DESIGN_LIMITS.coordinate) return round(v);
      say('stroke-width', 'the stroke is larger than a design can hold and is cut down');
      return DESIGN_LIMITS.coordinate;
    };
    if (!Number.isFinite(width * scale)) {
      say('stroke', 'its width is not a finite number, so there is no stroke');
      return;
    }
    const stroke: Stroke = { paint, width: fit(width * scale) };
    const cap = style['stroke-linecap'];
    if (cap === 'round' || cap === 'square') stroke.cap = cap;
    const join = style['stroke-linejoin'];
    if (join === 'round' || join === 'bevel') stroke.join = join;
    else if (join && join !== 'miter') say('stroke-linejoin', 'a miter join is used');
    const dash = style['stroke-dasharray'];
    if (dash && dash !== 'none') {
      const list = this.dashList(dash);
      const values = list?.values.map((v) => v * along * scale);
      if (list && values?.every((v) => Number.isFinite(v))) {
        if (list.count > DESIGN_LIMITS.dashes)
          say('stroke-dasharray', `only its first ${DESIGN_LIMITS.dashes} lengths are kept`);
        stroke.dash = values.map(fit);
      } else say('stroke-dasharray', 'it cannot be used, so the line is solid');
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

  private diagonal(): number {
    return Math.hypot(this.viewport.width, this.viewport.height) / Math.SQRT2;
  }

  /** A transform list, or `undefined` when it cannot be read. */
  private matrixOf(value: string): Matrix | undefined {
    let found = this.transforms.get(value);
    if (found === undefined) {
      found = (value.length <= MAX_STYLE_VALUE && parseTransform(value)) || null;
      this.transforms.set(value, found);
    }
    return found ?? undefined;
  }

  /** The first dash lengths of a list and how many it has; `null` when unusable. */
  private dashList(value: string): { values: number[]; count: number } | null {
    const diagonal = this.diagonal();
    const key = `${diagonal} ${value}`;
    let found = this.dashLists.get(key);
    if (found === undefined) {
      const all = (value.length > MAX_STYLE_VALUE ? [] : value.split(/[\s,]+/))
        .filter(Boolean)
        .map((v) => length(v, diagonal) ?? Number.NaN);
      found =
        all.length > 0 && all.every((v) => v >= 0 && Number.isFinite(v))
          ? { values: all.slice(0, DESIGN_LIMITS.dashes), count: all.length }
          : null;
      this.dashLists.set(key, found);
    }
    return found;
  }

  private transformOf(element: XmlElement, style: Style, path: string): Matrix {
    if (!style.transform || style.transform === 'none') return IDENTITY;
    const found = this.matrixOf(style.transform);
    if (!found) this.note(element, path, 'transform', 'it cannot be read and is left out');
    return found ?? IDENTITY;
  }

  private name(element: XmlElement): { name?: string } {
    let name = this.names.get(element);
    if (name === undefined) {
      const title = element.children.find((c) => c.name === 'title')?.text.trim();
      name = cleanName(title || element.attributes.get('id') || '', DESIGN_LIMITS.nameLength);
      this.names.set(element, name);
    }
    return name ? { name } : {};
  }

  /** False, and said, when the transforms leave no usable numbers. */
  private usable(matrix: Matrix, element: XmlElement, path: string): boolean {
    if (finite(matrix)) return true;
    this.note(element, path, 'transform', 'it gives numbers that are not finite; it is left out');
    return false;
  }

  private bounded(box: Box): Box {
    const values = [box.x, box.y, box.width, box.height];
    if (!values.every((v) => Number.isFinite(v) && Math.abs(v) <= DESIGN_LIMITS.coordinate))
      throw new XmlRefusal('SVG_LIMIT', 'a shape lies past the coordinate limit');
    return { x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height) };
  }

  /** The viewport an element is written in: that of the nearest `svg` around it. */
  private viewportAt(element: XmlElement): { width: number; height: number } {
    const parent = this.parents.get(element);
    if (!parent) return this.rootViewport;
    const tag = parent.name.replace(/^svg:/, '');
    // Chromium reads past a `symbol`: its view box scales, but is no viewport here.
    if (tag !== 'svg' || !this.parents.has(parent)) return this.viewportAt(parent);
    let found = this.viewports.get(parent);
    if (!found) {
      const outer = this.viewportAt(parent);
      const side = (name: 'width' | 'height') =>
        length(parent.attributes.get(name), outer[name]) ?? outer[name];
      found = viewportOf(this.viewBoxOf(parent), {
        width: side('width'),
        height: side('height'),
      });
      this.viewports.set(parent, found);
    }
    return found;
  }

  private viewBoxOf(element: XmlElement): number[] {
    const value = element.attributes.get('viewBox') ?? '';
    return value.length > 200 ? [] : numberList(value);
  }

  /** The matrix that fits a `viewBox` into a `width` by `height` viewport. */
  private viewBox(element: XmlElement, width: number, height: number): Matrix {
    const box = this.viewBoxOf(element);
    if (box.length !== 4 || !box.every(Number.isFinite)) return IDENTITY;
    const [x, y, w, h] = box as [number, number, number, number];
    if (w <= 0 || h <= 0) return IDENTITY;
    const { none, slice, ax, ay } = aspectOf(element);
    let kx = width / w;
    let ky = height / h;
    if (!none) {
      kx = slice ? Math.max(kx, ky) : Math.min(kx, ky);
      ky = kx;
    }
    return [kx, 0, 0, ky, (width - w * kx) * ax - x * kx, (height - h * ky) * ay - y * ky];
  }

  root(element: XmlElement): { built: Built | undefined; width: number; height: number } {
    const style = this.styleOf(element, {});
    const view = this.viewBoxOf(element);
    const stated = (name: 'width' | 'height', index: number) => {
      const own = length(element.attributes.get(name), view[index]);
      return own !== undefined && own > 0 ? own : undefined;
    };
    let width = stated('width', 2);
    let height = stated('height', 3);
    const [, , w = 0, h = 0] = view;
    // A missing side follows from the other and the shape of the view.
    if (view.length === 4 && w > 0 && h > 0) {
      width ??= height === undefined ? w : (height * w) / h;
      height ??= (width * h) / w;
    }
    if (width === undefined || height === undefined)
      this.note(element, 'svg', 'size', 'the file gives no size, so 300 by 150 is assumed');
    const size = this.bounded({ x: 0, y: 0, width: width ?? 300, height: height ?? 150 });
    this.muted = this.hides(element);
    this.viewport = viewportOf(view, size);
    this.rootViewport = this.viewport;
    this.charge(this.weight(element));
    const matrix = this.viewBox(element, size.width, size.height);
    const id = this.nextId();
    const children = this.usable(matrix, element, 'svg')
      ? this.children(element, style, matrix, 'svg', new Set())
      : [];
    if (style.transform && style.transform !== 'none')
      this.note(element, 'svg', 'transform', 'a transform on the root is not applied', id);
    const clips = this.clips(element, children, size, true, 'svg', id);
    const node = this.container({ id, ...this.name(element) }, style, clips);
    this.unspoken(element, 'svg', id);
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
      const at = `${path}/${tag.slice(0, 40)}[${n}]`;
      const built = this.element(child, tag, style, matrix, at, uses);
      if (built) out.push(built);
    }
    return out;
  }

  private container(
    shared: { id: string; name?: string },
    style: Style,
    clips: boolean,
  ): DesignNode {
    const node = {
      ...shared,
      ...(clips ? { type: 'frame', clip: true } : { type: 'group' }),
      children: [],
    } as unknown as DesignNode;
    const opacity = fraction(style.opacity, 1);
    if (opacity < 1) node.opacity = opacity;
    if (style.display === 'none') node.hidden = true;
    return node;
  }

  /** Whether a viewport cuts off something that is drawn past it. */
  private clips(
    element: XmlElement,
    children: Built[],
    view: Box,
    upright: boolean,
    path: string,
    nodeId: string,
  ): boolean {
    const overflow =
      declarations(element.attributes.get('style') ?? '').find((d) => d.property === 'overflow')
        ?.value ?? element.attributes.get('overflow')?.trim();
    if (overflow === 'visible' || overflow === 'auto' || children.length === 0) return false;
    if (!exceeds(union(children.map(reached)), view)) return false;
    if (upright) return true;
    this.note(element, path, 'viewport', 'what overflows the turned view is not cut off', nodeId);
    return false;
  }

  /** A nested `<svg>`, or a `<symbol>` or `<svg>` drawn by `<use>`. */
  private nested(
    element: XmlElement,
    tag: string,
    style: Style,
    matrix: Matrix,
    size: { width: number; height: number },
    path: string,
    uses: ReadonlySet<XmlElement>,
    shared: { id: string; name?: string },
  ): Built | undefined {
    const inner = multiply(matrix, this.viewBox(element, size.width, size.height));
    if (!this.usable(inner, element, path)) return undefined;
    // Percentages and default sizes inside are those of this viewport.
    const outer = this.viewport;
    this.viewport = viewportOf(this.viewBoxOf(element), size);
    const children = this.children(element, style, inner, path, uses);
    this.viewport = outer;
    const corner = apply(matrix, { x: 0, y: 0 });
    const far = apply(matrix, { x: size.width, y: size.height });
    const view = {
      x: Math.min(corner.x, far.x),
      y: Math.min(corner.y, far.y),
      width: Math.abs(far.x - corner.x),
      height: Math.abs(far.y - corner.y),
    };
    const upright = matrix[1] === 0 && matrix[2] === 0;
    const clips = this.clips(element, children, view, upright, path, shared.id);
    this.leftovers(element, tag, path, children.length ? shared.id : undefined);
    if (children.length === 0) return undefined;
    const box = this.bounded(clips ? view : union(children.map((c) => c.box)));
    return { node: this.container(shared, style, clips), box, children };
  }

  /** What is inside `<defs>` draws nothing; unsupported definitions are still named. */
  private definitions(element: XmlElement, path: string): void {
    let found = this.hidden.get(element);
    if (!found) {
      const list: [XmlElement, string, string, string][] = [];
      const walk = (at: XmlElement, suffix: string) => {
        at.children.forEach((child, i) => {
          const tag = child.name.replace(/^svg:/, '');
          const here = `${suffix}/${tag.slice(0, 40)}[${i}]`;
          const reason = reasonToDrop(tag);
          if (reason) list.push([child, here, tag, reason]);
          else walk(child, here);
        });
      };
      walk(element, '');
      this.hidden.set(element, list);
      found = list;
    }
    for (let i = 0; i < found.length; i += 1) {
      if (this.report.length >= SVG_LIMITS.report) {
        this.unlisted += found.length - i;
        return;
      }
      const [child, suffix, tag, reason] = found[i] as [XmlElement, string, string, string];
      this.note(child, `${path}${suffix}`, tag, reason);
    }
  }

  private element(
    element: XmlElement,
    tag: string,
    inherited: Style,
    parent: Matrix,
    path: string,
    uses: ReadonlySet<XmlElement>,
  ): Built | undefined {
    const { muted } = this;
    this.muted ||= this.hides(element);
    const built = this.draw(element, tag, inherited, parent, path, uses);
    this.muted = muted;
    return built;
  }

  private draw(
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
    // Style sheets were read with the whole file.
    if (tag === 'title' || tag === 'desc' || tag === 'style') return undefined;
    this.charge(this.weight(element));
    const reason = reasonToDrop(tag);
    if (reason) {
      this.note(element, path, tag, reason);
      return undefined;
    }
    // The helpers of a shadow this app drew paint nothing without their filter.
    if (isDrawnShadow(element, tag)) {
      this.note(element, path, 'shadow', 'a drawn shadow cannot be read back and is lost');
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
    if (!this.usable(matrix, element, path)) return undefined;
    const id = this.nextId();
    const shared = { id, ...this.name(element) };
    const hidden = style.display === 'none';
    if (tag !== 'image') this.unspoken(element, path, id);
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
      const box = this.bounded(union(children.map((c) => c.box)));
      return { node: this.container(shared, style, false), box, children };
    };

    if (tag === 'g' || tag === 'a') {
      if (tag === 'a')
        this.note(element, path, 'a', 'the link is removed and its content kept', id);
      return group(this.children(element, style, matrix, path, uses));
    }
    if (tag === 'svg') {
      const size = { width: read('width', vw, vw), height: read('height', vh, vh) };
      matrix = multiply(matrix, [1, 0, 0, 1, read('x', vw), read('y', vh)]);
      return this.nested(element, tag, style, matrix, size, path, uses, shared);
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
      let children: Built[] = [];
      if (kind === 'symbol' || kind === 'svg') {
        this.charge(this.weight(target));
        this.muted ||= this.hides(target);
        this.unspoken(target, path, id);
        const size = {
          width: read('width', vw, length(target.attributes.get('width'), vw) ?? vw),
          height: read('height', vh, length(target.attributes.get('height'), vh) ?? vh),
        };
        // The target keeps its own opacity, visibility, transform and view.
        const own = this.styleOf(target, style);
        const moved = multiply(matrix, this.transformOf(target, own, path));
        const at = (key: string, whole: number) => length(target.attributes.get(key), whole) ?? 0;
        const view = this.nested(
          target,
          kind,
          own,
          multiply(moved, [1, 0, 0, 1, at('x', vw), at('y', vh)]),
          size,
          path,
          inner,
          { id: this.nextId(), ...this.name(target) },
        );
        if (view) {
          const plain =
            view.node.type === 'group' && view.node.opacity === undefined && !view.node.hidden;
          children = plain ? view.children : [view];
        }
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
    // Where a dash pattern starts matters only when there is one.
    const dashed =
      style.stroke !== undefined &&
      style.stroke !== 'none' &&
      (style['stroke-dasharray'] ?? 'none') !== 'none';
    const outline = (d: string) => parsePathData(d).subpaths;
    if (tag === 'path') {
      const parsed = this.pathData(element);
      if (parsed.error === 'too-many-points' || parsed.error === 'too-many-subpaths')
        throw this.tooLong();
      if (parsed.error)
        this.note(element, path, 'd', 'the path data is wrong partway; the rest is left out', id);
      // Points that draw nothing count too: they were read for this use.
      this.count(parsed.subpaths.reduce((n, sub) => n + sub.points.length, 0));
      subpaths = parsed.subpaths.filter((s) => s.points.length >= 2);
      if (subpaths.length > 0 && subpaths.length < parsed.subpaths.length)
        this.note(element, path, 'd', 'a part with nothing to draw is left out', id);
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
        if (dashed && rx > 0 && ry > 0) {
          const { width: w, height: h } = size;
          const arc = `A${rx} ${ry} 0 0 1 `;
          subpaths = outline(
            `M${x + rx} ${y}H${x + w - rx}${arc}${x + w} ${y + ry}V${y + h - ry}` +
              `${arc}${x + w - rx} ${y + h}H${x + rx}${arc}${x} ${y + h - ry}` +
              `V${y + ry}${arc}${x + rx} ${y}Z`,
          );
        } else if (rx === ry) {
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
        if (dashed) {
          // SVG starts at three o'clock and goes clockwise.
          const arc = `A${rx} ${ry} 0 0 1 `;
          subpaths = outline(
            `M${x + 2 * rx} ${y + ry}${arc}${x + rx} ${y + 2 * ry}${arc}${x} ${y + ry}` +
              `${arc}${x + rx} ${y}${arc}${x + 2 * rx} ${y + ry}Z`,
          );
        } else {
          subpaths = move([ellipseSubpath({ width: 2 * rx, height: 2 * ry })], x, y);
          if (upright) primitive = 'ellipse';
        }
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
      let listed = this.lists.get(element);
      if (!listed) {
        const numbers = numberList(element.attributes.get('points') ?? '');
        const points: Point[] = [];
        for (let i = 0; i + 1 < numbers.length; i += 2) {
          const p = { x: numbers[i] as number, y: numbers[i + 1] as number };
          if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) break;
          points.push(p);
        }
        listed = [{ closed: points.length * 2 === numbers.length, points }];
        this.lists.set(element, listed);
      }
      const { closed: whole, points } = listed[0] as Subpath;
      if (!whole)
        this.note(element, path, 'points', 'the list is wrong partway; the rest is left out', id);
      if (points.length > DESIGN_LIMITS.pathPoints) throw this.tooLong();
      this.count(points.length);
      if (points.length >= 2) subpaths = [{ closed: tag === 'polygon', points }];
    }

    local ??= pathBounds(subpaths);
    if (!local || subpaths.length === 0) {
      this.note(element, path, tag, 'it has nothing to draw');
      return undefined;
    }
    // Path and list points were counted as they were read.
    if (tag !== 'path' && tag !== 'polyline' && tag !== 'polygon')
      this.count(subpaths.reduce((n, sub) => n + sub.points.length, 0));
    if (subpaths.some((sub) => sub.points.length > DESIGN_LIMITS.pathPoints)) throw this.tooLong();
    const along = this.pathLength(element, dashed ? subpaths : [], path, id);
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
    const geometry = { local, toCanvas: matrix, box };
    this.decorate(node, style, element, path, geometry, tag !== 'line', along);
    if (hidden) node.hidden = true;
    this.leftovers(element, tag, path, id);
    // Animation and the like written inside a shape.
    this.definitions(element, path);
    return { node, box, children: [] };
  }

  private tooLong(): XmlRefusal {
    return new XmlRefusal(
      'SVG_LIMIT',
      `more than ${DESIGN_LIMITS.pathPoints} points in one part, or ${DESIGN_LIMITS.pathParts} parts in one path`,
    );
  }

  private pathData(element: XmlElement): ParsedPathData {
    let found = this.paths.get(element);
    if (!found) {
      found = parsePathData(element.attributes.get('d') ?? '', {
        points: SVG_LIMITS.points,
        subpaths: DESIGN_LIMITS.pathParts,
      });
      this.paths.set(element, found);
    }
    return found;
  }

  /** What dash lengths are multiplied by when the element states its own length. */
  private pathLength(element: XmlElement, dashed: Subpath[], path: string, id: string): number {
    const stated = element.attributes.get('pathLength');
    if (stated === undefined || dashed.length === 0) return 1;
    const wanted = length(stated);
    const size = pathBounds(dashed);
    const tolerance = Math.max(size ? Math.hypot(size.width, size.height) / 2_000 : 0, 1e-3);
    let total = 0;
    for (const sub of dashed) {
      const line = flatten(sub, tolerance);
      for (let i = 1; i < line.length; i += 1) {
        const [a, b] = [line[i - 1] as Point, line[i] as Point];
        total += Math.hypot(b.x - a.x, b.y - a.y);
      }
    }
    const factor = total / (wanted ?? 0);
    if (wanted !== undefined && wanted > 0 && Number.isFinite(factor) && factor > 0) return factor;
    this.note(element, path, 'pathLength', 'it cannot be used; dashes keep their lengths', id);
    return 1;
  }

  /** The asset of an embedded picture, decoded once per element. */
  private picture(element: XmlElement): Picture {
    let found = this.pictures.get(element);
    if (found) return found;
    const href = element.attributes.get('href') ?? element.attributes.get('xlink:href');
    found = this.decode(href ?? '');
    this.pictures.set(element, found);
    return found;
  }

  private decode(href: string): Picture {
    const data = /^data:image\/(?:png|jpe?g|webp);base64,/i.exec(href);
    if (!data) return { refused: 'only embedded PNG, JPEG and WebP pictures are imported' };
    const base64 = href.slice(data[0].length).replace(/\s+/g, '');
    if (base64Bytes(base64) > IMAGE_LIMITS.bytes)
      return { refused: 'the picture is larger than 16 MB' };
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(base64);
    } catch {
      return { refused: 'its data is not base64' };
    }
    this.shelf ??= shelfOf(this.options.into);
    const asset = shelve(this.shelf, bytes);
    if (!asset.ok) return { refused: asset.message };
    if (asset.command?.type === 'setAsset' && asset.command.asset)
      this.assets[asset.id] = asset.command.asset;
    return { id: asset.id, natural: asset.natural };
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
    const asset = this.picture(element);
    if ('refused' in asset) return say(asset.refused);
    const side = (key: 'width' | 'height', whole: number) => {
      if (element.attributes.get(key)?.trim() === 'auto') return undefined;
      const stated = read(key, whole, Number.NaN);
      return Number.isNaN(stated) ? undefined : stated;
    };
    // A missing side follows from the other and the shape of the picture.
    const ratio = asset.natural.width / asset.natural.height;
    const across = side('width', this.viewport.width);
    const down = side('height', this.viewport.height);
    const w = across ?? (down === undefined ? asset.natural.width : down * ratio);
    const h = down ?? w / ratio;
    if (!(w > 0 && h > 0)) return say('it has no size');
    let x = read('x', this.viewport.width);
    let y = read('y', this.viewport.height);
    const { none, slice, ax, ay } = aspectOf(element);
    let fit = none ? 'fill' : slice ? 'cover' : 'contain';
    let crop: { x: number; y: number; width: number; height: number } | undefined;
    let [width, height] = [w, h];
    // A layer centres its picture, so another alignment becomes a box or a crop.
    if (!none && (ax !== 0.5 || ay !== 0.5)) {
      const by = [w / asset.natural.width, h / asset.natural.height] as const;
      const scale = slice ? Math.max(...by) : Math.min(...by);
      const drawn = { width: asset.natural.width * scale, height: asset.natural.height * scale };
      fit = 'fill';
      if (slice)
        crop = {
          x: round((1 - w / drawn.width) * ax),
          y: round((1 - h / drawn.height) * ay),
          width: round(w / drawn.width),
          height: round(h / drawn.height),
        };
      else {
        x += (w - drawn.width) * ax;
        y += (h - drawn.height) * ay;
        [width, height] = [drawn.width, drawn.height];
      }
    }
    const [a, b, c, d] = matrix;
    const sx = Math.hypot(a, b);
    const sy = Math.hypot(c, d);
    if (Math.abs(a * c + b * d) > 1e-6 * sx * sy)
      this.note(element, path, 'transform', 'a slanted picture is drawn upright', shared.id);
    const mirrored = a * d - b * c < 0;
    const centre = apply(matrix, { x: x + width / 2, y: y + height / 2 });
    const box = this.bounded({
      x: centre.x - (width * sx) / 2,
      y: centre.y - (height * sy) / 2,
      width: width * sx,
      height: height * sy,
    });
    const rotation = round((Math.atan2(b, a) * 180) / Math.PI);
    const node = {
      ...shared,
      type: 'image',
      asset: asset.id,
      fit,
      ...(crop ? { crop } : {}),
      ...(rotation ? { rotation } : {}),
      ...(mirrored ? { flipY: true } : {}),
    } as DesignNode;
    const opacity = fraction(style.opacity, 1);
    if (opacity < 1) node.opacity = opacity;
    if (style.visibility === 'hidden') node.hidden = true;
    const [alt, ...rest] = this.spoken(element);
    if (alt && !this.muted) {
      (node as { alt?: string }).alt = alt.text;
      // A title is also the layer name; a description has no second place.
      const lost = rest.filter((s) => s.what === 'desc');
      this.unspoken(element, path, shared.id, lost);
    }
    return { node, box, children: [] };
  }
}

/** `preserveAspectRatio`: how a picture or a `viewBox` sits in its area. */
function aspectOf(element: XmlElement) {
  const written = element.attributes.get('preserveAspectRatio') ?? '';
  const ratio = written.length > 64 ? '' : written.trim();
  const found = /x(Min|Mid|Max)Y(Min|Mid|Max)/.exec(ratio);
  const align = (name = 'Mid') => (name === 'Min' ? 0 : name === 'Max' ? 1 : 0.5);
  return {
    none: ratio.startsWith('none'),
    slice: ratio.endsWith('slice'),
    ax: align(found?.[1]),
    ay: align(found?.[2]),
  };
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
  if (built.children.length > 0) node.children = built.children.map((c) => c.node.id);
  // A child is written relative to its parent, which has its own limit.
  if (Math.max(Math.abs(node.x), Math.abs(node.y)) > DESIGN_LIMITS.coordinate)
    throw new XmlRefusal('SVG_LIMIT', 'layers lie further apart than a design can hold');
  out.push(node);
  for (const child of built.children) assemble(child, built.box, out);
}

const levels = (built: Built): number =>
  1 + built.children.reduce((most, child) => Math.max(most, levels(child)), 0);

/** How deep a layer sits: 1 at the top level. */
function levelOf(doc: DesignDocument, id: string): number {
  const above = new Map<string, string>();
  for (const [parent, node] of Object.entries(doc.nodes))
    for (const child of (node as { children?: string[] }).children ?? []) above.set(child, parent);
  let level = 1;
  for (let at = above.get(id); at !== undefined && level <= DESIGN_LIMITS.treeDepth; level += 1)
    at = above.get(at);
  return level;
}

const tooDeep = () =>
  new XmlRefusal('SVG_LIMIT', `layers nest deeper than ${DESIGN_LIMITS.treeDepth} levels`);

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
    if (levels(built) > DESIGN_LIMITS.treeDepth) throw tooDeep();
    const nodes: DesignNode[] = [];
    assemble(built, { x: 0, y: 0 }, nodes);
    // Pictures of layers that were dropped after being read are not kept.
    const ids = new Set(nodes.map((n) => n.id));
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
      // What was noted about a layer that did not come to be names no layer.
      report: importer.report.map(({ nodeId, ...entry }) =>
        nodeId && ids.has(nodeId) ? { ...entry, nodeId } : entry,
      ),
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

/** Levels of a list of layers written parents first, the root first. */
function depthOf(nodes: DesignNode[]): number {
  const level = new Map<string, number>([[(nodes[0] as DesignNode).id, 1]]);
  let most = 1;
  for (const node of nodes)
    for (const child of (node as { children?: string[] }).children ?? []) {
      const next = (level.get(node.id) ?? 1) + 1;
      level.set(child, next);
      most = Math.max(most, next);
    }
  return most;
}

/** An import as one batch: the pictures, then the layers, at `x`, `y` in `parent`. */
export function importSvgCommands(
  doc: DesignDocument,
  source: string | Uint8Array,
  place: Placement & { x: number; y: number },
): SvgCommandsResult {
  const result = importSvg(source, { into: doc, ...(place.id ? { idPrefix: place.id } : {}) });
  if (!result.ok) return result;
  const { nodes, assets, ...rest } = result;
  const refuse = (message: string) => ({ ok: false, code: 'SVG_LIMIT', message }) as const;
  if (Object.keys(doc.nodes).length + nodes.length > DESIGN_LIMITS.nodes)
    return refuse(`a design holds at most ${DESIGN_LIMITS.nodes} layers`);
  const above = place.parent ? levelOf(doc, place.parent) : 0;
  if (above > 0 && above + depthOf(nodes) > DESIGN_LIMITS.treeDepth)
    return refuse(tooDeep().message);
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
  return { ...rest, report, commands: makeRoom(doc, commands), id };
}
