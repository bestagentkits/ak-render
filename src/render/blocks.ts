import { numberMarks, withMarks } from '../data/number-marks.js';
import { runDiagramAdapter } from '../diagram/adapter.js';
import { readDiagramGraph } from '../diagram/semantic-graph.js';
import type { IconSize } from '../icons/icon-packs.js';
import { renderIcon } from '../icons/icon-render.js';
import type { IrDocument, IrNode } from '../ir.js';
import { isPlainObject, type JsonValue } from '../json.js';
import {
  DIAGRAM_MOTION_RECIPES,
  diagramFlowBar,
  diagramSequenceBar,
} from '../motion/diagram-motion.js';
import type { BlockRegistry } from '../registry/block-module.js';
import { DEFAULT_REGISTRY } from '../registry/registry.js';
import { EMBED_PROVIDERS } from '../spec/providers.js';
import { entryNotes, statusFlags } from './annotations.js';
import {
  blockedReason,
  element,
  exhibitTitleLevel,
  figureCaption,
  heading,
  imageReferenceAllowed,
  listProp,
  nodeAttributes,
  numberProp,
  numProp,
  objectListProp,
  resolveMedia,
  sectionAnchor,
  str,
  stringProp,
  titleHeader,
} from './block-helpers.js';
import { type ChromeKey, chromeFor } from './chrome-strings.js';
import { citationLinks, citeIds } from './citations.js';
import { renderDiagramFallback } from './diagram-fallback.js';
import { DIAGRAM_VIEWER_DETAILS, diagramViewerBar } from './diagram-viewer.js';
import {
  type AttributeValue,
  escapeAttribute,
  escapeText,
  escapeUrl,
  inlineHtml,
  inlineParagraphs,
  renderAttributes,
} from './escape.js';
import { headingWidths } from './figure-widths.js';
import {
  breaksAttribution,
  holdFigures,
  joinFigureParts,
  QUOTE_BREAK_MARKUP,
  statFit,
} from './long-text.js';
import type { RenderContext } from './render-context.js';
import { actionLinks, browserShot, SHOWCASE_RENDERERS } from './showcase-blocks.js';
import { linkedFigure } from './stat-link.js';
import { codeLines } from './syntax-highlight.js';
import { toneBadge, valueTone } from './tone.js';

export type { RenderContext } from './render-context.js';

type Renderer = (node: IrNode, context: RenderContext) => string;

export { sectionAnchor };

const NO_OP_RENDERER: Renderer = () => '';

/** `data-ak-on-click` for a control, when the node binds a click action. */
function clickAttribute(bindings: Record<string, unknown>): AttributeValue {
  const actions = bindings.click;
  if (actions === undefined) return {};
  return { 'data-ak-on-click': JSON.stringify(actions) };
}

function toneAttribute(node: IrNode, fallback = 'info'): AttributeValue {
  return { 'data-tone': stringProp(node, 'tone', fallback) };
}

/** A cell reads as a number when it is digits with optional sign, grouping, decimals, percent or a short unit. */
const NUMERIC_CELL = /^[-+−]?[$€£]?\d[\d,]*(?:\.\d+)?\s?(?:%|[A-Za-z]{1,3})?$/u;

/** Column indexes whose every non-empty cell is numeric, so they can align on the right. */
function numericColumns(rows: JsonValue[], width: number): Set<number> {
  const numeric = new Set<number>();
  for (let column = 0; column < width; column += 1) {
    const cells = rows
      .map((row) => (Array.isArray(row) ? str(row[column]).trim() : ''))
      .filter((cell) => cell !== '');
    if (cells.length > 0 && cells.every((cell) => NUMERIC_CELL.test(cell))) numeric.add(column);
  }
  return numeric;
}

/** A diff line count; zero stays neutral so only real change is coloured. */
function lineCountCell(value: number, kind: 'add' | 'del'): string {
  const sign = kind === 'add' ? '+' : '\u2212';
  const tone = value === 0 ? 'ak-zero' : `ak-${kind}`;
  return `<td class="ak-num ${tone}">${sign}${escapeText(String(value))}</td>`;
}

/**
 * Wrap each word of the hero title so it can rise into view on its own beat.
 * The spaces stay as text between the wrappers, so the heading's text content
 * and its line wrapping are unchanged.
 */
/**
 * The longest word of a hero title, in average letters, when it is long enough
 * to outgrow a phone: capitals and wide letters count for more. The skins size
 * the title from it.
 */
function longWord(title: string): string {
  const longest = Math.max(
    0,
    ...title.split(/\s+/u).map((word) => {
      const glyphs = [...word];
      const wide = glyphs.filter((glyph) => /[MWmw]/u.test(glyph)).length;
      const capitals = glyphs.filter((glyph) => /\p{Lu}/u.test(glyph)).length;
      return Math.round(glyphs.length + wide * 0.5 + capitals * 0.25);
    }),
  );
  return longest < 8 ? '' : ` data-ak-word="${Math.min(longest, 32)}"`;
}

function heroWords(title: string): string {
  return title
    .split(/(\s+)/u)
    .map((part) =>
      part === '' || /^\s+$/u.test(part)
        ? part
        : `<span class="ak-word"><span>${escapeText(part)}</span></span>`,
    )
    .join('');
}

