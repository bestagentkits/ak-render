/** Browser half of benchmarks/canvas-profile.mjs. No instrumentation in the shipped runtime. */
import { App } from '../../src/canvas/studio/client/app.js';
import { targetAt } from '../../src/canvas/studio/client/gestures.js';
import { Stage } from '../../src/canvas/studio/client/stage.js';
import { STUDIO_CSS } from '../../src/canvas/studio/studio-css.js';
import { canvasFontFaceCss } from '../../src/canvas/text/font-face.js';
import {
  applyCommands,
  emptyDesign,
  parseDesign,
  serializeDesign,
} from '../../src/design/index.js';

const palette = ['#3155b4', '#b3d0ff', '#23a080', '#e79c52'];
/** Count the artboard itself. Each screen has 79 shapes and 20 Vietnamese labels. */
function fixture(count: number) {
  const doc = emptyDesign('studio-profile');
  for (let screen = 0; screen < count / 100; screen++) {
    const id = `board${screen}`;
    const children: string[] = [];
    doc.children.push(id);
    doc.nodes[id] = {
      id,
      type: 'artboard',
      children,
      name: `Screen ${screen + 1}`,
      x: (screen % 5) * 560,
      y: Math.floor(screen / 5) * 392,
      width: 536,
      height: 356,
      clip: true,
      fills: [{ kind: 'solid', color: '#ffffff' }],
    };
    for (let i = 0; i < 99; i++) {
      const key = `${id}-${i}`;
      children.push(key);
      const box = {
        id: key,
        x: 12 + (i % 10) * 52,
        y: 12 + Math.floor(i / 10) * 34,
        width: 44,
        height: 26,
      };
      doc.nodes[key] =
        i % 5 === 0
          ? {
              ...box,
              type: 'text',
              text: i % 10 === 0 ? 'Biển' : 'Đồi',
              textStyle: { fontSize: 14 },
            }
          : {
              ...box,
              type: 'shape',
              shape: 'rectangle',
              radius: 4,
              fills: [{ kind: 'solid', color: palette[i % 4] as string }],
            };
    }
  }
  const result = parseDesign(serializeDesign(doc));
  if (!result.ok) throw new Error(result.diagnostics[0]?.message);
  return result.document;
}

const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (q: number) => Number(sorted[Math.ceil(samples.length * q) - 1]?.toFixed(3));
  return { n: samples.length, p50: rank(0.5), p95: rank(0.95) };
}

// Keep the open document and its caches reachable for the post-GC sample.
export const app = new App();

export async function run(count: number) {
  app.load('fixture.akdesign', fixture(count), []);
  const doc = app.document;
  const moved = applyCommands(doc, [{ type: 'set', id: 'board0-1', props: { x: 66 } }]);
  if (!moved.ok) throw new Error('Could not move the sample rectangle');
  if (app.scene.items.size !== count) throw new Error('Missing layers');
  const css = document.createElement('style');
  css.textContent = STUDIO_CSS + canvasFontFaceCss(app.scene.families);
  document.head.append(css);
  const stage = new Stage(app);
  document.body.append(stage.element);
  app.view = { panX: 40, panY: 50, zoom: 1 };
  stage.draw(app.scene);
  await frame();
  await document.fonts.ready;
  if (![...document.fonts].some((face) => face.status === 'loaded'))
    throw new Error('No font loaded');
  await frame();
  const layout = [],
    draw = [],
    pick = [],
    intervals = [],
    paint = [];
  // Alternate one real edit with its original. The draw timing includes DOM
  // updates and synchronous layout, but not asynchronous rasterization.
  for (let i = 0; i < 22; i++) {
    const start = performance.now();
    const scene = app.resolved(i % 2 ? doc : moved.document);
    const resolved = performance.now();
    stage.draw(scene);
    const end = performance.now();
    const expected = `matrix(1 0 0 1 ${i % 2 ? 64 : 66} 12)`;
    if (stage.layer('board0-1')?.getAttribute('transform') !== expected)
      throw new Error('Stale edit');
    if (i >= 2) {
      layout.push(resolved - start);
      draw.push(end - resolved);
    }
    await frame();
  }
  // Include a miss every fourth pick. Check each actual leaf before accepting its time.
  let firstPick = 0;
  for (let i = 0; i <= 100; i++) {
    const screen = (i * 17) % (count / 100);
    const cell = (i * 23) % 99;
    const key = `board${screen}-${cell}`;
    const item = app.layout.nodes.get(key);
    if (!item) throw new Error(`Missing ${key}`);
    const { x, y } = item.bounds;
    const miss = i % 4 === 3;
    const point = miss ? { x: -10, y: -10 } : { x: x + 10, y: y + 10 };
    const start = performance.now();
    const hit = targetAt(app, point);
    const elapsed = performance.now() - start;
    if (hit.key !== (miss ? undefined : key)) throw new Error(`Incorrect pick for ${key}`);
    if (i === 0) firstPick = elapsed;
    else pick.push(elapsed);
  }
  // One view change per rAF, after warmup. The interval includes the work
  // between successive browser frames, unlike the synchronous handler alone.
  let previous = await frame();
  for (let i = -12; i < 120; i++) {
    const angle = ((i + 1) * Math.PI) / 60;
    const start = performance.now();
    app.view = {
      panX: 40 - 320 * (1 - Math.cos(angle)),
      panY: 50 - 100 * Math.sin(angle),
      zoom: 1 + 0.25 * Math.sin(2 * angle),
    };
    app.emit('view');
    const sync = performance.now() - start;
    const next = await frame();
    if (i >= 0) {
      paint.push(sync);
      intervals.push(next - previous);
    }
    previous = next;
  }
  if (!stage.layer('board0-1')?.getBoundingClientRect().width) throw new Error('Empty stage');
  return {
    layers: count,
    layoutMs: summary(layout),
    drawMs: summary(draw),
    firstPickMs: Number(firstPick.toFixed(3)),
    pickMs: summary(pick),
    viewUpdateMs: summary(paint),
    frameMs: summary(intervals),
    fps: Number(((1000 * intervals.length) / intervals.reduce((a, b) => a + b)).toFixed(2)),
  };
}
