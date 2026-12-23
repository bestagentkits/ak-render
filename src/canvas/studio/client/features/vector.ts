/**
 * Shapes, paths and paint. The vector engine decides what is drawn and what is
 * stored; this puts its edits behind tools, the canvas and the properties panel.
 */

import type { DesignNode, ShapeNode } from '../../../../design/types.js';
import { convertToPathCommands } from '../../../vector/edit.js';
import { setTool } from '../actions.js';
import type { App } from '../app.js';
import { button, h } from '../dom.js';
import { t } from '../i18n.js';
import { field, section } from '../inspector.js';
import type { Feature } from '../registry.js';
import type { Stage } from '../stage.js';
import { drawKey, drawOverlay, mountDraw, penBar, pressDraw, SHAPES } from './draw.js';
import { runEngine } from './engine.js';
import { paintSections } from './paint-panel.js';
import {
  editPoints,
  mountPoints,
  openPoint,
  pointsBar,
  pointsKey,
  pointsOverlay,
  pointsSection,
  pressPoints,
} from './points.js';

const ICONS: Record<string, string> = {
  rectangle: 'M4 6h16v12H4z',
  ellipse: 'M12 5a8 7 0 1 0 0 14a8 7 0 1 0 0-14z',
  line: 'M5 19L19 5',
  polygon: 'M12 4l9 16H3z',
  star: 'M12 3l2.6 5.8 6.4.7-4.8 4.3 1.3 6.3L12 17l-5.5 3.1 1.3-6.3L3 9.5l6.4-.7z',
  pen: 'M4 20l4-12 8-4 4 4-4 8-12 4zM4 20l7-7',
};
const KEYS: Record<string, string> = { rectangle: 'R', ellipse: 'O', line: 'L', pen: 'P' };

function pick(app: App, stage: Stage, id: string): void {
  app.shaping = undefined;
  setTool(app, stage, app.tool === id ? 'select' : id);
  stage.paint();
  stage.element.focus({ preventScroll: true });
}

const tools: NonNullable<Feature['tools']> = [...SHAPES, 'pen' as const].map((name) => {
  const id = name === 'pen' ? 'pen' : `shape-${name}`;
  const shortcut = KEYS[name];
  return {
    id,
    label: `vector.${name}Tool`,
    icon: ICONS[name] as string,
    ...(shortcut ? { shortcut } : {}),
    hidden: (app) => app.workspace !== 'graphics',
    pressed: (app) => app.tool === id,
    run: (app, stage) => pick(app, stage, id),
  };
});

function shapeSection(app: App, id: string, node: DesignNode): HTMLElement | undefined {
  if (node.type === 'path') {
    return section(
      t('vector.path'),
      button(t('vector.edit'), () => editPoints(app, id)),
    );
  }
  if (node.type !== 'shape') return undefined;
  const shape = node as ShapeNode;
  const set = (props: Record<string, unknown>) =>
    app.run([{ type: 'set', id, props }], { label: 'shape' });
  const fields: HTMLElement[] = [];
  if (shape.shape === 'polygon' || shape.shape === 'star')
    fields.push(
      field(
        t('vector.sides'),
        String(shape.sides ?? (shape.shape === 'star' ? 5 : 3)),
        (value) => set({ sides: Math.min(100, Math.max(3, Math.round(Number(value)))) }),
        { min: '3', max: '100' },
      ),
    );
  if (shape.shape === 'star')
    fields.push(
      field(
        t('vector.ratio'),
        String(Math.round((shape.ratio ?? 0.5) * 100)),
        (value) => set({ ratio: Math.min(100, Math.max(0, Number(value))) / 100 }),
        { min: '0', max: '100' },
      ),
    );
  return section(
    t(`vector.${shape.shape}`),
    ...fields,
    button(t('vector.convert'), () => {
      const result = convertToPathCommands(app.document, id, app.layout);
      if (runEngine(app, result, 'convert')) app.reveal(id);
    }),
  );
}

/** Layers that are nothing but their paint, so it shows in either workspace. */
const DRAWN = new Set(['shape', 'path']);

function inspector(app: App): HTMLElement | null {
  const id = app.selection.length === 1 ? (app.selection[0] as string) : undefined;
  const node = id === undefined ? undefined : app.node(id);
  if (id === undefined || !node) return null;
  if (node.type === 'group' || node.type === 'instance') return null;
  if (app.workspace !== 'graphics' && !DRAWN.has(node.type)) return null;
  const parts = [
    pointsSection(app) ?? shapeSection(app, id, node),
    ...paintSections(app, id, node),
  ].filter((part) => part !== undefined);
  return h('div', { class: 'vector-panel' }, ...parts);
}

