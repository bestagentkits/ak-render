/**
 * A legend drawn as shapes, where the chart's own would not do: horizontal
 * bars, which applications list in different orders, shares after slice names,
 * and names that have to wrap or be shortened. The chart data keeps the names.
 */

import type { Frame } from '../stage.js';
import type { ChartObject } from '../types.js';
import { keyShapes } from './chart.js';
import type { LegendPlan } from './chart-layout.js';
import { type Palette, textColorXml } from './color.js';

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
  if (legend.spots !== undefined) {
    return spotShapesXml(chart, legend, origin, objectId, context, nextId);
  }
  const color = `<a:solidFill>${textColorXml('muted', context.palette)}</a:solidFill>`;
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

/** A line of a type size as the web deck steps it. */
const LINE = 1.15;

/** The web deck's entries: a key, the name, and the share at the right edge. */
function spotShapesXml(
  chart: ChartObject,
  legend: LegendPlan,
  origin: { x: number; y: number },
  objectId: string,
  context: TextContext & { palette: Palette },
  nextId: () => number,
): string {
  const color = `<a:solidFill>${textColorXml('muted', context.palette)}</a:solidFill>`;
  const { size } = legend;
  const words = (name: string, frame: Frame, value: string, align: 'l' | 'r') => {
    const paragraph = paragraphXml(
      value,
      { size, bold: align === 'r', color, font: '+mn' },
      context,
      `<a:pPr algn="${align}"><a:buNone/></a:pPr>`,
    );
    return shapeXml({
      identity: { nvId: nextId(), name },
      frame,
      preset: 'rect',
      fill: '<a:noFill/>',
      line: '',
      textBox: true,
      textBody: `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraph}</p:txBody>`,
    });
  };
  return (legend.spots ?? [])
    .map((entry, i) => {
      const x = origin.x + entry.x;
      const y = origin.y + entry.y;
      const key = keyShapes(chart, i, context.palette, { x, y }, (part) => ({
        nvId: nextId(),
        name: `${objectId} legend key ${i + 1}${part}`,
        decorative: true,
      }));
      const h = Math.max(1, entry.lines.length) * size * LINE;
      // Five characters and a percent sign, with room for a wider face.
      const share = size * 3.6;
      const end = origin.x + entry.end;
      const left = x + key.w + 6;
      const at = (from: number, width: number): Frame => ({
        x: from,
        y: y - h / 2,
        w: width,
        h,
        rotation: 0,
      });
      const name = entry.lines.join('\n');
      return (
        key.xml +
        words(`${objectId} legend ${i + 1}`, at(left, end - share - left), name, 'l') +
        words(`${objectId} share ${i + 1}`, at(end - share, share), entry.share, 'r')
      );
    })
    .join('');
}
