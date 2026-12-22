/** Slide tree elements: text boxes, shapes, lines, pictures, tables, charts. */

import { type ResolvedTable, TABLE_TEXT } from '../geometry.js';
import { type Frame, toEmu } from '../stage.js';
import type { TableObject } from '../types.js';
import { colorXml, fillXml, lineXml } from './color.js';
import { paragraphXml, points, type TextContext } from './text.js';
import { esc, NS_C } from './xml.js';

export interface Identity {
  /** Unique on the slide, from 2. */
  nvId: number;
  name: string;
  alt?: string | undefined;
}

export function cNvPr({ nvId, name, alt }: Identity): string {
  const descr = alt === undefined ? '' : ` descr="${esc(alt)}"`;
  return `<p:cNvPr id="${nvId}" name="${esc(name)}"${descr}/>`;
}

export function xfrm(frame: Frame, tag = 'a:xfrm'): string {
  const rot = frame.rotation === 0 ? '' : ` rot="${Math.round(frame.rotation * 60000)}"`;
  return `<${tag}${rot}><a:off x="${toEmu(frame.x)}" y="${toEmu(frame.y)}"/><a:ext cx="${toEmu(frame.w)}" cy="${toEmu(frame.h)}"/></${tag}>`;
}

export const geometry = (preset: string): string =>
  `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>`;

export interface ShapeSpec {
  identity: Identity;
  frame: Frame;
  preset: string;
  fill: string;
  line: string;
  textBody?: string;
  textBox?: boolean;
  placeholder?: 'title';
}

export function shapeXml(spec: ShapeSpec): string {
  const ph = spec.placeholder === undefined ? '' : `<p:ph type="${spec.placeholder}"/>`;
  const box = spec.textBox && ph === '' ? ' txBox="1"' : '';
  return `<p:sp><p:nvSpPr>${cNvPr(spec.identity)}<p:cNvSpPr${box}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${xfrm(spec.frame)}${geometry(spec.preset)}${spec.fill}${spec.line}</p:spPr>${spec.textBody ?? ''}</p:sp>`;
}

/** A straight line across the middle of the frame; `line` carries its arrowhead. */
export function connectorXml(identity: Identity, frame: Frame, line: string): string {
  const flat = { ...frame, y: frame.y + frame.h / 2, h: 0 };
  return `<p:cxnSp><p:nvCxnSpPr>${cNvPr(identity)}<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${xfrm(flat)}${geometry('line')}${line}</p:spPr></p:cxnSp>`;
}

/** Fractions cut from each side, in thousandths of a percent. */
export interface Crop {
  l: number;
  t: number;
  r: number;
  b: number;
}

export function pictureXml(identity: Identity, frame: Frame, rId: string, crop?: Crop): string {
  const src =
    crop === undefined
      ? ''
      : `<a:srcRect l="${crop.l}" t="${crop.t}" r="${crop.r}" b="${crop.b}"/>`;
  return `<p:pic><p:nvPicPr>${cNvPr(identity)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/>${src}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(frame)}${geometry('rect')}</p:spPr></p:pic>`;
}

function graphicFrame(identity: Identity, frame: Frame, uri: string, graphic: string): string {
  return `<p:graphicFrame><p:nvGraphicFramePr>${cNvPr(identity)}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(frame, 'p:xfrm')}<a:graphic><a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic></p:graphicFrame>`;
}

export function chartFrameXml(identity: Identity, frame: Frame, rId: string): string {
  return graphicFrame(identity, frame, NS_C, `<c:chart xmlns:c="${NS_C}" r:id="${rId}"/>`);
}

export function tableXml(
  identity: Identity,
  frame: Frame,
  object: TableObject,
  table: ResolvedTable,
  context: TextContext,
): string {
  const widths = table.columnWidths.map((w) => toEmu(w));
  const heights = table.rowHeights.map((h) => toEmu(h));
  const edge = lineXml('border', 1, context.palette);
  const borders = ['lnL', 'lnR', 'lnT', 'lnB']
    .map((side) => edge.replaceAll('a:ln', `a:${side}`))
    .join('');
  const pad = toEmu(TABLE_TEXT.padding);
  const color = `<a:solidFill>${colorXml('text', context.palette)}</a:solidFill>`;
  const spacing = `<a:pPr><a:lnSpc><a:spcPts val="${points(table.fontSize * TABLE_TEXT.lineHeight)}"/></a:lnSpc></a:pPr>`;
  const rows = [object.columns, ...object.rows].map((row, r) => {
    const style = { size: table.fontSize, bold: r === 0, color, font: '+mn' as const };
    const cells = row.map(
      (value) =>
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml(String(value), style, context, spacing)}</a:txBody><a:tcPr marL="${pad}" marR="${pad}" marT="${pad}" marB="${pad}">${borders}${r === 0 ? fillXml('surface', context.palette) : '<a:noFill/>'}</a:tcPr></a:tc>`,
    );
    return `<a:tr h="${heights[r]}">${cells.join('')}</a:tr>`;
  });
  const grid = widths.map((w) => `<a:gridCol w="${w}"/>`).join('');
  const size = {
    ...frame,
    w: table.columnWidths.reduce((a, b) => a + b, 0),
    h: table.rowHeights.reduce((a, b) => a + b, 0),
  };
  return graphicFrame(
    identity,
    size,
    'http://schemas.openxmlformats.org/drawingml/2006/table',
    `<a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${grid}</a:tblGrid>${rows.join('')}</a:tbl>`,
  );
}
