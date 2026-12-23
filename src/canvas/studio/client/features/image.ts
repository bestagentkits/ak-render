/**
 * Picture layers: description, fit, crop and replacing the picture. The crop is
 * a part of the stored picture; nothing is ever cut out of the file.
 */

import type { Command } from '../../../../design/commands/types.js';
import type { ImageNode } from '../../../../design/types.js';
import { resolveImage } from '../../../image/asset.js';
import {
  type Crop,
  cropLayout,
  DEFAULT_FIT,
  type Fit,
  FULL_CROP,
  normalizeCrop,
} from '../../../image/crop.js';
import { cropImageCommands, imageAsset, makeRoom } from '../../../image/edit.js';
import { toLocalPoint } from '../../../layout/edit.js';
import type { App } from '../app.js';
import { button, h, s } from '../dom.js';
import { previewSet, rootOf } from '../gestures.js';
import { type MessageKey, t } from '../i18n.js';
import { field, section } from '../inspector.js';
import type { Feature, Gesture, Press } from '../registry.js';
import type { Stage } from '../stage.js';
import { runEngine } from './engine.js';
import { refusal } from './import.js';

const EDGES = ['left', 'top', 'right', 'bottom'] as const;
type Edge = (typeof EDGES)[number];
/** Screen pixels within which a crop handle is taken. */
const REACH = 12;
const LEAST = 0.02;

let canvas: Stage | undefined;

function picture(app: App, id: string | undefined): ImageNode | undefined {
  const node = id === undefined ? undefined : app.node(id);
  return node?.type === 'image' ? (node as ImageNode) : undefined;
}

const cropOf = (node: ImageNode): Crop => node.crop ?? FULL_CROP;

/** A crop inside the picture that keeps some width and height. */
function bounded({ x, y, width, height }: Crop): Crop {
  const w = Math.min(1, Math.max(LEAST, width));
  const tall = Math.min(1, Math.max(LEAST, height));
  const round = (v: number) => Math.round(v * 10000) / 10000;
  return normalizeCrop({
    x: round(Math.min(1 - w, Math.max(0, x))),
    y: round(Math.min(1 - tall, Math.max(0, y))),
    width: round(w),
    height: round(tall),
  });
}

/** One edge of the crop moved by a fraction of the layer's box. */
function trimmed(crop: Crop, edge: Edge, dx: number, dy: number): Crop {
  const right = crop.x + crop.width;
  const bottom = crop.y + crop.height;
  if (edge === 'left') {
    const x = Math.min(right - LEAST, Math.max(0, crop.x + dx * crop.width));
    return bounded({ ...crop, x, width: right - x });
  }
  if (edge === 'top') {
    const y = Math.min(bottom - LEAST, Math.max(0, crop.y + dy * crop.height));
    return bounded({ ...crop, y, height: bottom - y });
  }
  if (edge === 'right')
    return bounded({ ...crop, width: Math.min(1 - crop.x, crop.width * (1 + dx)) });
  return bounded({ ...crop, height: Math.min(1 - crop.y, crop.height * (1 + dy)) });
}

/** Zoomed about the middle of what is shown. */
function zoomed(crop: Crop, factor: number): Crop {
  const width = Math.min(1, crop.width / factor);
  const height = Math.min(1, crop.height / factor);
  return bounded({
    x: crop.x + (crop.width - width) / 2,
    y: crop.y + (crop.height - height) / 2,
    width,
    height,
  });
}

const panned = (crop: Crop, dx: number, dy: number): Crop =>
  bounded({ ...crop, x: crop.x + dx, y: crop.y + dy });

function store(app: App, id: string, change: { crop?: Crop | null; fit?: Fit }, gesture?: string) {
  return runEngine(app, cropImageCommands(app.document, id, change), 'crop', gesture);
}

function cropping(app: App, id: string | undefined): void {
  app.cropping = id;
  app.emit('selection');
}

/** Where the four trim handles are on screen. */
function handles(id: string): Record<Edge, { x: number; y: number }> | undefined {
  const corners = canvas?.corners(id);
  if (!corners || corners.length < 4) return undefined;
  const [nw, ne, se, sw] = corners as [
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
    { x: number; y: number },
  ];
  const mid = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  return { left: mid(nw, sw), top: mid(nw, ne), right: mid(ne, se), bottom: mid(sw, se) };
}