/**
 * The declared `width` and `height` attributes of an image or video, or
 * nothing. Normalization marks a node `media-size` only when both are valid.
 */
function mediaSizeAttributes(node: IrNode): string {
  if (!node.runtimeFeatures.includes('media-size')) return '';
  const { width, height } = node.props;
  if (typeof width !== 'number' || typeof height !== 'number') return '';
  return ` width="${width}" height="${height}"`;
}

function mediaFallbackBody(
  title: string,
  descriptionHtml: string,
  url: string,
  poster: string,
  linkText: string,
  note: string,
): string {
  const posterMarkup =
    poster === '' ? '' : `<img src="${escapeAttribute(escapeUrl(poster))}" alt="" />`;
  const link =
    url === ''
      ? ''
      : `<a href="${escapeAttribute(escapeUrl(url))}" rel="noreferrer noopener">${escapeText(
          linkText === '' ? url : linkText,
        )}</a>`;
  return [
    posterMarkup,
    title === '' ? '' : `<p><strong>${escapeText(title)}</strong></p>`,
    `<p class="ak-muted">${descriptionHtml}</p>`,
    `<p class="ak-caption">${escapeText(note)}</p>`,
    link,
  ]
    .filter((part) => part !== '')
    .join('');
}

function nodeIcon(context: RenderContext, node: IrNode, size: IconSize): string {
  return renderIcon(context, node.props.icon, { size, path: `${node.path}.icon`, nodeId: node.id });
}

function itemIcon(
  context: RenderContext,
  node: IrNode,
  index: number,
  item: Record<string, JsonValue>,
): string {
  return renderIcon(context, item.icon, {
    size: 'sm',
    path: `${node.path}.items[${index}].icon`,
    nodeId: node.id,
  });
}

/**
 * The heading the document title gives a page no block heads. Every page needs
 * exactly one h1: a hero, a publication header or a level-1 heading provides it.
 */
export function pageTitleMarkup(ir: IrDocument): string {
  const headed = ir.nodes.some(
    (node) =>
      node.type === 'hero' ||
      node.type === 'publication-header' ||
      (node.type === 'heading' && numberProp(node, 'level', 2) === 1),
  );
  return headed ? '' : `<h1 class="ak-page-title">${escapeText(ir.meta.title)}</h1>`;
}