const CSS = `
.stage .path-line { fill: none; stroke: var(--accent); stroke-width: 1; }
/* Points are hit by arithmetic; an element redrawn under a press would swallow a double click. */
.stage .path-line, .stage .anchor, .stage .path-handle, .stage .stem, .stage .crosshair { pointer-events: none; }
.stage .anchor, .stage .path-handle { fill: var(--panel); stroke: var(--accent); stroke-width: 1.5; }
.stage .anchor.on { fill: var(--accent); }
.stage .crosshair { fill: none; stroke: var(--accent); stroke-width: 1.5; }
.stage .preview.draft { fill: none; }
.stage.drawing { cursor: crosshair; }
.paint-entry { border-block-end: 1px solid var(--line); padding-block-end: 6px; margin-block-end: 6px; }
`;

const EN_VI: Record<string, readonly [string, string]> = {
  rectangle: ['Rectangle', 'Hình chữ nhật'],
  ellipse: ['Ellipse', 'Hình elip'],
  line: ['Line', 'Đường thẳng'],
  polygon: ['Polygon', 'Đa giác'],
  star: ['Star', 'Ngôi sao'],
  path: ['Path', 'Đường nét'],
  rectangleTool: ['Draw a rectangle', 'Vẽ hình chữ nhật'],
  ellipseTool: ['Draw an ellipse', 'Vẽ hình elip'],
  lineTool: ['Draw a line', 'Vẽ đường thẳng'],
  polygonTool: ['Draw a polygon', 'Vẽ đa giác'],
  starTool: ['Draw a star', 'Vẽ ngôi sao'],
  penTool: ['Pen', 'Bút vẽ'],
  sides: ['Corners', 'Số góc'],
  ratio: ['Inner size %', 'Cỡ lõm %'],
  convert: ['Convert to path', 'Chuyển thành đường nét'],
  edit: ['Edit points', 'Sửa điểm'],
  points: ['Points', 'Các điểm'],
  pointsHelp: [
    'Drag points and handles, or click the line to add one. Keys: , and . pick a point, arrows move it, Delete removes it, Escape finishes.',
    'Kéo điểm và tay nắm, hoặc bấm lên nét để thêm điểm. Phím: , và . chọn điểm, mũi tên di chuyển, Delete xóa, Escape kết thúc.',
  ],
  pointX: ['Point X', 'Điểm X'],
  pointY: ['Point Y', 'Điểm Y'],
  inX: ['Handle in X', 'Tay nắm vào X'],
  inY: ['Handle in Y', 'Tay nắm vào Y'],
  outX: ['Handle out X', 'Tay nắm ra X'],
  outY: ['Handle out Y', 'Tay nắm ra Y'],
  previous: ['Previous point', 'Điểm trước'],
  next: ['Next point', 'Điểm sau'],
  addPoint: ['Add point', 'Thêm điểm'],
  deletePoint: ['Delete point', 'Xóa điểm'],
  corner: ['Sharp corner', 'Góc nhọn'],
  smooth: ['Smooth', 'Trơn'],
  symmetric: ['Even curve', 'Cong đều'],
  openPath: ['Open the path', 'Mở đường nét'],
  closePath: ['Close the path', 'Đóng đường nét'],
  done: ['Done', 'Xong'],
  pointsHint: [
    'Drag a point, or click the line to add one.',
    'Kéo một điểm, hoặc bấm lên nét để thêm.',
  ],
  penHint: ['Tap to add points; drag to curve.', 'Bấm để thêm điểm; kéo để uốn cong.'],
  finish: ['Finish', 'Kết thúc'],
  closeShape: ['Close shape', 'Khép hình'],
  takeBack: ['Remove last point', 'Bỏ điểm cuối'],
  pointTaken: ['Last point removed', 'Đã bỏ điểm cuối'],
  fillRule: ['Where it crosses itself', 'Chỗ nét tự cắt'],
  nonzero: ['Fill all of it', 'Tô kín'],
  evenodd: ['Leave holes', 'Chừa lỗ'],
  removed: ['The path had no points left and was removed.', 'Đường nét hết điểm nên đã bị xóa.'],
};

export const vectorFeature: Feature = {
  id: 'vector',
  messages: Object.fromEntries(
    Object.entries(EN_VI).map(([key, value]) => [`vector.${key}`, value]),
  ),
  css: CSS,
  tools,
  help: 'vector.pointsHelp',
  mount(app, stage) {
    mountDraw(app, stage);
    mountPoints(app, stage);
  },
  inspector,
  bar: (app) => penBar(app) ?? pointsBar(app),
  overlay(app, layer) {
    drawOverlay(app, layer);
    pointsOverlay(app, layer);
  },
  press: (app, press) => pressDraw(app, press) ?? pressPoints(app, press),
  keydown: (app, event) => drawKey(app, event) || pointsKey(app, event),
  open(app, key, at) {
    if (app.tool === 'pen') return true;
    if (app.node(key)?.type !== 'path') return false;
    if (app.shaping === key) {
      if (at) openPoint(app, at);
    } else {
      app.reveal(key);
      editPoints(app, key);
    }
    return true;
  },
};
