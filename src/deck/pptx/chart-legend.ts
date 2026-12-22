/**
 * A legend drawn as shapes, where the chart's own would not do: horizontal
 * bars, which applications list in different orders, shares after slice names,
 * and names that have to wrap or be shortened. The chart data keeps the names.
 */

import type { ChartObject } from '../types.js';
import { keyShapes } from './chart.js';
import type { LegendPlan } from './chart-layout.js';
import { colorXml, type Palette } from './color.js';

import { shapeXml } from './shapes.js';
import { paragraphXml, type TextContext } from './text.js';

export function legendShapesXml(
  chart: ChartObject,
  legend: LegendPlan,
  origin: { x: number; y: number },
  objectId: string,
  context: TextContext & { palette: Palette },
  nextId: () => number,
): string {
  const entries = legend.drawn ?? [];
  const width = legend.box.w / legend.columns;
  // Each row is as tall as its longest entry.
  const tall: number[] = [];
  entries.forEach((entry, i) => {
    const row = Math.floor(i / legend.columns);
    tall[row] = Math.max(tall[row] ?? 1, entry.lines.length);
  });
  const unit =
    (legend.box.h - 8) /
    Math.max(
      1,
      tall.reduce((sum, lines) => sum + lines, 0),
    );
  const color = `<a:solidFill>${colorXml('muted', context.palette)}</a:solidFill>`;
  return entries
    .map((entry, i) => {
      const row = Math.floor(i / legend.columns);
      const above = tall.slice(0, row).reduce((sum, lines) => sum + lines, 0);
      const x = origin.x + legend.box.x + (i % legend.columns) * width;
      const y = origin.y + legend.box.y + 4 + above * unit;
      const h = (tall[row] ?? 1) * unit;
      const key = keyShapes(chart, i, context.palette, { x: x + 4, y: y + h / 2 }, (part) => ({
        nvId: nextId(),
        name: `${objectId} legend key ${i + 1}${part}`,
        decorative: true,
      }));
      const paragraph = paragraphXml(
        entry.lines.join('\n'),
        { size: legend.size, bold: false, color, font: '+mn' },
        context,
        '<a:pPr algn="l"><a:buNone/></a:pPr>',
      );
      const text = shapeXml({
        identity: { nvId: nextId(), name: `${objectId} legend ${i + 1}` },
        frame: { x: x + 4 + key.w + 6, y, w: width - key.w - 12, h, rotation: 0 },
        preset: 'rect',
        fill: '<a:noFill/>',
        line: '',
        textBox: true,
        textBody: `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraph}</p:txBody>`,
      });
      return key.xml + text;
    })
    .join('');
}
