/**
 * A pinned design frame on a slide: the drawing fitted into its object box,
 * with its caption and links under it. The stylesheet lets the browser size the
 * drawing in what they leave, so nothing of it is ever cropped, and it needs no
 * script.
 */

import { CANVAS_FRAME_CSS } from '../../blocks/canvas/styles.js';
import { mergeFontFaces } from '../../canvas/bridge/font-faces.js';
import { resolveCanvasFrame } from '../../canvas/bridge/resolve.js';
import { DEFAULT_URL_SCHEMES } from '../../registry/prop-schema.js';
import { escapeAttribute, escapeText, escapeUrl, renderAttributes } from '../../render/escape.js';
import type { Box } from '../stage.js';
import { advance } from './face-widths.js';

export const isFrameBlock = (block: Record<string, unknown>): boolean =>
  block.type === 'canvas-frame';

export interface SlideFrame {
  markup: string;
  /** Width of the drawing for each unit of its height. */
  ratio: number;
  /** Height the caption and the links take under the drawing, in stage units. */
  below: number;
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
  const below =
    (caption === '' ? 0 : MARGIN + Math.max(1, Math.ceil(wide(caption) / box.w)) * CAPTION_LINE) +
    (links.length === 0
      ? 0
      : MARGIN +
        rowsOfLinks(
          links.map((link) => link.text),
          box.w,
        ) *
          LINK_LINE);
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
    ratio: Math.round((placed.width / placed.height) * 10_000) / 10_000,
    below,
  };
}

/**
 * The rules that size one drawing: as tall as its box's width makes it, less
 * where the caption and links need the room, so they stay next to it.
 */
export const frameArtRule = (id: string, ratio: number, width: number): string =>
  `${id} .ak-canvas-box{flex-basis:${Math.round((width / ratio) * 100) / 100}px}${id} .ak-canvas-art{width:min(100cqw,calc(100cqh * ${ratio}));height:auto}`;

const BOX = '.ak-frame .ak-obj-block.ak-has-frame';

/** Added once to a deck that shows a frame. */
export const DECK_FRAME_CSS = `${CANVAS_FRAME_CSS}
.ak-obj .ak-canvas{margin:0}
.ak-obj .ak-canvas-art{max-height:none}
.ak-obj .ak-canvas figcaption{font-size:${SIZE}px;line-height:${CAPTION_LINE}px;margin-top:${MARGIN}px}
.ak-obj .ak-canvas-links{margin:${MARGIN}px 0 0;gap:0 ${LINK_GAP}px;font-size:${SIZE}px;line-height:${LINK_LINE}px}
@media screen and (min-width:600.02px),print{
${BOX}{height:var(--ak-h)!important}
${BOX} :is(.ak-widget,.ak-widget>.ak-canvas){height:100%}
.ak-obj .ak-canvas{display:flex;flex-direction:column;justify-content:center}
.ak-obj .ak-canvas>:is(figcaption,.ak-canvas-links){flex:none}
.ak-canvas-box{flex:0 1 auto;min-height:0;display:grid;place-items:center;container-type:size}
}
@media (forced-colors:active){.ak-stage .ak-canvas-art{forced-color-adjust:none}}`;