/** How large the cropped part is drawn in the layer's units: not always the box. */
function drawnCrop(
  app: App,
  node: ImageNode,
  box: { width: number; height: number },
  crop: Crop,
): { width: number; height: number } {
  const natural = resolveImage(app.document, node);
  if (!natural.ok) return { width: box.width || 1, height: box.height || 1 };
  const { source, target } = cropLayout(natural, box, crop, node.fit ?? DEFAULT_FIT);
  return {
    width: (crop.width * natural.width * target.width) / source.width || 1,
    height: (crop.height * natural.height * target.height) / source.height || 1,
  };
}

/** Drag an edge to trim, or the picture itself to move what is shown. */
function press(app: App, pressed: Press): Gesture | undefined {
  const stage = canvas;
  const id = app.cropping;
  const node = picture(app, id);
  const shown = id === undefined ? undefined : app.layout.nodes.get(id);
  if (!stage || id === undefined || !node || !shown) return undefined;
  const at = stage.point(pressed.event);
  const places = handles(id);
  const reach = (e: Edge) =>
    places ? Math.hypot(places[e].x - at.x, places[e].y - at.y) : Number.POSITIVE_INFINITY;
  // The nearest, as the handles of a small picture overlap.
  const nearest = EDGES.reduce((a, b) => (reach(b) < reach(a) ? b : a));
  const edge = reach(nearest) <= REACH ? nearest : undefined;
  const from = toLocalPoint(app.layout, id, pressed.world);
  const inside =
    from && from.x >= 0 && from.y >= 0 && from.x <= shown.width && from.y <= shown.height;
  if (!from || (!edge && !inside)) {
    cropping(app, undefined);
    return undefined;
  }
  const root = rootOf(app, id);
  const start = cropOf(node);
  const drawn = drawnCrop(app, node, shown, start);
  let next: Crop | undefined;
  return {
    move(world) {
      const to = toLocalPoint(app.layout, id, world);
      if (!to) return;
      const dx = (to.x - from.x) / drawn.width;
      const dy = (to.y - from.y) / drawn.height;
      // The picture follows the pointer, so what is shown moves against it.
      next = edge
        ? trimmed(start, edge, dx, dy)
        : panned(start, -dx * start.width, -dy * start.height);
      const scene = previewSet(app, [{ type: 'set', id, props: { crop: next } }], root);
      stage.previewRoot(scene, root);
    },
    end() {
      stage.restore();
      if (next) store(app, id, { crop: next });
    },
    cancel: () => stage.restore(),
  };
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function keydown(app: App, event: KeyboardEvent): boolean {
  const id = app.cropping;
  const node = picture(app, id);
  if (id === undefined || !node || event.ctrlKey || event.metaKey) return false;
  const crop = cropOf(node);
  const arrow = ARROWS[event.key];
  if (event.key === 'Escape') cropping(app, undefined);
  // The picture being cropped is not removed from under the handles.
  else if (event.key === 'Delete' || event.key === 'Backspace') return true;
  else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement))
    cropping(app, undefined);
  else if (arrow) {
    const by = event.shiftKey ? 0.1 : 0.01;
    // Letting go of the arrow ends the burst, which is then one undo step.
    store(app, id, { crop: panned(crop, arrow[0] * by, arrow[1] * by) }, 'crop');
  } else if (event.key === '+' || event.key === '=') store(app, id, { crop: zoomed(crop, 1.1) });
  else if (event.key === '-') store(app, id, { crop: zoomed(crop, 1 / 1.1) });
  else return false;
  return true;
}

/** Put other bytes behind the layer. Its box, crop and description stay. */
/** `since` watches the design from when the file was asked for. */
async function replace(
  app: App,
  id: string,
  file: File,
  since: ReturnType<App['keepWatch']>,
): Promise<void> {
  const fail = (message: string) => app.message(t('importFailed', { name: file.name, message }));
  const bytes = await file.arrayBuffer().then(
    (read) => new Uint8Array(read),
    () => undefined,
  );
  if (!bytes) return fail(t('importUnread'));
  // Reading takes a while, and the design may be another by now.
  const gone = since();
  if (gone) return fail(t(gone === 'reloaded' ? 'importReloaded' : 'importElsewhere'));
  const node = picture(app, id);
  if (!node) return fail(t('replaceGone'));
  // The picture being replaced makes way for the new one.
  const without = { ...app.document.nodes, [id]: { ...node, asset: '' } };
  const asset = imageAsset({ ...app.document, nodes: without }, bytes, 0, file.name);
  if (!asset.ok) return fail(refusal(asset.message));
  const commands: Command[] = [
    ...(asset.command ? [asset.command] : []),
    { type: 'set', id, props: { asset: asset.id } },
  ];
  app.run(makeRoom(app.document, commands), { label: 'replace' });
}