const RENDERERS: Record<string, Renderer> = {
  ...SHOWCASE_RENDERERS,
  page: (node, context) =>
    element(
      'main',
      { class: 'ak-main', id: 'ak-main-content', 'aria-label': context.ir.meta.title },
      `${pageTitleMarkup(context.ir)}${context.renderChildren(node)}`,
    ),

  section: (node, context) =>
    element(
      'section',
      // The id is the outline's link target; node ids are unique, so it is too.
      nodeAttributes(node, {
        class: 'ak-block ak-section',
        id: sectionAnchor(node.id),
        'data-surface': stringProp(node, 'surface') === 'inverse' ? 'inverse' : undefined,
      }),
      `${titleHeader(node)}${context.renderChildren(node)}`,
    ),

  spacer: (node) =>
    element(
      'div',
      {
        class: 'ak-spacer',
        'data-size': stringProp(node, 'size', 'medium'),
        'aria-hidden': 'true',
      },
      '',
    ),

  divider: (node) => {
    const label = stringProp(node, 'label');
    return element(
      'div',
      nodeAttributes(node, { class: 'ak-block' }),
      `<hr class="ak-divider" />${label === '' ? '' : `<p class="ak-label">${escapeText(label)}</p>`}`,
    );
  },

  heading: (node) => {
    const level = Math.min(Math.max(numberProp(node, 'level', 2), 1), 6);
    return `<h${level}${renderAttributes(nodeAttributes(node, { class: 'ak-block' }))}>${inlineHtml(node.props.text)}</h${level}>`;
  },

  text: (node, context) => {
    const variant = stringProp(node, 'variant', 'body');
    const cites = citeIds(node.props.cites);
    const className =
      variant === 'lead'
        ? 'ak-block ak-lead'
        : variant === 'caption'
          ? 'ak-block ak-caption'
          : 'ak-block';
    return `<p${renderAttributes(nodeAttributes(node, { class: className }))}>${inlineHtml(node.props.text)}${cites.length === 0 ? '' : ` <span class="ak-cite-group">${citationLinks(cites, context)}</span>`}</p>`;
  },

  'rich-text': (node) => {
    return element(
      'div',
      nodeAttributes(node, { class: 'ak-block ak-prose' }),
      inlineParagraphs(node.props.text)
        .map((part) => `<p>${part}</p>`)
        .join(''),
    );
  },

  quote: (node) => {
    const cite = stringProp(node, 'cite');
    const breaks = breaksAttribution(cite) ? ` ${QUOTE_BREAK_MARKUP}` : '';
    return element(
      'blockquote',
      nodeAttributes(node, { class: 'ak-block ak-quote' }),
      `<p>${inlineHtml(node.props.text)}</p>${
        cite === '' ? '' : `<cite${breaks}>${escapeText(cite)}</cite>`
      }`,
    );
  },

  code: (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const title = stringProp(node, 'title');
    const language = stringProp(node, 'language', 'text');
    const copy = renderAttributes({
      'data-ak-on-click': JSON.stringify([{ action: 'copy', target: node.id }]),
      'aria-label': title === '' ? chrome('Copy code') : chrome('Copy {title}', { title }),
    });
    return [
      `<div class="ak-block ak-code">`,
      '<div class="ak-code-head">',
      `<span class="ak-label">${escapeText(title === '' ? language : title)}</span>`,
      title === '' || language === ''
        ? ''
        : `<span class="ak-code-lang">${escapeText(language)}</span>`,
      `<button type="button" class="ak-code-copy"${copy}>${chrome('Copy')}</button>`,
      '</div>',
      `<pre${renderAttributes({ 'data-ak-id': node.id })}><code${renderAttributes({
        class: `language-${language}`,
      })}>${codeLines(stringProp(node, 'text'), language)}</code></pre>`,
      '</div>',
    ]
      .filter((part) => part !== '')
      .join('');
  },

  badge: (node) =>
    `<span${renderAttributes(
      nodeAttributes(node, { class: 'ak-badge', ...toneAttribute(node, 'neutral') }),
    )}>${escapeText(stringProp(node, 'text'))}</span>`,

  kbd: (node) =>
    element(
      'span',
      nodeAttributes(node, { class: 'ak-block ak-kbd' }),
      listProp(node, 'keys')
        .map((key) => `<kbd>${escapeText(str(key))}</kbd>`)
        .join(''),
    ),

  'key-value': (node) =>
    element(
      'div',
      nodeAttributes(node, { class: 'ak-block' }),
      `${titleHeader(node)}<dl class="ak-kv">${objectListProp(node, 'items')
        .map((item) => `<dt>${escapeText(str(item.key))}</dt><dd>${inlineHtml(item.value)}</dd>`)
        .join('')}</dl>`,
    ),

  icon: (node, context) =>
    element(
      'div',
      nodeAttributes(node, {
        class: 'ak-block ak-icon-block',
        'data-tone': stringProp(node, 'tone') === '' ? undefined : stringProp(node, 'tone'),
      }),
      `${nodeIcon(context, node, 'lg')}<span>${escapeText(stringProp(node, 'label'))}</span>`,
    ),

  card: (node, context) => {
    const text = stringProp(node, 'text');
    const icon = nodeIcon(context, node, 'md');
    const chrome = chromeFor(context.ir.meta.locale);
    return element(
      'div',
      nodeAttributes(node, { class: 'ak-block ak-card ak-card--elevated' }),
      [
        icon === '' ? '' : `<span class="ak-card-icon">${icon}</span>`,
        stringProp(node, 'title') === ''
          ? ''
          : heading(3, stringProp(node, 'title'), 'ak-card-title'),
        statusFlags(node.props, chrome),
        text === '' ? '' : `<p>${inlineHtml(node.props.text)}</p>`,
        context.renderChildren(node),
        entryNotes(node.props, chrome),
      ].join(''),
    );
  },

  alert: (node, context) => {
    const icon = nodeIcon(context, node, 'md');
    const tone = stringProp(node, 'tone', 'info');
    const role = tone === 'danger' || tone === 'warning' ? ' role="alert"' : '';
    return [
      `<div${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-alert', ...toneAttribute(node) }))}${role}>`,
      `<p>${icon}<strong>${inlineHtml(node.props.title)}</strong></p>`,
      `<p>${inlineHtml(node.props.text)}</p>`,
      '</div>',
    ].join('');
  },

  callout: (node, context) => {
    const icon = nodeIcon(context, node, 'sm');
    const tone = stringProp(node, 'tone', 'info');
    const word =
      tone === 'danger'
        ? 'Danger'
        : tone === 'warning'
          ? 'Warning'
          : tone === 'success'
            ? 'Done'
            : 'Note';
    return [
      `<aside${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-callout', ...toneAttribute(node) }))}>`,
      `<p class="ak-label">${icon}${escapeText(chromeFor(context.ir.meta.locale)(word))}</p>`,
      `<p><strong>${inlineHtml(node.props.title)}</strong></p>`,
      `<p>${inlineHtml(node.props.text)}</p>`,
      '</aside>',
    ].join('');
  },

  hero: (node, context) => {
    const eyebrow = stringProp(node, 'eyebrow');
    const description = stringProp(node, 'description');
    const source = stringProp(node, 'src');
    const actions = actionLinks(node);
    return [
      `<div${renderAttributes(
        nodeAttributes(node, {
          class: 'ak-block ak-hero',
          'data-align': stringProp(node, 'align') === 'center' ? 'center' : undefined,
          'data-media': source === '' ? undefined : 'true',
        }),
      )}>`,
      eyebrow === '' ? '' : `<p class="ak-eyebrow">${escapeText(eyebrow)}</p>`,
      `<h1${longWord(stringProp(node, 'title'))}>${heroWords(stringProp(node, 'title'))}</h1>`,
      description === '' ? '' : `<p>${inlineHtml(node.props.description)}</p>`,
      actions === '' ? '' : `<div class="ak-hero-actions">${actions}</div>`,
      // The shot is the first thing on screen, so it loads eagerly.
      source === ''
        ? ''
        : `<figure class="ak-hero-media"><div class="ak-hero-stage">${browserShot(
            source,
            stringProp(node, 'alt'),
            stringProp(node, 'address'),
            context.ir.policy.network,
            'eager',
            context.ir.meta.locale,
          )}</div></figure>`,
      '</div>',
    ].join('');
  },

  stats: (node, context) => {
    const items = objectListProp(node, 'items');
    // A story sizes its own figures, and they already keep to one line there.
    const inStory = node.parentId !== null && context.byId(node.parentId)?.type === 'story';
    const values = items.map((item) =>
      inStory ? str(item.value) : joinFigureParts(str(item.value)),
    );
    const fit = inStory
      ? undefined
      : statFit(
          items.map((item, index) => ({ label: str(item.label), value: values[index] as string })),
          headingWidths(context.theme),
        );
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node, exhibitTitleLevel(node, context.byId)),
        items.length === 0
          ? ''
          : `<dl class="ak-stats"${fit?.list ?? ''}>${items
              .map(
                (item, index) =>
                  `<div class="ak-stat"><dt>${itemIcon(context, node, index, item)}${escapeText(str(item.label))}</dt><dd${fit?.values[index] ?? ''}>${
                    str(item.href) === ''
                      ? escapeText(values[index] as string)
                      : linkedFigure(values[index] as string, str(item.label), str(item.href))
                  }</dd></div>`,
              )
              .join('')}</dl>`,
      ].join(''),
    );
  },

  progress: (node, context) => {
    const marks = numberMarks(context.ir.meta.locale);
    const figure = (n: number) => withMarks(String(n), marks);
    const value = numberProp(node, 'value');
    const max = Math.max(numberProp(node, 'max', 100), 1);
    const bounded = Math.min(Math.max(value, 0), max);
    const label = stringProp(node, 'label');
    return element(
      'div',
      nodeAttributes(node, { class: 'ak-block ak-progress' }),
      [
        `<p class="ak-label">${escapeText(label)}</p>`,
        `<progress value="${bounded}" max="${max}">${figure(bounded)} / ${figure(max)}</progress>`,
        `<p class="ak-caption">${chromeFor(context.ir.meta.locale)('{value} of {max}', { value: figure(bounded), max: figure(max) })}</p>`,
      ].join(''),
    );
  },

  steps: (node, context) => {
    const items = objectListProp(node, 'items');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node),
        `<ol class="ak-steps">${items
          .map((item, index) => {
            const text = str(item.text);
            return `<li><p>${itemIcon(context, node, index, item)}<strong>${inlineHtml(item.title)}</strong></p>${
              text === '' ? '' : `<p>${inlineHtml(item.text)}</p>`
            }</li>`;
          })
          .join('')}</ol>`,
      ].join(''),
    );
  },

  timeline: (node, context) => {
    const items = objectListProp(node, 'items');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node),
        `<ol class="ak-timeline">${items
          .map((item, index) => {
            const text = str(item.text);
            return `<li><time>${escapeText(str(item.when))}</time><p>${itemIcon(context, node, index, item)}<strong>${inlineHtml(item.title)}</strong></p>${text === '' ? '' : `<p>${inlineHtml(item.text)}</p>`}</li>`;
          })
          .join('')}</ol>`,
      ].join(''),
    );
  },

  list: (node, context) => {
    const items = objectListProp(node, 'items');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node),
        `<ul class="ak-list">${items
          .map((item) => {
            const badge = str(item.badge);
            const cites = citeIds(item.cites);
            const badgeHtml =
              badge === '' ? '' : `<span class="ak-badge">${escapeText(badge)}</span>`;
            const end =
              cites.length === 0
                ? badgeHtml
                : `<span class="ak-cite-group">${badgeHtml}${citationLinks(cites, context)}</span>`;
            return `<li data-ak-filter-item data-ak-label="${escapeAttribute(
              str(item.text),
            )}"><span>${inlineHtml(item.text)}</span>${end}</li>`;
          })
          .join('')}</ul>`,
      ].join(''),
    );
  },

  'card-grid': (node, context) => {
    const items = objectListProp(node, 'items');
    const chrome = chromeFor(context.ir.meta.locale);
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node),
        `<ul class="ak-grid" data-ak-columns="3">${items
          .map((item) => {
            const text = str(item.text);
            return `<li class="ak-card ak-card--elevated"><p><strong>${inlineHtml(item.title)}</strong></p>${statusFlags(item, chrome)}${text === '' ? '' : `<p>${inlineHtml(item.text)}</p>`}${entryNotes(item, chrome)}</li>`;
          })
          .join('')}</ul>`,
      ].join(''),
    );
  },

  table: (node) => {
    const columns = listProp(node, 'columns');
    const rows = listProp(node, 'rows');
    const title = stringProp(node, 'title');
    const numeric = numericColumns(rows, columns.length);
    const align = (index: number): string => (numeric.has(index) ? ' class="ak-num"' : '');
    const head = columns
      .map((column, index) => `<th scope="col"${align(index)}>${escapeText(str(column))}</th>`)
      .join('');
    const body = rows
      .map((row) => {
        const cells = (Array.isArray(row) ? row : [])
          .map((cell, index) => `<td${align(index)}>${holdFigures(inlineHtml(cell))}</td>`)
          .join('');
        return `<tr>${cells}</tr>`;
      })
      .join('');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        title === '' ? '' : heading(2, title),
        // The visible heading already names the table, so the caption stays for
        // assistive technology only instead of printing the title twice.
        `<div class="ak-table-wrap"><table>${title === '' ? '' : `<caption class="ak-sr">${escapeText(title)}</caption>`}<thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`,
      ].join(''),
    );
  },

  comparison: (node) => {
    const left = isPlainObject(node.props.left) ? node.props.left : {};
    const right = isPlainObject(node.props.right) ? node.props.right : {};
    const side = (sideValue: Record<string, JsonValue>): string =>
      `<div class="ak-surface"><h3>${escapeText(str(sideValue.label))}</h3><ul>${(Array.isArray(
        sideValue.items,
      )
        ? sideValue.items
        : []
      )
        .map((item) => `<li>${inlineHtml(item)}</li>`)
        .join('')}</ul></div>`;
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [titleHeader(node), `<div class="ak-compare">${side(left)}${side(right)}</div>`].join(''),
    );
  },

  'risk-matrix': (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const rating = (value: string) => toneBadge(value, chrome(value as ChromeKey));
    const items = objectListProp(node, 'items');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node),
        `<div class="ak-table-wrap"><table><caption>${chrome('Risk by impact and likelihood')}</caption><thead><tr><th scope="col">${chrome('Area')}</th><th scope="col">${chrome('Impact')}</th><th scope="col">${chrome('Likelihood')}</th><th scope="col">${chrome('Note')}</th></tr></thead><tbody>${items
          .map(
            (item) =>
              `<tr><th scope="row">${inlineHtml(item.area)}</th><td>${rating(
                str(item.impact),
              )}</td><td>${rating(str(item.likelihood))}</td><td>${inlineHtml(item.note)}</td></tr>`,
          )
          .join('')}</tbody></table></div>`,
      ].join(''),
    );
  },

  'diff-summary': (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const items = objectListProp(node, 'items');
    const header = titleHeader(node);
    // A visible block title already names the table; the caption then stays for screen readers only.
    const caption = header === '' ? '<caption>' : '<caption class="ak-sr">';
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        header,
        `<div class="ak-table-wrap"><table>${caption}${chrome('Changed files')}</caption><thead><tr><th scope="col">${chrome('Path')}</th><th scope="col">${chrome('Status')}</th><th scope="col" class="ak-num">${chrome('Additions')}</th><th scope="col" class="ak-num">${chrome('Deletions')}</th></tr></thead><tbody>${items
          .map(
            (item) =>
              `<tr><th scope="row"><code>${escapeText(str(item.path))}</code></th><td>${toneBadge(
                str(item.status),
                chrome(str(item.status) as ChromeKey),
              )}</td>${lineCountCell(numProp(item.additions, 0), 'add')}${lineCountCell(
                numProp(item.deletions, 0),
                'del',
              )}</tr>`,
          )
          .join('')}</tbody></table></div>`,
      ].join(''),
    );
  },

  'code-review': (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const items = objectListProp(node, 'items');
    return element(
      'section',
      nodeAttributes(node, { class: 'ak-block' }),
      [
        titleHeader(node),
        `<ul class="ak-grid" data-ak-columns="2">${items
          .map(
            (item) =>
              `<li class="ak-card ak-surface" data-tone="${valueTone(str(item.kind))}"><p class="ak-label">${escapeText(
                chrome(str(item.kind) as ChromeKey),
              )}</p><p><strong>${escapeText(str(item.title))}</strong></p><p>${inlineHtml(item.text)}</p></li>`,
          )
          .join('')}</ul>`,
      ].join(''),
    );
  },

  toolbar: (node) => {
    const items = objectListProp(node, 'items');
    return element(
      'div',
      nodeAttributes(node, { class: 'ak-block ak-toolbar', role: 'toolbar' }),
      [
        titleHeader(node),
        ...items.map((item) => {
          const kind = str(item.type);
          if (kind === 'badge') {
            return `<span class="ak-badge" data-tone="${escapeAttribute(
              str(item.tone, 'neutral'),
            )}">${escapeText(str(item.text))}</span>`;
          }
          if (kind === 'link') {
            const href = str(item.href);
            return `<a${renderAttributes({
              href: escapeUrl(href),
              rel: 'noreferrer noopener',
              ...clickAttribute(isPlainObject(item.on) ? item.on : {}),
            })}>${escapeText(str(item.label))}</a>`;
          }
          if (kind === 'button') {
            const on = isPlainObject(item.on) ? item.on : {};
            return `<button type="button" class="ak-btn"${renderAttributes({
              'data-variant': str(item.variant, 'secondary'),
              'data-ak-id': str(item.id) === '' ? undefined : str(item.id),
              ...clickAttribute(on),
            })}>${escapeText(str(item.label))}</button>`;
          }
          return '';
        }),
      ].join(''),
    );
  },

  'diagram-panel': (node, context) => {
    const spec = isPlainObject(node.props.spec) ? node.props.spec : {};
    const meta = isPlainObject(spec.meta) ? (spec.meta as Record<string, JsonValue>) : {};
    const chrome = chromeFor(context.ir.meta.locale);
    const diagramTitle = str(meta.title, stringProp(node, 'title', chrome('Diagram')));
    // The semantic fallback is always available: it is the only rendering when
    // no adapter is installed, and it stays in the document as the accessible
    // description when one is.
    const fallbackBody = renderDiagramFallback(
      readDiagramGraph(spec as Record<string, JsonValue>),
      chrome,
    );

    const adapterResult = runDiagramAdapter(context.diagramAdapter, {
      spec: (node.props.spec ?? null) as JsonValue,
      title: diagramTitle,
      nodeId: node.id,
    });
    if (adapterResult?.rejected !== undefined) {
      context.warnings?.push({
        code: 'POLICY_VIOLATION',
        severity: 'warning',
        path: `$.blocks.${node.id}`,
        message: `diagram adapter "${adapterResult.adapter}" output was rejected (${adapterResult.rejected}); the structured fallback is used`,
      });
    }
    if (adapterResult?.removedInlineStyles !== undefined) {
      context.warnings?.push({
        code: 'POLICY_VIOLATION',
        severity: 'warning',
        path: `$.blocks.${node.id}`,
        message: `diagram adapter "${adapterResult.adapter}" output had ${adapterResult.removedInlineStyles} inline style attribute(s), which the page Content Security Policy refuses; they were removed. Move those styles into a <style> element.`,
      });
    }
    const accepted =
      adapterResult !== undefined &&
      adapterResult.rejected === undefined &&
      adapterResult.markup !== '';
    const preset = node.motion?.preset ?? '';
    if (
      (DIAGRAM_MOTION_RECIPES as readonly string[]).includes(preset) &&
      !(accepted && adapterResult.contract === 2)
    ) {
      context.warnings?.push({
        code: 'POLICY_VIOLATION',
        severity: 'warning',
        path: `$.blocks.${node.id}.motion`,
        message: `motion "${preset}" animates a contract 2 diagram drawing; this panel has none (no diagram adapter, or one on contract 1), so nothing moves`,
      });
    }

    // The drawing's own title only earns its line when the heading above does not already say it.
    const plain = (value: string): string => value.trim().replace(/\s+/gu, ' ').toLowerCase();
    const repeated = plain(diagramTitle) === plain(stringProp(node, 'title'));
    // The drawing's title counts as said only where the fallback prints it in the open.
    const said = (value: string): boolean =>
      plain(value) === plain(stringProp(node, 'title')) ||
      (!accepted && plain(value) === plain(diagramTitle));
    const description = `${
      repeated ? '' : `<p class="ak-diagram-title">${escapeText(diagramTitle)}</p>`
    }${fallbackBody}`;

    return [
      `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-diagram' }))}>`,
      titleHeader(node, 2),
      // Adapter output keeps its natural size: a wide diagram scrolls sideways
      // inside a keyboard-focusable region instead of shrinking its labels. The
      // text description then folds away behind a disclosure, so it does not
      // repeat the drawing; it stays in the document, prints open, and the
      // static SVG reads without script and in print. The inner canvas is the
      // root the adapter's stylesheets are scoped to.
      accepted && adapterResult.contract === 2 && node.motion?.preset === 'sequence-playback'
        ? diagramSequenceBar(diagramTitle, chrome)
        : accepted && adapterResult.contract === 2 && node.motion?.preset === 'edge-flow'
          ? diagramFlowBar(diagramTitle, chrome)
          : '',
      accepted && adapterResult.contract === 2
        ? diagramViewerBar(adapterResult.capabilities ?? [], diagramTitle, chrome)
        : '',
      accepted
        ? `<div class="ak-diagram-rendered" data-ak-diagram-adapter="${escapeAttribute(
            adapterResult.adapter,
          )}" role="region" aria-label="${escapeAttribute(diagramTitle)}" tabindex="0"><div class="ak-diagram-canvas" data-ak-diagram-scope="${escapeAttribute(
            adapterResult.scope ?? '',
          )}"${
            adapterResult.contract === 2
              ? ` data-ak-diagram-contract="2" data-ak-diagram-capabilities="${escapeAttribute(
                  (adapterResult.capabilities ?? []).join(' '),
                )}"`
              : ''
          }>${adapterResult.markup}</div></div>${
            adapterResult.contract === 2 && (adapterResult.capabilities ?? []).length > 0
              ? DIAGRAM_VIEWER_DETAILS
              : ''
          }<details class="ak-diagram-details" data-ak-diagram-fallback><summary>${chrome('Text description')}</summary><div class="ak-diagram-fallback">${description}</div></details>`
        : `<div class="ak-diagram-fallback" data-ak-diagram-fallback>${description}<p class="ak-caption">${chrome('Rendered as a structured fallback because no diagram adapter is configured.')}</p></div>`,
      // A caption that only says the heading again would print the title twice.
      said(str(node.props.caption)) ? '' : figureCaption(node.props.caption),
      '</figure>',
    ]
      .filter((part) => part !== '')
      .join('');
  },

  image: (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const resolved = resolveMedia(stringProp(node, 'src'), context.ir.policy.network, 'images');
    const alt = stringProp(node, 'alt');
    if (!resolved.allowed) {
      return [
        `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
        `<div class="ak-media-fallback"><p><strong>${escapeText(alt)}</strong></p><p class="ak-caption">${chrome('Remote image not loaded: {reason}.', { reason: chrome(blockedReason(context.ir.policy.network, 'images') as ChromeKey) })}</p><a href="${escapeAttribute(
          resolved.src,
        )}" rel="noreferrer noopener">${chrome('Open image')}</a></div>`,
        figureCaption(node.props.caption),
        '</figure>',
      ].join('');
    }
    return [
      `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
      `<img src="${escapeAttribute(resolved.src)}" alt="${escapeAttribute(alt)}"${mediaSizeAttributes(node)} loading="lazy" decoding="async" />`,
      figureCaption(node.props.caption),
      '</figure>',
    ].join('');
  },

  video: (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const source = stringProp(node, 'src');
    const provider = stringProp(node, 'provider');
    const resolved = resolveMedia(source, context.ir.policy.network, 'media', provider);
    const fallback = isPlainObject(node.props.fallback) ? node.props.fallback : {};
    // A poster is a still image, so it passes the same `images` gate as an image
    // block. Validation rejects a blocked remote poster; dropping it here keeps
    // the renderer safe for an IR that did not come through validation.
    const requestedPoster = stringProp(node, 'poster');
    const poster = imageReferenceAllowed(context.ir.policy.network, requestedPoster)
      ? requestedPoster
      : '';
    // A provider reference never becomes a frame, whether or not it is allowed:
    // the page links to the provider and keeps the poster, so the artifact stays
    // frame-free. Only the explanation differs between allowed and denied.
    if (provider !== '') {
      const label = EMBED_PROVIDERS[provider]?.label ?? provider;
      return [
        `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
        `<div class="ak-media-fallback">${mediaFallbackBody(
          stringProp(node, 'title'),
          inlineHtml(fallback.description, { fallback: chrome('{label} content', { label }) }),
          source,
          poster,
          str(fallback.linkText, chrome('Open on {label}', { label })),
          resolved.allowed
            ? chrome('Embedded players are not emitted; this page links to {label} instead.', {
                label,
              })
            : chrome(
                'Embedded players are not emitted and {reason}; this page links to {label} instead.',
                {
                  reason: chrome(blockedReason(context.ir.policy.network, 'media') as ChromeKey),
                  label,
                },
              ),
        )}</div>`,
        figureCaption(node.props.caption),
        '</figure>',
      ].join('');
    }
    if (!resolved.allowed) {
      return [
        `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
        `<div class="ak-media-fallback">${mediaFallbackBody(
          stringProp(node, 'title'),
          inlineHtml(fallback.description, {
            fallback: chrome('Remote video is not available on this page.'),
          }),
          str(fallback.url, source),
          poster,
          str(fallback.linkText, chrome('Open video')),
          chrome('Remote media is not embedded because {reason}.', {
            reason: chrome(blockedReason(context.ir.policy.network, 'media') as ChromeKey),
          }),
        )}</div>`,
        figureCaption(node.props.caption),
        '</figure>',
      ].join('');
    }
    return [
      `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
      `<video controls preload="metadata"${mediaSizeAttributes(node)}${poster === '' ? '' : ` poster="${escapeAttribute(escapeUrl(poster))}"`}><source src="${escapeAttribute(
        resolved.src,
      )}" />${inlineHtml(fallback.description, { fallback: chrome('Video content') })}</video>`,
      figureCaption(node.props.caption),
      '</figure>',
    ].join('');
  },

  audio: (node, context) => {
    const chrome = chromeFor(context.ir.meta.locale);
    const source = stringProp(node, 'src');
    const provider = stringProp(node, 'provider');
    const resolved = resolveMedia(source, context.ir.policy.network, 'media', provider);
    const fallback = isPlainObject(node.props.fallback) ? node.props.fallback : {};
    // A provider reference never becomes a frame, whether or not it is allowed:
    // the page links to the provider. Only the explanation differs.
    if (provider !== '') {
      const label = EMBED_PROVIDERS[provider]?.label ?? provider;
      return [
        `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
        `<div class="ak-media-fallback">${mediaFallbackBody(
          stringProp(node, 'title'),
          inlineHtml(fallback.description, { fallback: chrome('{label} audio', { label }) }),
          source,
          '',
          str(fallback.linkText, chrome('Open on {label}', { label })),
          resolved.allowed
            ? chrome('Embedded players are not emitted; this page links to {label} instead.', {
                label,
              })
            : chrome(
                'Embedded players are not emitted and {reason}; this page links to {label} instead.',
                {
                  reason: chrome(blockedReason(context.ir.policy.network, 'media') as ChromeKey),
                  label,
                },
              ),
        )}</div>`,
        figureCaption(node.props.caption),
        '</figure>',
      ].join('');
    }
    if (!resolved.allowed) {
      return [
        `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
        `<div class="ak-media-fallback">${mediaFallbackBody(
          stringProp(node, 'title'),
          inlineHtml(fallback.description, {
            fallback: chrome('Remote audio is not available on this page.'),
          }),
          str(fallback.url, source),
          '',
          str(fallback.linkText, chrome('Open audio')),
          chrome('Remote media is not embedded because {reason}.', {
            reason: chrome(blockedReason(context.ir.policy.network, 'media') as ChromeKey),
          }),
        )}</div>`,
        figureCaption(node.props.caption),
        '</figure>',
      ].join('');
    }
    return [
      `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-media' }))}>`,
      `<audio controls preload="metadata" src="${escapeAttribute(resolved.src)}">${inlineHtml(fallback.description, { fallback: chrome('Audio content') })}</audio>`,
      figureCaption(node.props.caption),
      '</figure>',
    ].join('');
  },

  button: (node, context) => {
    const icon = nodeIcon(context, node, 'sm');
    const variant = stringProp(node, 'variant', 'secondary');
    return `<button type="button"${renderAttributes({
      class: 'ak-btn',
      'data-variant': variant,
      ...nodeAttributes(node, {}),
      ...clickAttribute(node.bindings),
    })}>${icon}${escapeText(stringProp(node, 'label'))}</button>`;
  },

  link: (node) => {
    const href = stringProp(node, 'href');
    return `<a${renderAttributes({
      href: escapeUrl(href),
      rel: 'noreferrer noopener',
      ...nodeAttributes(node, {}),
    })}>${escapeText(stringProp(node, 'label'))}</a>`;
  },

  slider: (node, context) => {
    const min = numberProp(node, 'min', 0);
    const max = numberProp(node, 'max', 100);
    const step = numberProp(node, 'step', 1);
    const value = Math.min(Math.max(numberProp(node, 'value', min), min), max);
    const inputId = `${node.id}-input`;
    const outputId = `${node.id}-output`;
    return [
      `<div${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-slider' }))}>`,
      `<label for="${escapeAttribute(inputId)}">${escapeText(stringProp(node, 'label'))}</label>`,
      `<input type="range" id="${escapeAttribute(inputId)}" data-ak-slider min="${min}" max="${max}" step="${step}" value="${value}" aria-describedby="${escapeAttribute(
        outputId,
      )}" />`,
      `<output id="${escapeAttribute(outputId)}" for="${escapeAttribute(inputId)}" data-ak-slider-output>${withMarks(String(value), numberMarks(context.ir.meta.locale))}</output>`,
      '</div>',
    ].join('');
  },

  search: (node) => {
    const inputId = `${node.id}-input`;
    return [
      `<div${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-search' }))}>`,
      `<label for="${escapeAttribute(inputId)}">${escapeText(stringProp(node, 'label'))}</label>`,
      `<input type="search" id="${escapeAttribute(inputId)}" data-ak-search="${escapeAttribute(
        searchTarget(node),
      )}" data-ak-match="${escapeAttribute(searchMatch(node))}" placeholder="${escapeAttribute(
        stringProp(node, 'placeholder'),
      )}" />`,
      '</div>',
    ].join('');
  },

  dialog: (node, context) => {
    const actions = objectListProp(node, 'actions');
    const text = stringProp(node, 'text');
    return [
      `<dialog${renderAttributes(
        nodeAttributes(node, {
          class: 'ak-dialog',
          'aria-label': stringProp(node, 'ariaLabel', stringProp(node, 'title')),
        }),
      )}>`,
      heading(2, stringProp(node, 'title'), 'ak-dialog-title'),
      text === '' ? '' : `<p>${inlineHtml(node.props.text)}</p>`,
      `<div class="ak-dialog-actions">${actions
        .map((action) => {
          const on = isPlainObject(action.on) ? action.on : {};
          return `<button type="button" class="ak-btn"${renderAttributes(
            clickAttribute(on),
          )}>${escapeText(str(action.label))}</button>`;
        })
        .join(
          '',
        )}<button type="button" class="ak-btn" data-ak-dialog-close>${chromeFor(context.ir.meta.locale)('Close')}</button></div>`,
      '</dialog>',
    ].join('');
  },
};

/** The collection a `search` block filters, taken from its filter binding. */
function searchTarget(node: IrNode): string {
  for (const actions of Object.values(node.bindings)) {
    for (const action of actions) {
      const target = action.target;
      if (typeof target === 'string') return target;
    }
  }
  return '';
}

function searchMatch(node: IrNode): string {
  for (const actions of Object.values(node.bindings)) {
    for (const action of actions) {
      const match = action.match;
      if (typeof match === 'string') return match;
    }
  }
  return 'text';
}

/**
 * Render one node: a block module's renderer first, then the core renderer,
 * falling back to an empty string for an unregistered type.
 */
export function renderNode(node: IrNode, context: RenderContext): string {
  const module = context.registry.modules.get(node.type);
  if (module !== undefined) return module.render(node, context);
  const renderer = RENDERERS[node.type] ?? NO_OP_RENDERER;
  return renderer(node, context);
}

/** True when a renderer exists for the type. */
export function hasRenderer(type: string, registry: BlockRegistry = DEFAULT_REGISTRY): boolean {
  return registry.modules.has(type) || RENDERERS[type] !== undefined;
}

export { element, nodeAttributes };
