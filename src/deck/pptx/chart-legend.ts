/**
 * The legend of a horizontal bar chart with several series, drawn as shapes.
 * Applications disagree about the order a chart legend lists horizontal bars
 * in, so only drawn entries keep the order of the bars everywhere.
 */

import type { ChartObject } from '../types.js';
import { barStyle } from './chart.js';
import type { LegendPlan } from './chart-layout.js';
import { colorXml, type Palette } from './color.js';

import { shapeXml } from './shapes.js';
import { paragraphXml, type TextContext } from './text.js';

const KEY_SIDE = 10;

export function legendShapesXml(
  chart: ChartObject,
  legend: LegendPlan,
  origin: { x: number; y: number },
  objectId: string,
  context: TextContext & { palette: Palette },
  nextId: () => number,
): string {
  const names = chart.series.map((series) => series.name);
  const width = legend.box.w / legend.columns;
  const row = (legend.box.h - 8) / Math.ceil(names.length / legend.columns);
  const color = `<a:solidFill>${colorXml('muted', context.palette)}</a:solidFill>`;
  return names
    .map((name, i) => {
      const x = origin.x + legend.box.x + (i % legend.columns) * width;
      const y = origin.y + legend.box.y + 4 + Math.floor(i / legend.columns) * row;
      const key = shapeXml({
        identity: { nvId: nextId(), name: `${objectId} legend key ${i + 1}`, decorative: true },
        frame: { x: x + 4, y: y + (row - KEY_SIDE) / 2, w: KEY_SIDE, h: KEY_SIDE, rotation: 0 },
        preset: 'rect',
        ...barStyle(i, names.length, context.palette),
      });
      const paragraph = paragraphXml(
        name,
        { size: legend.size, bold: false, color, font: '+mn' },
        context,
        '<a:pPr algn="l"><a:buNone/></a:pPr>',
      );
      const text = shapeXml({
        identity: { nvId: nextId(), name: `${objectId} legend ${i + 1}` },
        frame: { x: x + 4 + KEY_SIDE + 6, y, w: width - KEY_SIDE - 12, h: row, rotation: 0 },
        preset: 'rect',
        fill: '<a:noFill/>',
        line: '',
        textBox: true,
        textBody: `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraph}</p:txBody>`,
      });
      return key + text;
    })
    .join('');
}
