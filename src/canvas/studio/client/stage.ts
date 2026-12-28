/**
 * The canvas: the design drawn once in world coordinates, moved as a whole by
 * the view, and everything about editing drawn over it in screen coordinates.
 */
import { apply, type Bounds } from '../../../design/geometry.js';
import { union } from '../../geometry/bounds.js';
import type { ResolvedScene } from '../../render/resolved.js';
import { itemSvg } from '../../render/scene-svg.js';
import { sameTree } from '../model/redraw.js';
import { HANDLES } from '../model/transform.js';
import { fit as fitView, type Point, rulerStep, toScreen, toWorld, zoomAt } from '../model/view.js';
import type { App } from './app.js';
import { s } from './dom.js';
import { t } from './i18n.js';
import { featureRenderers, features } from './registry.js';

export const RULER = 20;

/** The least height worth fitting into beside what stands at the foot. */
const LEAST = 120;

/**
 * The room left around fitted content: less on a short canvas, where a wide
 * margin would leave a speck, and never less than clears the rulers.
 */
const margin = (height: number): number => Math.min(48, Math.max(RULER + 4, height / 10));

/**
 * Turn a drawn element into `next`, touching only what differs, so that the
 * browser lays out again only the layers a commit changed.
 */
function patch(old: Element, next: Element): Element {
  if (
    old.tagName !== next.tagName ||
    old.getAttribute('data-key') !== next.getAttribute('data-key') ||
    old.childNodes.length !== next.childNodes.length
  ) {
    old.replaceWith(next);
    return next;
  }
  for (const attribute of [...old.attributes])
    if (!next.hasAttributeNS(attribute.namespaceURI, attribute.localName))
      old.removeAttributeNS(attribute.namespaceURI, attribute.localName);
  for (const { namespaceURI, name, localName, value } of next.attributes)
    if (old.getAttributeNS(namespaceURI, localName) !== value)
      old.setAttributeNS(namespaceURI, name, value);
  // Read both lists first: a replaced child moves out of `next`.
  const wanted = [...next.childNodes];
  [...old.childNodes].forEach((child, i) => {
    const want = wanted[i] as ChildNode;
    if (child instanceof Element && want instanceof Element) patch(child, want);
    else if (child.nodeType !== want.nodeType) child.replaceWith(want);
    else if (child.nodeValue !== want.nodeValue) child.nodeValue = want.nodeValue;
  });
  return old;
}

export class Stage {
  readonly element: SVGSVGElement;
  private readonly world = s('g', { class: 'world' });
  readonly overlay = s('g', { class: 'overlay' });
  /** Lines and boxes of a gesture in progress. */
  readonly transient = s('g', { class: 'transient' });
  private readonly rulers = s('g', { class: 'rulers' });
  private drawn = new Map<string, { markup: string; element: Element }>();
  private rendered?: ResolvedScene['document'];
  private clipped = new Map<string, Bounds>();
  /** How much of the foot of the canvas is taken up; the shell knows. */
  covered: () => number = () => 0;

  constructor(private readonly app: App) {
    this.element = s('svg', {
      class: 'stage',
      tabindex: '0',
      role: 'application',
      'aria-label': t('canvas'),
    });
    this.element.append(this.world, this.overlay, this.transient, this.rulers);
    new ResizeObserver(() => this.paint()).observe(this.element);
    app.on((change) => {
      if (change === 'document') this.draw(app.scene);
      else this.paint();
    });
  }

  get size(): { width: number; height: number } {
    return { width: this.element.clientWidth, height: this.element.clientHeight };
  }

  /** Stage pixels of a pointer event. */
  point(event: { clientX: number; clientY: number }): Point {
    const box = this.element.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }
  worldPoint(event: { clientX: number; clientY: number }): Point {
    return toWorld(this.app.view, this.point(event));
  }

  markup(scene: ResolvedScene, key: string): string {
    return itemSvg(scene, key, { renderers: featureRenderers() });
  }

  /** The renderer escapes every value, and the page policy runs no script of a design. */
  private parse(markup: string): Element {
    const holder = s('g');
    holder.innerHTML = markup;
    return holder.firstElementChild ?? holder;
  }

