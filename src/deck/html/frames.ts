/**
 * A pinned design frame on a slide: the drawing fitted into its object box,
 * with its caption and links under it. The stylesheet lets the browser size the
 * drawing in what they leave, so nothing of it is ever cropped, and it needs no
 * script.
 */

import { mergeFontFaces, resolveCanvasFrame } from '../../blocks/canvas/drawing.js';
import { CANVAS_FRAME_CSS } from '../../blocks/canvas/styles.js';
import { DEFAULT_URL_SCHEMES } from '../../registry/prop-schema.js';
import { escapeAttribute, escapeText, escapeUrl, renderAttributes } from '../../render/escape.js';
import type { Box } from '../stage.js';
import { advance } from './face-widths.js';
import { LABEL_FLOOR } from './type-floor.js';

export const isFrameBlock = (block: Record<string, unknown>): boolean =>
  block.type === 'canvas-frame';

export interface SlideFrame {
  markup: string;
  /** Width of the drawing for each unit of its height. */
  ratio: number;
  /** Height the caption and the links take under the drawing, in stage units. */
  below: number;
  /** Size of the drawing as it lands in the box, in stage units. */
  drawn: { w: number; h: number };
  /** Width the drawing, its caption and its links take together. */
  content: number;
  /** The smallest text of the drawing, when the box draws it too small to read. */
  small?: SmallText;
}

export interface SmallText {
  /** Its size on the slide, in stage units. */
  size: number;
  /** The smallest size in the design that would be readable in this box. */
  atLeast: number;
  /** The box that would draw it readably. */
  needs: { w: number; h: number };
}

/** What must be left for the drawing before its caption and links crowd it out. */
export const LEAST_DRAWING = 96;

const SIZE = 16;
const CAPTION_LINE = 22;
const LINK_LINE = 24;
const LINK_GAP = 24;
const MARGIN = 8;

function wide(text: string): number {
  let width = 0;
  for (const char of text) width += advance(char, false, 'high');
  return (width * SIZE) / 1000;
}

function rowsOfLinks(labels: readonly string[], width: number): number {
  let rows = 0;
  let used = 0;
  for (const label of labels) {
    const own = wide(label);
    if (rows > 0 && used + LINK_GAP + own <= width) used += LINK_GAP + own;
    else {
      rows += Math.max(1, Math.ceil(own / width));
      used = own;
    }
  }
  return rows;
}

const safe = (href: string): boolean => {
  const scheme = /^\s*([a-z][a-z0-9+.-]*):/iu.exec(href)?.[1]?.toLowerCase();
  return scheme === undefined || (DEFAULT_URL_SCHEMES as readonly string[]).includes(scheme);
};

/** The smallest size any text layer of a drawing is set in, in the frame's pixels. */
function smallestText(body: string): number {
  const sizes = body.matchAll(/<text class="ak-text" [^>]*?font-size="([0-9.]+)"/gu);
  return Math.min(...[...sizes].map((match) => Number(match[1])));
}

/**
 * `ids` starts every id of the drawing and differs between objects. The font
 * faces the drawing needs are added to `faces`.
 */
