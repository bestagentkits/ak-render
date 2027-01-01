/**
 * One deck object to markup and geometry rules. Geometry comes only from the
 * resolved deck; the policy forbids inline styles, so every frame is a rule in
 * the document stylesheet.
 */

import { type InlineSpan, inlinePlainText } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import { DEFAULT_URL_SCHEMES } from '../../registry/prop-schema.js';
import type { Chrome } from '../../render/chrome-strings.js';
import { escapeAttribute, escapeText, inlineHtml } from '../../render/escape.js';
import {
  assetReferenceId,
  type EmbeddedAsset,
  embeddedDataUri,
} from '../../spec/embedded-assets.js';
import { isRightToLeft } from '../direction.js';
import { type ResolvedObject, type ResolvedText, startsAtEdge } from '../geometry.js';
import { afterFigures, numericColumns } from '../numeric-columns.js';
import type { ShapeObject, TableObject } from '../types.js';
import { type ChartIssues, slideChart } from './charts.js';
import { SPARSE_TYPES } from './fit.js';
import { isFrameBlock } from './frames.js';

export interface ObjectContext {
  assets: ReadonlyMap<string, EmbeddedAsset>;
  /** Filled with what each chart could not show. */
  chartIssues?: Map<string, ChartIssues>;
  widgets: ReadonlyMap<string, string>;
  /** Objects with animation tracks, and the click that brings each in. */
  cued?: ReadonlyMap<string, number>;
  /** The theme's heading face; text measured with it is set in it. */
  heading: ResolvedText['font'];
  /** The compiler's own words, in the deck's language. */
  chrome: Chrome;
}

/** Selector-safe element id of a deck object. */
export const objectDomId = (id: string): string => `ak-o-${id.replace(/[^a-z0-9-]/giu, '-')}`;

export const colourVar = (role: string): string =>
  role === 'muted' ? 'var(--ak-color-text-muted)' : `var(--ak-color-${role})`;

/** Accent words are deepened so they hold up over the slide's own tints. */
const inkVar = (role: string): string =>
  role === 'accent' ? 'var(--ak-deck-accent-text)' : colourVar(role);

const px = (value: number): string => `${value}px`;

/** The tallest a short table draws a row it could stretch, in stage units. */
const SHORT_ROW = 64;

export function frameRules(object: ResolvedObject & { paint: number }): string {
  const { x, y, w, h, rotation } = object.frame;
  const turn = rotation === 0 ? '' : `;rotate:${rotation}deg`;
  return `#${objectDomId(object.id)}{left:${px(x)};top:${px(y)};width:${px(w)};height:${px(h)};${object.source.type === 'block' ? `--ak-h:${px(h)};` : ''}z-index:${object.paint + 1}${turn}}`;
}

export function textRules(object: ResolvedObject): string {
  const text = object.text;
  if (text === undefined) return '';
  const id = `#${objectDomId(object.id)}`;
  // A capped line sits where the alignment of its text puts it.
  const side = { center: 'margin-inline:auto', right: 'margin-left:auto' } as Record<
    string,
    string
  >;
  const placed = side[text.align] === undefined ? '' : `${id}.ak-f-body p{${side[text.align]}}`;
  // A list moves as one block, so that each marker stays beside its own words.
  const list =
    side[text.align] === undefined
      ? ''
      : `${id} ul{width:fit-content;max-width:100%;${side[text.align]};text-align:start}`;
  return `${id}{--fs:${px(text.fontSize)};--lh:${text.lineHeight};font-weight:${text.weight};text-align:${text.align === 'left' ? 'start' : text.align};--ink:${inkVar(text.color)}}${placed}${list}`;
}

/** A relative reference, or an allowed scheme; never a control character. */
function isSafeLink(href: string): boolean {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
  if (/[\u0000-\u001f\u007f-\u009f]/u.test(href)) return false;
  const scheme = /^\s*([a-z][a-z0-9+.-]*):/iu.exec(href)?.[1]?.toLowerCase();
  return scheme === undefined || (DEFAULT_URL_SCHEMES as readonly string[]).includes(scheme);
}

/** A second check where the link is emitted: an unsafe one keeps only its text. */
function safeLinks(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return (value as InlineSpan[]).map(({ href, ...span }) =>
    href !== undefined && isSafeLink(href) ? { ...span, href } : span,
  );
}

const direction = (text: string): string => (isRightToLeft(text) ? ' dir="rtl"' : '');

/** The words of a block in order, without its own names. */
function words(value: unknown): string {
  if (typeof value === 'string') return `${value} `;
  if (value === null || typeof value !== 'object') return '';
  return Object.entries(value)
    .map(([key, held]) => (key === 'type' || key === 'id' ? '' : words(held)))
    .join('');
}