  /** Replace only the top-level layers that look different. */
  draw(scene: ResolvedScene): void {
    const next = new Map<string, { markup: string; element: Element }>();
    this.clipped.clear();
    for (const key of scene.roots) {
      const was = this.drawn.get(key);
      const markup =
        was && sameTree(this.rendered, scene.document, key) ? was.markup : this.markup(scene, key);
      const item = scene.items.get(key);
      // Overflowing children, strokes and shadows may paint outside a root's box.
      if (
        item &&
        (item.node.type === 'artboard' || item.node.type === 'frame') &&
        item.shown.clip &&
        !item.node.strokes?.length &&
        !item.node.shadows?.length
      )
        this.clipped.set(key, item.shown.bounds);

      const clean = was && was.markup === markup && !was.element.hasAttribute('data-preview');
      const element = clean
        ? was.element
        : was
          ? patch(was.element, this.parse(markup))
          : this.parse(markup);
      // An empty frame has identical SVG with and without clipping. A reused
      // root that left the culling set will no longer be shown by cull().
      if (clean && !this.clipped.has(key)) element.removeAttribute('display');
      next.set(key, { markup, element });
    }
    this.rendered = scene.document;
    this.drawn = next;
    const elements = [...next.values()].map((entry) => entry.element);
    const shown = this.world.children;
    // Putting the same elements back would make the browser lay them all out again.
    if (shown.length !== elements.length || elements.some((element, i) => shown[i] !== element))
      this.world.replaceChildren(...elements);
    this.paint(scene);
  }

  /** The drawn element of a layer. */
  layer(key: string): SVGGElement | null {
    return this.world.querySelector(`[data-key="${CSS.escape(key)}"]`);
  }

  /** Show `root` as it looks in `scene`, without committing. */
  previewRoot(scene: ResolvedScene, root: string): void {
    const entry = this.drawn.get(root);
    if (!entry) return;
    const element = this.parse(this.markup(scene, root));
    element.setAttribute('data-preview', '');
    entry.element.replaceWith(element);
    entry.element = element;
  }

  /** Throw away every preview. */
  restore(): void {
    this.transient.replaceChildren();
    for (const entry of this.drawn.values())
      if (entry.element.hasAttribute('data-moved') || entry.element.querySelector('[data-moved]'))
        entry.element.setAttribute('data-preview', '');
    this.draw(this.app.scene);
  }

  fitTo(box: Bounds | undefined): void {
    if (!box) return;
    const { width, height } = this.size;
    // What stands at the foot is left clear, unless that would leave too little
    // to fit into: then the content keeps the whole height, partly behind it.
    const left = height - this.covered();
    const free = left < Math.max(height / 2, LEAST) ? height : left;
    this.app.view = fitView(box, width, free, margin(free));
    this.app.emit('view');
  }
  fitAll(): void {
    const { scene } = this.app;
    this.fitTo(union(scene.roots.flatMap((key) => scene.items.get(key)?.shown.bounds ?? [])));
  }
  fitSelection(): void {
    const boxes = this.app.selection.flatMap((id) => this.app.layout.nodes.get(id)?.bounds ?? []);
    if (boxes.length) this.fitTo(union(boxes));
    else this.fitAll();
  }
  zoom(factor: number, at?: Point): void {
    const { width, height } = this.size;
    const centre = at ?? { x: width / 2, y: height / 2 };
    this.app.view = zoomAt(this.app.view, centre, this.app.view.zoom * factor);
    this.app.emit('view');
  }
  /** 100% about the middle, on whole pixels so that edges stay sharp. */
  actualSize(): void {
    this.zoom(1 / this.app.view.zoom);
    const { view } = this.app;
    this.app.view = { ...view, panX: Math.round(view.panX), panY: Math.round(view.panY) };
    this.app.emit('view');
  }
  pan(dx: number, dy: number): void {
    const { view } = this.app;
    this.app.view = { ...view, panX: view.panX + dx, panY: view.panY + dy };
    this.app.emit('view');
  }

  /** The four corners of a layer on screen. */
  corners(key: string, scene = this.app.scene): Point[] {
    const node = scene.layout.nodes.get(key);
    if (!node) return [];
    return [
      { x: 0, y: 0 },
      { x: node.width, y: 0 },
      { x: node.width, y: node.height },
      { x: 0, y: node.height },
    ].map((p) => toScreen(this.app.view, apply(node.matrix, p)));
  }