export function slideFrame(
  block: Record<string, unknown>,
  assets: unknown,
  box: Box,
  ids: string,
  faces: Map<string, string>,
): SlideFrame {
  const placed = resolveCanvasFrame(block, assets, box, ids);
  mergeFontFaces(faces, placed.faces);
  const words = placed.text.map((entry) => `<li>${escapeText(entry.text)}</li>`);
  const links = placed.text.flatMap((entry) => entry.links ?? []).filter((l) => safe(l.href));
  const caption = typeof block.caption === 'string' ? block.caption : '';
  const labels = links.map((link) => link.text);
  const belowAt = (width: number): number =>
    (caption === '' ? 0 : MARGIN + Math.max(1, Math.ceil(wide(caption) / width)) * CAPTION_LINE) +
    (labels.length === 0 ? 0 : MARGIN + rowsOfLinks(labels, width) * LINK_LINE);
  const below = belowAt(box.w);
  const ratio = Math.round((placed.width / placed.height) * 10_000) / 10_000;
  const height = Math.max(0, Math.min(box.w / ratio, box.h - below));
  const drawn = { w: height * ratio, h: height };
  const natural = { w: placed.width / placed.scale, h: placed.height / placed.scale };
  const smallest = smallestText(placed.body);
  const size = (smallest * drawn.w) / natural.w;
  let small: SmallText | undefined;
  if (size < LABEL_FLOOR - 0.01) {
    const scale = LABEL_FLOOR / smallest;
    const w = Math.ceil(natural.w * scale);
    small = {
      size,
      atLeast: Math.ceil((LABEL_FLOOR * natural.w) / drawn.w),
      needs: { w, h: Math.ceil(natural.h * scale + belowAt(w)) },
    };
  }
  const row = labels.reduce((sum, label) => sum + wide(label) + LINK_GAP, -LINK_GAP);
  const under = Math.max(caption === '' ? 0 : wide(caption), labels.length === 0 ? 0 : row);
  const content = Math.ceil(Math.max(drawn.w, Math.min(box.w, under + 1)));
  const svg = renderAttributes({
    class: 'ak-canvas-art',
    role: 'img',
    'aria-label': placed.alt,
    viewBox: placed.viewBox,
    width: String(placed.width),
    height: String(placed.height),
  });
  const listed = links.map(
    ({ text, href }) =>
      `<li><a href="${escapeAttribute(escapeUrl(href))}" rel="noreferrer noopener">${escapeText(text)}</a></li>`,
  );
  return {
    markup: [
      '<figure class="ak-block ak-canvas">',
      `<div class="ak-canvas-box"><svg${svg}>${placed.body}</svg></div>`,
      words.length ? `<ul class="ak-sr">${words.join('')}</ul>` : '',
      listed.length ? `<ul class="ak-canvas-links">${listed.join('')}</ul>` : '',
      caption === '' ? '' : `<figcaption>${escapeText(caption)}</figcaption>`,
      '</figure>',
    ].join(''),
    ratio,
    below,
    drawn,
    content,
    ...(small === undefined ? {} : { small }),
  };
}

/**
 * The rules that size one drawing: as tall as its box's width makes it, less
 * where the caption and links need the room, so they stay next to it. Where the
 * slide puts the object on a panel, the panel is only as large as what it holds:
 * centred across its box, and from its top like the panel of any block.
 */
export function frameArtRule(id: string, frame: SlideFrame, box: Box): string {
  const px = (value: number): number => Math.round(value * 100) / 100;
  const art = `${id} .ak-canvas-box{flex-basis:${px(box.w / frame.ratio)}px}${id} .ak-canvas-art{width:min(100cqw,calc(100cqh * ${frame.ratio}));height:auto}`;
  const w = Math.min(box.w, frame.content);
  const h = Math.min(box.h, frame.drawn.h + frame.below);
  if (box.w - w < 1 && box.h - h < 1) return art;
  return `${art}@media ${WIDE}{.ak-frame:not(.ak-bg-background) ${id}{width:${px(w)}px;height:${px(h)}px!important;margin-left:${px((box.w - w) / 2)}px}}`;
}

/** Where a slide keeps its stage, rather than reflowing as a column. */
const WIDE = 'screen and (min-width:600.02px),print';

const BOX = '.ak-frame .ak-obj-block.ak-has-frame';

/** Added once to a deck that shows a frame. */
export const DECK_FRAME_CSS = `${CANVAS_FRAME_CSS}
.ak-obj .ak-canvas{margin:0}
.ak-obj .ak-canvas-art{max-height:none;direction:ltr}
.ak-obj .ak-canvas figcaption{font-size:${SIZE}px;line-height:${CAPTION_LINE}px;margin-top:${MARGIN}px}
.ak-obj .ak-canvas-links{margin:${MARGIN}px 0 0;gap:0 ${LINK_GAP}px;font-size:${SIZE}px;line-height:${LINK_LINE}px}
@media ${WIDE}{
${BOX}{height:var(--ak-h)!important}
${BOX} :is(.ak-widget,.ak-widget>.ak-canvas){height:100%}
.ak-obj .ak-canvas{display:flex;flex-direction:column;justify-content:center}
.ak-obj .ak-canvas>:is(figcaption,.ak-canvas-links){flex:none}
.ak-canvas-box{flex:0 1 auto;min-height:0;display:grid;place-items:center;container-type:size}
}
@media (forced-colors:active){.ak-stage .ak-canvas-art{forced-color-adjust:none}}`;
