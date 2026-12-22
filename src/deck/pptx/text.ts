/** DrawingML text bodies from resolved text: editable runs, never outlines. */

import { isInlineSpans } from '../../inline-text.js';
import { LIST_INDENT, type ResolvedParagraph, type ResolvedText, TEXT_INSET } from '../geometry.js';
import { toEmu } from '../stage.js';
import type { RichText } from '../types.js';
import { colorXml, type Palette } from './color.js';
import { esc } from './xml.js';

export interface Link {
  rId: string;
  /** A jump to another slide of this deck. */
  jump: boolean;
}

export interface TextContext {
  palette: Palette;
  lang: string;
  headingFamily: string;
  monoFamily: string;
  /** Relationship for a link, or `undefined` when PowerPoint cannot express it. */
  link: (href: string) => Link | undefined;
}

/** Hundredths of a point from stage units. */
export const points = (units: number): number => Math.round(units * 75);

export interface RunStyle {
  size: number;
  bold: boolean;
  color: string;
  font: '+mj' | '+mn';
}

function runProps(
  tag: 'a:rPr' | 'a:endParaRPr',
  style: RunStyle,
  context: TextContext,
  marks: readonly string[] = [],
  link?: Link,
): string {
  const bold = style.bold || marks.includes('strong') ? ' b="1"' : ' b="0"';
  const italic = marks.includes('em') ? ' i="1"' : '';
  const family = marks.includes('code') ? esc(context.monoFamily) : `${style.font}-lt`;
  const jump = link?.jump ? ' action="ppaction://hlinksldjump"' : '';
  const click = link === undefined ? '' : `<a:hlinkClick r:id="${link.rId}"${jump}/>`;
  const underline = link === undefined ? '' : ' u="sng"';
  return `<${tag} lang="${context.lang}" sz="${points(style.size)}"${bold}${italic}${underline} dirty="0">${style.color}<a:latin typeface="${family}"/>${click}</${tag}>`;
}

/** The runs of one paragraph; a newline becomes a line break. */
export function runsXml(text: RichText, style: RunStyle, context: TextContext): string {
  const spans = isInlineSpans(text) ? text : [{ text: String(text) }];
  return spans
    .map((span) => {
      const link = span.href === undefined ? undefined : context.link(span.href);
      const props = runProps('a:rPr', style, context, span.marks, link);
      return span.text
        .normalize('NFC')
        .split('\n')
        .map((line) => (line === '' ? '' : `<a:r>${props}<a:t>${esc(line)}</a:t></a:r>`))
        .join(`<a:br>${props}</a:br>`);
    })
    .join('');
}

const RIGHT_TO_LEFT =
  /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}\u200F]/u;

/** The direction of a paragraph is that of its first letter. */
export function isRightToLeft(text: string): boolean {
  const first = /[\p{L}\u200E\u200F]/u.exec(text)?.[0];
  return first !== undefined && RIGHT_TO_LEFT.test(first);
}

export function paragraphXml(
  text: RichText,
  style: RunStyle,
  context: TextContext,
  pPr: string,
): string {
  const plain = isInlineSpans(text) ? text.map((s) => s.text).join('') : String(text);
  // A right-to-left paragraph starts at the right edge.
  const props = isRightToLeft(plain)
    ? pPr.replace('<a:pPr', '<a:pPr rtl="1"').replace('algn="l"', 'algn="r"')
    : pPr;
  return `<a:p>${props}${runsXml(text, style, context)}${runProps('a:endParaRPr', style, context)}</a:p>`;
}

const ALIGN = { left: 'l', center: 'ctr', right: 'r' } as const;
const ANCHOR = { top: 't', middle: 'ctr', bottom: 'b' } as const;

function paragraphProps(
  paragraph: ResolvedParagraph,
  index: number,
  resolved: ResolvedText,
  palette: Palette,
): string {
  const size = resolved.fontSize;
  const spacing = `<a:lnSpc><a:spcPts val="${points(size * resolved.lineHeight)}"/></a:lnSpc>`;
  const align = ALIGN[resolved.align];
  if (paragraph.level === undefined) {
    return `<a:pPr marL="0" indent="0" algn="${align}">${spacing}<a:spcBef><a:spcPts val="0"/></a:spcBef><a:buNone/></a:pPr>`;
  }
  const step = LIST_INDENT * size;
  const before = index > 0 ? points(size * 0.4) : 0;
  return `<a:pPr marL="${toEmu((paragraph.level + 1) * step)}" lvl="${paragraph.level}" indent="${-toEmu(step)}" algn="${align}">${spacing}<a:spcBef><a:spcPts val="${before}"/></a:spcBef><a:buClr>${colorXml('accent', palette)}</a:buClr><a:buSzPct val="80000"/><a:buFont typeface="Arial"/><a:buChar char="■"/></a:pPr>`;
}

/** `top` replaces the usual top inset, in stage units. */
export function textBodyXml(
  resolved: ResolvedText,
  context: TextContext,
  top: number = TEXT_INSET.y,
): string {
  const style: RunStyle = {
    size: resolved.fontSize,
    bold: resolved.weight === 700,
    color: `<a:solidFill>${colorXml(resolved.color, context.palette)}</a:solidFill>`,
    font: resolved.font.family === context.headingFamily ? '+mj' : '+mn',
  };
  const x = toEmu(TEXT_INSET.x);
  const y = toEmu(TEXT_INSET.y);
  const body = `<a:bodyPr wrap="square" lIns="${x}" tIns="${toEmu(top)}" rIns="${x}" bIns="${y}" anchor="${ANCHOR[resolved.valign]}" rtlCol="0"><a:noAutofit/></a:bodyPr>`;
  // Sub-items are muted, as on the web.
  const muted = `<a:solidFill>${colorXml('muted', context.palette)}</a:solidFill>`;
  const paragraphs = resolved.paragraphs.map((p, i) =>
    paragraphXml(
      p.text,
      (p.level ?? 0) > 0 ? { ...style, color: muted } : style,
      context,
      paragraphProps(p, i, resolved, context.palette),
    ),
  );
  return `<p:txBody>${body}<a:lstStyle/>${paragraphs.join('')}</p:txBody>`;
}