  outline(points: Point[], className: string): SVGPolygonElement {
    return s('polygon', { class: className, points: points.map((p) => `${p.x},${p.y}`).join(' ') });
  }

  /** Keep overscan for small pans. Leave the DOM in paint order so previews,
   * selections and returning to a screen still have their original elements.
   */
  private cull(width: number, height: number): void {
    const { view } = this.app;
    const from = toWorld(view, { x: -64, y: -64 });
    const to = toWorld(view, { x: width + 64, y: height + 64 });
    for (const [key, box] of this.clipped) {
      const element = this.drawn.get(key)?.element;
      if (!element) continue;
      const outside =
        width > 0 &&
        height > 0 &&
        (box.x > to.x ||
          box.y > to.y ||
          box.x + box.width < from.x ||
          box.y + box.height < from.y) &&
        !element.hasAttribute('data-preview') &&
        !element.hasAttribute('data-moved');
      if (outside === element.hasAttribute('display')) continue;
      if (outside) element.setAttribute('display', 'none');
      else element.removeAttribute('display');
    }
  }

  /** Selection outlines, handles, guides and rulers. */
  paint(scene = this.app.scene): void {
    if (!scene) return;
    // Read the viewport before touching the SVG. Reading it again after a
    // transform forces synchronous layout of the entire design on each pan.
    const { width, height } = this.size;
    const { view, selection, scope } = this.app;
    this.cull(width, height);
    this.world.setAttribute(
      'transform',
      `matrix(${view.zoom} 0 0 ${view.zoom} ${view.panX} ${view.panY})`,
    );
    this.overlay.replaceChildren();
    this.paintGuides(scene, width, height);
    this.paintFrameNames(scene, height);
    if (scope !== null) this.overlay.append(this.outline(this.corners(scope, scene), 'scope'));
    for (const id of selection)
      this.overlay.append(this.outline(this.corners(id, scene), 'selected'));
    if (
      selection.length === 1 &&
      this.app.editing === undefined &&
      !this.app.shaping &&
      !this.app.cropping
    )
      this.paintHandles(scene, selection[0] as string);
    for (const feature of features()) feature.overlay?.(this.app, this.overlay);
    this.paintRulers(width, height);
  }

  private paintHandles(scene: ResolvedScene, id: string): void {
    const node = scene.layout.nodes.get(id);
    if (!node || node.locks.has('geometry') || node.hidden) return;
    const [nw, ne, se, sw] = this.corners(id, scene) as [Point, Point, Point, Point];
    const at = (fx: number, fy: number): Point => ({
      x: (nw.x + (ne.x - nw.x) * fx) * (1 - fy) + (sw.x + (se.x - sw.x) * fx) * fy,
      y: (nw.y + (ne.y - nw.y) * fx) * (1 - fy) + (sw.y + (se.y - sw.y) * fx) * fy,
    });
    // The rotate handle stands off the top edge, away from the centre.
    const top = at(0.5, 0);
    const centre = at(0.5, 0.5);
    const length = Math.hypot(top.x - centre.x, top.y - centre.y);
    // A flat layer has no top edge apart from its middle, so the layer's own
    // up says which way, and the knob stands further off to leave it for moving.
    const flat = length < 16;
    const origin = apply(node.matrix, { x: 0, y: 0 });
    const above = apply(node.matrix, { x: 0, y: -1 });
    const up = flat
      ? { x: above.x - origin.x, y: above.y - origin.y }
      : { x: top.x - centre.x, y: top.y - centre.y };
    const unit = Math.hypot(up.x, up.y) || 1;
    const off = flat ? 40 - length : 24;
    const knob = { x: top.x + (up.x / unit) * off, y: top.y + (up.y / unit) * off };
    // A handle is easier to hit than to see, more so under a finger. The extra
    // room reaches outward, so a small layer keeps its middle for moving it.
    const coarse = matchMedia('(pointer: coarse)').matches;
    const reach = (p: Point, name: string, out: number) => {
      const away = Math.hypot(p.x - centre.x, p.y - centre.y) || 1;
      return s('circle', {
        class: `handle hit ${name}`,
        'data-grip': name,
        cx: p.x + ((p.x - centre.x) / away) * out,
        cy: p.y + ((p.y - centre.y) / away) * out,
        r: coarse ? 22 : 12,
      });
    };
    // Small layers keep their corners only, so there is something left to drag.
    const small =
      Math.hypot(ne.x - nw.x, ne.y - nw.y) < 32 || Math.hypot(sw.x - nw.x, sw.y - nw.y) < 32;
    const shown = Object.entries(HANDLES).filter(
      ([, handle]) => !small || (handle.fx !== 0.5 && handle.fy !== 0.5),
    );
    this.overlay.append(
      reach(knob, 'rotate', 0),
      ...shown.map(([name, handle]) => reach(at(handle.fx, handle.fy), name, coarse ? 14 : 6)),
      s('line', { class: 'stem', x1: top.x, y1: top.y, x2: knob.x, y2: knob.y }),
      s('circle', {
        class: 'handle rotate',
        'data-handle': 'rotate',
        cx: knob.x,
        cy: knob.y,
        r: 6,
      }),
    );
    for (const [name, handle] of shown) {
      const p = at(handle.fx, handle.fy);
      this.overlay.append(
        s('rect', {
          class: `handle ${name}`,
          'data-handle': name,
          x: p.x - 4.5,
          y: p.y - 4.5,
          width: 9,
          height: 9,
          rx: 2,
        }),
      );
    }
  }

