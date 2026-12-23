/**
 * Full-frame and pan cost for N visible layers (4 in 5 rectangles, 1 in 5 text
 * labels) on three renderers: OpenPencil, a plain SVG DOM renderer, and raw
 * CanvasKit immediate mode.
 */
import '@open-pencil/core/runtime-assets/install';
import { createOffscreenRenderer } from '@open-pencil/core/canvas';
import { getCanvasKit } from '@open-pencil/core/canvaskit';
import { BUILTIN_IO_FORMATS, IORegistry } from '@open-pencil/core/io';
import { SceneGraph } from '@open-pencil/scene-graph';

const W = 1440;
const H = 900;
const FRAMES = 5;

function layers(n) {
  const columns = Math.ceil(Math.sqrt((n * W) / H));
  const cw = W / columns;
  const ch = H / Math.ceil(n / columns);
  return Array.from({ length: n }, (_, i) => ({
    x: (i % columns) * cw,
    y: Math.floor(i / columns) * ch,
    w: cw * 0.9,
    h: ch * 0.9,
    hue: (i * 37) % 360,
    text: i % 5 === 0 ? `Lớp ${i}` : null,
  }));
}

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const round = (v) => Math.round(v * 10) / 10;
const rgb = (hue) => ({ r: (hue % 255) / 255, g: 0.5, b: 1 - (hue % 255) / 255, a: 1 });

function canvasSurface(ck, backend) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  document.body.append(canvas);
  const surface =
    backend === 'webgl' ? ck.MakeWebGLCanvasSurface(canvas) : ck.MakeSWCanvasSurface(canvas);
  if (!surface) throw new Error(`no ${backend} surface`);
  return surface;
}

/** Times `draw` over several frames, forcing completion with a one-pixel readback. */
function frames(ck, surface, draw) {
  const info = {
    width: 1,
    height: 1,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  const times = [];
  for (let i = 0; i <= FRAMES; i += 1) {
    const start = performance.now();
    const canvas = surface.getCanvas();
    canvas.clear(ck.WHITE);
    canvas.save();
    canvas.translate(i * 3, i * 2);
    draw(canvas);
    canvas.restore();
    surface.flush();
    canvas.readPixels(0, 0, info);
    times.push(performance.now() - start);
  }
  return { firstFrameMs: round(times[0]), panFrameMs: round(median(times.slice(1))) };
}

async function openPencil(n, backend) {
  const ck = await getCanvasKit();
  let start = performance.now();
  const graph = new SceneGraph();
  const page = graph.getPages()[0];
  for (const [i, l] of layers(n).entries()) {
    const fills = [{ type: 'SOLID', color: rgb(l.hue), opacity: 1, visible: true }];
    graph.createNode(l.text ? 'TEXT' : 'RECTANGLE', page.id, {
      name: `l${i}`, x: l.x, y: l.y, width: l.w, height: l.h, fills,
      ...(l.text ? { text: l.text, fontSize: 8, fontFamily: 'Inter' } : {}),
    });
  }
  const buildMs = round(performance.now() - start);
  const surface = canvasSurface(ck, backend);
  const renderer = await createOffscreenRenderer(ck);
  const frame = frames(ck, surface, (canvas) =>
    renderer.renderSceneToCanvas(canvas, graph, page.id),
  );
  const out = { buildMs, ...frame };
  if (backend === 'webgl') {
    const io = new IORegistry(BUILTIN_IO_FORMATS);
    start = performance.now();
    const saved = await io.writeDocument('fig', graph, {});
    const data = saved instanceof Uint8Array ? saved : saved.data;
    out.figSaveMs = round(performance.now() - start);
    out.figBytes = data.length;
    start = performance.now();
    const read = await io.readDocument({ name: 'bench.fig', data });
    out.figReadMs = round(performance.now() - start);
    out.figLayersBack = read.graph.getChildren(read.graph.getPages()[0].id).length;
  }
  return out;
}

/** Pixels that are not white after drawing one string: proof that text is drawn. */
function inkOf(ck, surface, font, paint) {
  const canvas = surface.getCanvas();
  canvas.clear(ck.WHITE);
  paint.setColor(ck.BLACK);
  canvas.drawText('Lớp 0', 2, 20, paint, font);
  surface.flush();
  const pixels = canvas.readPixels(0, 0, {
    width: 64,
    height: 32,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  });
  let ink = 0;
  for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 128) ink += 1;
  return ink;
}

async function rawCanvasKit(n, backend, fontFile) {
  const ck = await getCanvasKit();
  const response = await fetch(`/${fontFile}`);
  const typeface = ck.Typeface.MakeFreeTypeFaceFromData(await response.arrayBuffer());
  if (!typeface) throw new Error(`no typeface from ${fontFile}`);
  const items = layers(n);
  const font = new ck.Font(typeface, 8);
  const paint = new ck.Paint();
  const surface = canvasSurface(ck, backend);
  const textInk = inkOf(ck, surface, font, paint);
  if (textInk === 0) throw new Error('text was not drawn');
  const timed = frames(ck, surface, (canvas) => {
    for (const l of items) {
      const c = rgb(l.hue);
      paint.setColor(ck.Color4f(c.r, c.g, c.b, 1));
      if (l.text) canvas.drawText(l.text, l.x, l.y + 8, paint, font);
      else canvas.drawRect(ck.XYWHRect(l.x, l.y, l.w, l.h), paint);
    }
  });
  return { ...timed, textInk };
}

async function svgDom(n) {
  const NS = 'http://www.w3.org/2000/svg';
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  let start = performance.now();
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  const root = document.createElementNS(NS, 'g');
  for (const l of layers(n)) {
    const el = document.createElementNS(NS, l.text ? 'text' : 'rect');
    el.setAttribute('x', l.x);
    el.setAttribute('y', l.y + (l.text ? 8 : 0));
    el.setAttribute('fill', `hsl(${l.hue} 60% 45%)`);
    if (l.text) {
      el.setAttribute('font-size', '8');
      el.textContent = l.text;
    } else {
      el.setAttribute('width', l.w);
      el.setAttribute('height', l.h);
    }
    root.append(el);
  }
  svg.append(root);
  document.body.append(svg);
  svg.getBoundingClientRect();
  await nextFrame();
  const firstFrameMs = round(performance.now() - start);
  const times = [];
  for (let i = 1; i <= FRAMES; i += 1) {
    start = performance.now();
    root.setAttribute('transform', `translate(${i * 3} ${i * 2})`);
    await nextFrame();
    times.push(performance.now() - start);
  }
  return { firstFrameMs, panFrameMs: round(median(times)) };
}

window.bench = async (engine, n, fontFile) => {
  const [name, backend] = engine.split(':');
  const run = { openpencil: openPencil, canvaskit: rawCanvasKit, svg: svgDom }[name];
  const result = await run(n, backend, fontFile);
  return { ...result, heapMB: round((performance.memory?.usedJSHeapSize ?? 0) / 1e6) };
};
