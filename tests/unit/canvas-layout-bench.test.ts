/**
 * Timing at three document sizes. Skipped unless CANVAS_LAYOUT_BENCH is set;
 * it then writes docs/artifacts/canvas-layout/timing.json. Numbers depend on
 * the machine and its load, which the file records.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  detachCommands,
  hitTest,
  resizeCommands,
  resolveLayout,
} from '../../src/canvas/layout/index.js';
import { validateDesign } from '../../src/design/validate.js';
import { design, fakeMeasure, type Spec } from './canvas-layout-support.js';

const PER_CARD = 10;

/**
 * `size` layers: artboards of about `perBoard` holding cards of a title, a row of
 * chips and a wrapped body, and on the first artboard one layer out of the flow.
 * `lock` names the layer whose geometry is locked.
 */
function sized(size: number, perBoard = 500, lock?: string) {
  const cards = (board: number, count: number): Spec[] =>
    Array.from({ length: count }, (_, c) => {
      const id = `b${board}c${c}`;
      return {
        id,
        layout: { mode: 'column', gap: 4, padding: 8, align: 'stretch' },
        layoutItem: { height: 'hug' },
        width: 240,
        kids: [
          {
            id: `${id}t`,
            type: 'text',
            text: 'Thẻ sản phẩm mới',
            layoutItem: { height: 'hug' },
          },
          {
            id: `${id}r`,
            layout: { mode: 'row', gap: 4, wrap: true },
            layoutItem: { height: 'hug' },
            kids: Array.from({ length: 6 }, (_, i) => ({ id: `${id}r${i}`, width: 30 + i * 9 })),
          },
          { id: `${id}p`, type: 'text', text: 'mô tả '.repeat(20), layoutItem: { height: 'hug' } },
        ],
      };
    });
  const boards = Math.ceil(size / perBoard);
  const each = Math.floor((size - boards) / boards / PER_CARD);
  const doc = design(
    ...Array.from({ length: boards }, (_, b) => ({
      id: `b${b}`,
      type: 'artboard',
      x: b * 1100,
      width: 1000,
      height: 800,
      layout: { mode: 'row', gap: 16, padding: 16, wrap: true },
      layoutItem: { height: 'hug' },
      kids: [
        ...cards(b, each),
        ...(b === 0 ? [{ id: 'abs', width: 20, height: 20, layoutItem: { absolute: true } }] : []),
      ],
    })),
  );
  if (lock) {
    const node = doc.nodes[lock];
    if (!node) throw new Error(`no ${lock}`);
    node.locks = { geometry: true };
  }
  return doc;
}

/** The first chip of the last card of an artboard. */
const farChip = (size: number, perBoard: number, board: number) => {
  const boards = Math.ceil(size / perBoard);
  const each = Math.floor((size - boards) / boards / PER_CARD);
  return `b${board}c${each - 1}r0`;
};

/** Drag-frame edits on the first artboard, with and without a geometry lock. */
function lockedRows() {
  const rows = [];
  for (const size of [1000, 5000, 20000])
    for (const perBoard of [500, size]) {
      if (perBoard === 500 && size === 500) continue;
      for (const lock of ['none', 'other artboard', 'same artboard'] as const) {
        const boards = Math.ceil(size / perBoard);
        if (lock === 'other artboard' && boards < 2) continue;
        const locked =
          lock === 'none' ? undefined : farChip(size, perBoard, lock === 'same artboard' ? 0 : 1);
        const doc = sized(size, perBoard, locked);
        const layout = resolveLayout(doc, fakeMeasure);
        const edit = (id: string, to: object) => {
          const result = resizeCommands(doc, layout, id, to, fakeMeasure);
          if (!result.ok && result.diagnostics[0]?.code !== 'LAYOUT_LOCKED')
            throw new Error(JSON.stringify(result.diagnostics));
        };
        edit('abs', { x: 9, y: 9 });
        rows.push({
          layers: layout.nodes.size,
          artboardLayers: Math.round(layout.nodes.size / boards),
          lock,
          moveAbsoluteMs: median(() => edit('abs', { x: 30, y: 30 })),
          resizeChipMs: median(() => edit('b0c0r0', { width: 44 })),
        });
      }
    }
  return rows;
}

function median(run: () => unknown): number {
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  return Math.round((times.sort((a, b) => a - b)[2] as number) * 10) / 10;
}

describe.skipIf(!process.env.CANVAS_LAYOUT_BENCH)('layout timing', () => {
  it('records resolve and edit times', { timeout: 600_000 }, () => {
    const load = () => loadavg().map((v) => Math.round(v * 10) / 10);
    const before = load();
    const rows = [1000, 5000, 20000].map((size) => {
      const doc = sized(size);
      expect(validateDesign(doc)).toEqual([]);
      const layout = resolveLayout(doc, fakeMeasure);
      expect(layout.diagnostics).toEqual([]);
      return {
        layers: layout.nodes.size,
        resolveMs: median(() => resolveLayout(doc, fakeMeasure)),
        hitTestMs: median(() => hitTest(layout, { x: 30, y: 30 })),
        resizeArtboardMs: median(() =>
          resizeCommands(doc, layout, 'b0', { width: 900 }, fakeMeasure),
        ),
        detachCommandsMs: median(() => detachCommands(doc, 'b0c0', fakeMeasure)),
      };
    });
    const locked = lockedRows();
    console.table(locked);
    const out = new URL('../../docs/artifacts/canvas-layout/', import.meta.url);
    mkdirSync(out, { recursive: true });
    writeFileSync(
      new URL('timing.json', out),
      `${JSON.stringify(
        {
          note: 'Median of 5 in Node with a fake text measure, on a shared host under load.',
          node: process.version,
          cores: availableParallelism(),
          loadAverage: { start: before, end: load() },
          rows,
          locked,
        },
        null,
        2,
      )}\n`,
    );
    console.table(rows);
  });
});
