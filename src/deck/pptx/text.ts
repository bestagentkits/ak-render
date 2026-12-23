/** DrawingML text bodies from resolved text: editable runs, never outlines. */

import { isInlineSpans } from '../../inline-text.js';
import { LIST_INDENT, type ResolvedParagraph, type ResolvedText, TEXT_INSET } from '../geometry.js';
import { toEmu } from '../stage.js';
import type { ColorRole, RichText } from '../types.js';
import { colorXml, type Palette, textColorXml } from './color.js';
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
  /** Extra space between letters, in stage units. */
  tracking?: number;
  /** Shown in capitals; the text keeps its own case. */
  caps?: boolean;
}

/** How one paragraph differs from its box. Lengths are stage units. */
export interface ParagraphLook {
  size?: number;
  bold?: boolean;
  font?: '+mj' | '+mn';
  color?: ColorRole;
  /** Multiple of the size. */
  lineHeight?: number;
  tracking?: number;
  /** Space above the paragraph. */
  before?: number;
  caps?: boolean;
}

/** What a theme does to a text box beyond its resolved style. */
export interface TextLook {
  /** Replaces the usual top inset. */
  top?: number;
  anchorTop?: boolean;
  paragraph?: (index: number) => ParagraphLook;
  /** A top-level list numbered by the application, with its own spacing. */
  numbered?: { indent: number; before: (index: number) => number };
  /** The fill of a run in `role`, where the surface calls for another colour. */
  ink?: (role: ColorRole) => string | undefined;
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
  const spc = style.tracking === undefined ? '' : ` spc="${points(style.tracking)}"`;
  const cap = style.caps ? ' cap="all"' : '';
  return `<${tag} lang="${context.lang}" sz="${points(style.size)}"${bold}${italic}${underline}${cap}${spc} dirty="0">${style.color}<a:latin typeface="${family}"/>${click}</${tag}>`;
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
        .split(/\r\n|\r|\n/u)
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

/** The web deck sets a nested list item in by this many text sizes a level. */
const NEST_EM = 1.2;

function paragraphProps(
  paragraph: ResolvedParagraph,
  index: number,
  resolved: ResolvedText,
  palette: Palette,
  look: ParagraphLook,
  numbered: TextLook['numbered'],
): string {
  const size = look.size ?? resolved.fontSize;
  const spacing = `<a:lnSpc><a:spcPts val="${points(size * (look.lineHeight ?? resolved.lineHeight))}"/></a:lnSpc>`;
  const align = ALIGN[resolved.align];
  // A capped line is kept short where its alignment puts it, as on the web.
  const spare = paragraph.spare ?? 0;
  const before = { left: 0, center: spare / 2, right: spare }[resolved.align];
  const marR = spare > before ? ` marR="${toEmu(spare - before)}"` : '';
  const above = (units: number) => `<a:spcBef><a:spcPts val="${points(units)}"/></a:spcBef>`;
  if (paragraph.level === undefined) {
    return `<a:pPr marL="${toEmu(before)}" indent="0"${marR} algn="${align}">${spacing}${above(look.before ?? 0)}<a:buNone/></a:pPr>`;
  }
  if (numbered !== undefined) {
    const indent = toEmu(numbered.indent);
    const nest = toEmu(paragraph.level * NEST_EM * size);
    return `<a:pPr marL="${indent + nest + toEmu(before)}" indent="${-indent}"${marR} algn="${align}">${spacing}${above(numbered.before(index))}<a:buClr>${textColorXml('accent', palette)}</a:buClr><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPlain"/></a:pPr>`;
  }
  const step = LIST_INDENT * size;
  const gap = above(index > 0 ? size * 0.4 : 0);
  return `<a:pPr marL="${toEmu((paragraph.level + 1) * step + before)}" lvl="${paragraph.level}" indent="${-toEmu(step)}"${marR} algn="${align}">${spacing}${gap}<a:buClr>${colorXml('accent', palette)}</a:buClr><a:buSzPct val="80000"/><a:buFont typeface="Arial"/><a:buChar char="■"/></a:pPr>`;
}

export function textBodyXml(
  resolved: ResolvedText,
  context: TextContext,
  look: TextLook = {},
): string {
  const fill = (role: ColorRole) =>
    look.ink?.(role) ?? `<a:solidFill>${textColorXml(role, context.palette)}</a:solidFill>`;
  const style: RunStyle = {
    size: resolved.fontSize,
    bold: resolved.weight === 700,
    color: fill(resolved.color),
    font: resolved.font.family === context.headingFamily ? '+mj' : '+mn',
  };
  const x = toEmu(TEXT_INSET.x);
  const y = toEmu(TEXT_INSET.y);
  const top = toEmu(look.top ?? TEXT_INSET.y);
  const anchor = look.anchorTop ? 't' : ANCHOR[resolved.valign];
  const body = `<a:bodyPr wrap="square" lIns="${x}" tIns="${top}" rIns="${x}" bIns="${y}" anchor="${anchor}" rtlCol="0"><a:noAutofit/></a:bodyPr>`;
  const paragraphs = resolved.paragraphs.map((p, i) => {
    // List items keep the list style; themed looks are for plain paragraphs.
    const own = p.level === undefined ? (look.paragraph?.(i) ?? {}) : {};
    // Sub-items are muted, as on the web.
    const role = own.color ?? ((p.level ?? 0) > 0 ? 'muted' : undefined);
    const run: RunStyle = {
      size: own.size ?? style.size,
      bold: own.bold ?? style.bold,
      color: role === undefined ? style.color : fill(role),
      font: own.font ?? style.font,
      ...(own.tracking === undefined ? {} : { tracking: own.tracking }),
      ...(own.caps ? { caps: true } : {}),
    };
    const props = paragraphProps(p, i, resolved, context.palette, own, look.numbered);
    return paragraphXml(p.text, run, context, props);
  });
  return `<p:txBody>${body}<a:lstStyle/>${paragraphs.join('')}</p:txBody>`;
}