/** Paragraphs or a list, exactly as the geometry measured them. */
export function textMarkup(text: ResolvedText, tag: 'h2' | 'p'): string {
  const inline = (value: unknown): string => inlineHtml(safeLinks(value) as JsonValue);
  const dir = (value: unknown): string => direction(inlinePlainText(value as JsonValue) ?? '');
  const listed = text.paragraphs.some((p) => p.level !== undefined);
  if (listed) {
    return `<ul>${text.paragraphs
      .map((p) => `<li class="ak-level-${p.level ?? 0}"${dir(p.text)}>${inline(p.text)}</li>`)
      .join('')}</ul>`;
  }
  const paragraphs = text.paragraphs.filter((p) => p.lines.join('') !== '');
  if (tag === 'h2') {
    const words = paragraphs.map((p) => inline(p.text)).join('<br>');
    return `<h2${dir(paragraphs[0]?.text ?? '')}>${words}</h2>`;
  }
  return paragraphs.map((p) => `<p${dir(p.text)}>${inline(p.text)}</p>`).join('');
}

function shapeMarkup(object: ResolvedObject, source: ShapeObject): string {
  const { w, h } = object.frame;
  const width = source.strokeWidth ?? (source.shape === 'line' || source.shape === 'arrow' ? 4 : 0);
  const linear = source.shape === 'line' || source.shape === 'arrow';
  const stroke = source.stroke ?? (linear ? 'accent' : width > 0 ? 'border' : 'none');
  const strokeWidth = source.strokeWidth ?? (stroke !== 'none' && !linear ? 2 : width);
  const paint = `fill="${source.fill === 'none' || linear ? 'none' : 'currentColor'}" class="ak-shape-body"`;
  const half = strokeWidth / 2;
  const mid = h / 2;
  // A box is measured in the page's own units, not stretched from a view box,
  // so its corners stay round at any size the phone layout gives it.
  const boxed = source.shape === 'rect' || source.shape === 'round-rect';
  const box = (extra: string): string =>
    `x="${half}" y="${half}" width="100%" height="100%"${extra}`;
  const body = {
    rect: () => `<rect ${paint} ${box('')}/>`,
    'round-rect': () =>
      `<rect ${paint.replace('ak-shape-body', 'ak-shape-body ak-round')} ${box(` rx="${Math.min(20, h / 4)}"`)}/>`,
    ellipse: () =>
      `<ellipse ${paint} cx="${w / 2}" cy="${mid}" rx="${w / 2 - half}" ry="${mid - half}"/>`,
    triangle: () =>
      `<path ${paint} d="M${w / 2},${half} L${w - half},${h - half} L${half},${h - half} Z"/>`,
    line: () => `<path ${paint} d="M0,${mid} H${w}"/>`,
    arrow: () => {
      const head = Math.min(18, w / 3);
      return `<path ${paint} d="M0,${mid} H${w - 2} M${w - head},${mid - head * 0.6} L${w - 2},${mid} L${w - head},${mid + head * 0.6}"/>`;
    },
  }[source.shape]();
  const alt = source.alt;
  const aria =
    alt === undefined ? 'aria-hidden="true"' : `role="img" aria-label="${escapeAttribute(alt)}"`;
  const label =
    object.text === undefined
      ? ''
      : `<div class="ak-shape-text">${textMarkup(object.text, 'p')}</div>`;
  // A phone has no room for the drawing's position; its meaning is written out.
  const caption =
    alt === undefined || object.text !== undefined
      ? ''
      : `<span class="ak-shape-alt" aria-hidden="true">${escapeText(alt)}</span>`;
  const view = boxed ? '' : ` viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"`;
  return `<svg class="ak-shape"${view} stroke-width="${strokeWidth}" ${aria}>${body}</svg>${label}${caption}`;
}

export function shapeRules(object: ResolvedObject): string {
  const source = object.source;
  if (source.type !== 'shape') return '';
  const linear = source.shape === 'line' || source.shape === 'arrow';
  const fill = source.fill ?? 'accent';
  const stroke = source.stroke ?? (linear ? 'accent' : source.strokeWidth ? 'border' : 'none');
  const ratio =
    source.shape === 'ellipse'
      ? `--ar:${Math.round((object.frame.w / object.frame.h) * 1000) / 1000};`
      : '';
  const id = objectDomId(object.id);
  const edge = source.strokeWidth ?? (stroke === 'none' ? 0 : 2);
  const inset =
    (source.shape === 'rect' || source.shape === 'round-rect') && edge > 0
      ? `#${id} rect.ak-shape-body{width:calc(100% - ${px(edge)});height:calc(100% - ${px(edge)})}`
      : '';
  // A line close to the top of the stage carries its label under the stroke.
  const label = object.text?.height ?? 0;
  const beneath =
    linear && label > 0 && object.frame.y + object.frame.h / 2 - 12 - label < 0
      ? `#${id}>.ak-shape-text{bottom:auto;top:calc(50% + 12px)}`
      : '';
  return `${inset}${beneath}#${id} .ak-shape{${ratio}color:${fill === 'none' ? 'transparent' : colourVar(fill)};stroke:${stroke === 'none' ? 'none' : colourVar(stroke)}}`;
}