function chooseFile(app: App, id: string): void {
  const input = h('input', {
    type: 'file',
    accept: '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp',
  });
  // A design can be read while the file is being chosen.
  const since = app.keepWatch();
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void replace(app, id, file, since);
  });
  input.click();
}

const FITS: ReadonlyArray<readonly [Fit, MessageKey]> = [
  ['cover', 'fitCover'],
  ['contain', 'fitContain'],
  ['fill', 'fitStretch'],
];

function inspector(app: App): HTMLElement | null {
  const id = app.selection.length === 1 ? (app.selection[0] as string) : undefined;
  const node = picture(app, id);
  if (id === undefined || !node) return null;
  const crop = cropOf(node);
  const percent = (v: number) => String(Math.round(v * 1000) / 10);
  const side = (label: MessageKey, key: keyof Crop) =>
    field(
      t(label),
      percent(crop[key]),
      (value) => store(app, id, { crop: bounded({ ...crop, [key]: Number(value) / 100 }) }),
      { min: '0', max: '100' },
    );
  const fit = h(
    'select',
    {
      'data-field': t('fit'),
      onchange: (event: Event) =>
        store(app, id, { fit: (event.target as HTMLSelectElement).value as Fit }),
    },
    ...FITS.map(([value, label]) => h('option', { value }, t(label))),
  );
  fit.value = node.fit ?? DEFAULT_FIT;
  const active = app.cropping === id;
  return section(
    t('picture'),
    field(
      t('altText'),
      node.alt ?? '',
      (value) => app.run([{ type: 'set', id, props: { alt: value || null } }], { label: 'alt' }),
      { type: 'text' },
    ),
    button(t('replacePicture'), () => chooseFile(app, id)),
    h('label', { class: 'field' }, h('span', {}, t('fit')), fit),
    h(
      'div',
      { class: 'grid' },
      side('cropX', 'x'),
      side('cropY', 'y'),
      side('cropW', 'width'),
      side('cropH', 'height'),
    ),
    h(
      'div',
      { class: 'buttons' },
      button(t(active ? 'cropDone' : 'cropStart'), () => cropping(app, active ? undefined : id), {
        'aria-pressed': String(active),
      }),
      button(t('cropReset'), () => store(app, id, { crop: null }), {
        disabled: !node.crop || undefined,
      }),
    ),
    active ? h('p', { class: 'note' }, t('cropHelp')) : null,
  );
}

export const imageFeature: Feature = {
  id: 'image',
  css: `
.stage .crop-frame { fill: none; stroke: var(--accent); stroke-width: 1.5; stroke-dasharray: 5 4; pointer-events: none; }
.stage .crop-handle { fill: var(--panel); stroke: var(--accent); stroke-width: 1.5; pointer-events: none; }
`,
  mount(app, stage) {
    canvas = stage;
    app.on((change) => {
      if (change === 'view' || change === 'ui' || app.cropping === undefined) return;
      if (app.selection[0] !== app.cropping || app.selection.length !== 1) {
        app.cropping = undefined;
        stage.paint();
      }
    });
  },
  inspector,
  bar(app) {
    if (!picture(app, app.cropping)) return undefined;
    return {
      hint: t('cropHint'),
      actions: [button(t('cropDone'), () => cropping(app, undefined), { class: 'primary' })],
    };
  },
  press,
  keydown,
  open(app, key) {
    if (!picture(app, key)) return false;
    app.reveal(key);
    cropping(app, key);
    return true;
  },
  overlay(app, layer) {
    const id = app.cropping;
    if (id === undefined || !canvas || !picture(app, id)) return;
    const places = handles(id);
    if (!places) return;
    layer.append(canvas.outline(canvas.corners(id), 'crop-frame'));
    for (const edge of EDGES)
      layer.append(
        s('circle', {
          class: 'crop-handle',
          'data-crop': edge,
          cx: places[edge].x,
          cy: places[edge].y,
          r: 6,
        }),
      );
  },
};