  /** Each artboard's name above its top left corner. */
  private paintFrameNames(scene: ResolvedScene, height: number): void {
    for (const key of scene.roots) {
      const item = scene.items.get(key);
      if (item?.node.type !== 'artboard') continue;
      const { node } = item;
      const corner = toScreen(this.app.view, apply(item.shown.matrix, { x: 0, y: 0 }));
      if (corner.y < -64 || corner.y > height + 64) continue;
      this.overlay.append(
        s('text', { class: 'frame-name', x: corner.x, y: corner.y - 6 }, node.name ?? key),
      );
    }
  }

  private paintGuides(scene: ResolvedScene, width: number, height: number): void {
    for (const [frame, guides] of Object.entries(this.app.guides)) {
      const origin = frame === '' ? { x: 0, y: 0 } : scene.layout.nodes.get(frame)?.bounds;
      if (!origin) continue;
      for (const axis of ['x', 'y'] as const)
        guides[axis].forEach((value, index) => {
          const at = toScreen(this.app.view, { x: origin.x + value, y: origin.y + value })[axis];
          this.overlay.append(
            s('line', {
              class: `guide ${axis}`,
              'data-guide': `${axis}:${index}`,
              'data-frame': frame,
              x1: axis === 'x' ? at : 0,
              y1: axis === 'x' ? 0 : at,
              x2: axis === 'x' ? at : width,
              y2: axis === 'x' ? height : at,
            }),
          );
        });
    }
  }

  private paintRulers(width: number, height: number): void {
    const { view } = this.app;
    const step = rulerStep(view.zoom);
    this.rulers.replaceChildren(
      s('rect', { class: 'ruler', 'data-ruler': 'y', x: 0, y: 0, width, height: RULER }),
      s('rect', { class: 'ruler', 'data-ruler': 'x', x: 0, y: 0, width: RULER, height }),
    );
    for (const [axis, size, pan] of [
      ['x', width, view.panX],
      ['y', height, view.panY],
    ] as const) {
      const first = Math.ceil((RULER - pan) / view.zoom / step) * step;
      for (let value = first; value * view.zoom + pan < size; value += step) {
        const at = value * view.zoom + pan;
        const label = String(Math.round(value * 1000) / 1000);
        this.rulers.append(
          axis === 'x'
            ? s('line', { x1: at, y1: RULER - 6, x2: at, y2: RULER })
            : s('line', { x1: RULER - 6, y1: at, x2: RULER, y2: at }),
          axis === 'x'
            ? s('text', { x: at + 3, y: 10 }, label)
            : s('text', { transform: `translate(10 ${at - 3}) rotate(-90)` }, label),
        );
      }
    }
  }
}