function tableMarkup(source: TableObject): string {
  const numeric = numericColumns(source);
  const names = afterFigures(numeric).map((extra, c) => {
    if (numeric[c]) return ' class="ak-num"';
    return extra > 0 ? ' class="ak-after-num"' : '';
  });
  const cell = (tag: 'th' | 'td', value: string, c: number, scope = ''): string =>
    `<${tag}${scope}${names[c] ?? ''}${direction(value)}>${escapeText(value)}</${tag}>`;
  const caption =
    source.alt === undefined ? '' : `<caption class="ak-sr">${escapeText(source.alt)}</caption>`;
  return `<div class="ak-table-scroll"><table>${caption}<thead><tr>${source.columns
    .map((c, i) => cell('th', c, i, ' scope="col"'))
    .join('')}</tr></thead><tbody>${source.rows
    .map((row) => `<tr>${row.map((v, i) => cell('td', String(v), i)).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

export function tableRules(object: ResolvedObject): string {
  const table = object.table;
  if (table === undefined) return '';
  const id = objectDomId(object.id);
  // Body rows take the height of what they hold. A height estimated for each
  // would share the frame's spare room by lines that are not there.
  // A short table keeps comfortable rows instead of stretching over its frame.
  const tallest = table.rowHeights.reduce(
    (sum, height, row) => sum + Math.max(height, row === 0 ? 0 : SHORT_ROW),
    0,
  );
  return `#${id}{--ak-rows:${px(Math.ceil(tallest))}}#${id} table{font-size:${px(table.fontSize)}}#${id} thead tr{height:${px(table.rowHeights[0] ?? 0)}}`;
}

const PICTURE =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v14H4z"/><path d="m4 16 5-5 4 4 3-3 4 4"/><circle cx="15.5" cy="9" r="1.5"/></svg>';

export function objectMarkup(
  object: ResolvedObject & { paint: number },
  context: ObjectContext,
): string {
  const source = object.source;
  const isTitle = object.slot === 'title' || object.slot === 'quote';
  let inner: string;
  switch (source.type) {
    case 'text':
      inner =
        object.text === undefined
          ? ''
          : textMarkup(object.text, object.slot === 'title' ? 'h2' : 'p');
      break;
    case 'image': {
      const id = source.src === undefined ? undefined : assetReferenceId(source.src);
      const asset = id === undefined ? undefined : context.assets.get(id);
      inner =
        asset === undefined
          ? `<figure class="ak-placeholder" role="img" aria-label="${escapeAttribute(source.alt ?? context.chrome('Missing picture'))}">${PICTURE}<figcaption aria-hidden="true">${escapeText(source.alt ?? context.chrome('Picture to come'))}</figcaption></figure>`
          : `<img src="${embeddedDataUri(asset)}" alt="${escapeAttribute(source.alt ?? '')}" class="ak-fit-${source.fit ?? 'cover'}">`;
      break;
    }
    case 'shape':
      inner = shapeMarkup(object, source);
      break;
    case 'table':
      inner = tableMarkup(source);
      break;
    case 'chart':
      {
        const chart = slideChart(source, objectDomId(object.id), object.frame);
        context.chartIssues?.set(object.id, chart.issues);
        inner = chart.html;
      }
      break;
    case 'block':
      {
        const name =
          source.alt === undefined
            ? ''
            : ` role="group" aria-label="${escapeAttribute(source.alt)}"`;
        const dir = direction(words(source.block));
        inner = `<div class="ak-widget"${dir}${name}>${context.widgets.get(object.id) ?? ''}</div>`;
      }
      break;
  }
  const classes = [
    'ak-obj',
    `ak-obj-${source.type}`,
    object.slot === undefined ? 'ak-slot-free' : `ak-slot-${object.slot}`,
    ...(isTitle ? ['ak-is-title'] : []),
    ...(startsAtEdge(object) ? ['ak-at-edge'] : []),
    ...(object.text === undefined
      ? []
      : [
          `ak-valign-${object.text.valign}`,
          object.text.font === context.heading ? 'ak-f-head' : 'ak-f-body',
          ...(object.text.capped ? ['ak-measure'] : []),
          // A side the author chose is theirs: a skin does not centre it.
          ...('align' in source && source.align !== undefined ? ['ak-aligned'] : []),
        ]),
    ...(source.type === 'shape' && source.text === undefined ? ['ak-bare'] : []),
    ...(source.type === 'shape' && source.alt !== undefined ? ['ak-described'] : []),
    ...(source.type === 'shape' && (source.shape === 'line' || source.shape === 'arrow')
      ? ['ak-linear', `ak-${source.shape}`]
      : []),
    ...(source.type === 'shape' && source.shape === 'ellipse' ? ['ak-ellipse'] : []),
    ...(source.type === 'block' && isFrameBlock(source.block) ? ['ak-has-frame'] : []),
    ...(source.type === 'block' && SPARSE_TYPES.has(String(source.block.type))
      ? ['ak-centred']
      : []),
  ];
  const build = context.cued?.get(object.id);
  const at = build === undefined ? object.step : build;
  const step = at > 0 ? ` data-step="${at}"` : '';
  const cued = build === undefined ? '' : ' data-ak-cued';
  return `<div id="${objectDomId(object.id)}" class="${classes.join(' ')}"${step}${cued}>${inner}</div>`;
}
