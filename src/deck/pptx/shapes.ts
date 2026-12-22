/** Slide tree elements: text boxes, shapes, lines, pictures, tables, charts. */

import { type ResolvedTable, TABLE_TEXT } from '../geometry.js';
import { type Frame, toEmu } from '../stage.js';
import type { TableObject } from '../types.js';
import { colorXml, lineXml } from './color.js';
import { paragraphXml, points, type TextContext } from './text.js';
import { esc, NS_C } from './xml.js';

export interface Identity {
  /** Unique on the slide, from 2. */
  nvId: number;
  name: string;
  alt?: string | undefined;
  /** Ornament that assistive technology skips. */
  decorative?: boolean;
}

const DECORATIVE =
  '<a:extLst><a:ext uri="{C183D7F6-B498-43B3-948B-1728B52AA6E4}"><adec:decorative xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative" val="1"/></a:ext></a:extLst>';

export function cNvPr({ nvId, name, alt, decorative }: Identity): string {
  const descr = alt === undefined ? '' : ` descr="${esc(alt)}"`;
  const open = `<p:cNvPr id="${nvId}" name="${esc(name)}"${descr}`;
  return decorative ? `${open}>${DECORATIVE}</p:cNvPr>` : `${open}/>`;
}

export function xfrm(frame: Frame, tag = 'a:xfrm', flip = ''): string {
  const rot = frame.rotation === 0 ? '' : ` rot="${Math.round(frame.rotation * 60000)}"`;
  return `<${tag}${rot}${flip}><a:off x="${toEmu(frame.x)}" y="${toEmu(frame.y)}"/><a:ext cx="${toEmu(frame.w)}" cy="${toEmu(frame.h)}"/></${tag}>`;
}

export const geometry = (preset: string, adjust?: number): string =>
  `<a:prstGeom prst="${preset}"><a:avLst>${adjust === undefined ? '' : `<a:gd name="adj" fmla="val ${adjust}"/>`}</a:avLst></a:prstGeom>`;

export interface ShapeSpec {
  identity: Identity;
  frame: Frame;
  preset: string;
  adjust?: number;
  fill: string;
  line: string;
  textBody?: string;
  textBox?: boolean;
  placeholder?: 'title';
}

export function shapeXml(spec: ShapeSpec): string {
  const ph = spec.placeholder === undefined ? '' : `<p:ph type="${spec.placeholder}"/>`;
  const box = spec.textBox && ph === '' ? ' txBox="1"' : '';
  return `<p:sp><p:nvSpPr>${cNvPr(spec.identity)}<p:cNvSpPr${box}/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr>${xfrm(spec.frame)}${geometry(spec.preset, spec.adjust)}${spec.fill}${spec.line}</p:spPr>${spec.textBody ?? ''}</p:sp>`;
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

export function pictureXml(
  identity: Identity,
  frame: Frame,
  rId: string,
  crop?: Crop,
  flip = '',
): string {
  const src =
    crop === undefined
      ? ''
      : `<a:srcRect l="${crop.l}" t="${crop.t}" r="${crop.r}" b="${crop.b}"/>`;
  return `<p:pic><p:nvPicPr>${cNvPr(identity)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rId}"/>${src}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(frame, 'a:xfrm', flip)}${geometry('rect')}</p:spPr></p:pic>`;
}

function graphicFrame(identity: Identity, frame: Frame, uri: string, graphic: string): string {
  return `<p:graphicFrame><p:nvGraphicFramePr>${cNvPr(identity)}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>${xfrm(frame, 'p:xfrm')}<a:graphic><a:graphicData uri="${uri}">${graphic}</a:graphicData></a:graphic></p:graphicFrame>`;
}

export function chartFrameXml(identity: Identity, frame: Frame, rId: string): string {
  return graphicFrame(identity, frame, NS_C, `<c:chart xmlns:c="${NS_C}" r:id="${rId}"/>`);
}

/** A column of figures is right aligned, as on the web. */
const NUMERIC = /^[-+−]?[$€£]?\d[\d.,]*\s?(?:%|[A-Za-z]{1,3})?$/u;

export function tableXml(
  identity: Identity,
  frame: Frame,
  object: TableObject,
  table: ResolvedTable,
  context: TextContext,
): string {
  const widths = table.columnWidths.map((w) => toEmu(w));
  const heights = table.rowHeights.map((h) => toEmu(h));
  // Horizontal rules only, as the web deck draws them.
  const side = (name: string, line: string) => line.replaceAll('a:ln', `a:${name}`);
  const none = lineXml('none', 0, context.palette);
  const rule = lineXml('border', 1, context.palette);
  const headRule = lineXml('text', 2, context.palette);
  const pad = toEmu(TABLE_TEXT.padding);
  const color = (role: 'text' | 'muted') =>
    `<a:solidFill>${colorXml(role, context.palette)}</a:solidFill>`;
  const numeric = object.columns.map((_, c) =>
    object.rows.every((row) => NUMERIC.test(String(row[c] ?? '').trim())),
  );
  const line = `<a:lnSpc><a:spcPts val="${points(table.fontSize * TABLE_TEXT.lineHeight)}"/></a:lnSpc>`;
  const rows = [object.columns, ...object.rows].map((row, r) => {
    const head = r === 0;
    const top = r === 1 ? headRule : head ? none : rule;
    const borders = `${side('lnL', none)}${side('lnR', none)}${side('lnT', top)}${side('lnB', head ? headRule : rule)}`;
    const cells = row.map((value, c) => {
      const style = {
        size: table.fontSize,
        bold: head || c === 0,
        color: color(head ? 'muted' : 'text'),
        font: '+mn' as const,
      };
      const pPr = `<a:pPr algn="${numeric[c] ? 'r' : 'l'}">${line}</a:pPr>`;
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paragraphXml(String(value), style, context, pPr)}</a:txBody><a:tcPr marL="${pad}" marR="${pad}" marT="${pad}" marB="${pad}" anchor="ctr">${borders}<a:noFill/></a:tcPr></a:tc>`;
    });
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
