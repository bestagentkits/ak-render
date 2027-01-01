/**
 * Story: one article of an editorial page. Its prominence picks the type scale
 * and the treatment; the compiler decides the rest. A story is an <article>
 * named by its headline, so it stays navigable out of its layout slot.
 */

import { numberMarks } from '../../data/number-marks.js';
import type { IrNode } from '../../ir.js';
import type { BlockModule } from '../../registry/block-module.js';
import {
  anchorProps,
  enumStr,
  semantic,
  str as strProp,
  txt,
  urlProp,
} from '../../registry/define-helpers.js';
import { annotationProps, entryNotes, statusFlags } from '../../render/annotations.js';
import {
  blockedReason,
  element,
  nestedHeadingLevel,
  nodeAttributes,
  resolveMedia,
  stringProp,
} from '../../render/block-helpers.js';
import { type ChromeKey, chromeFor } from '../../render/chrome-strings.js';
import { citeIds, citesProp, sourceChips } from '../../render/citations.js';
import { escapeAttribute, escapeText, inlineHtml, inlineParagraphs } from '../../render/escape.js';
import type { RenderContext } from '../../render/render-context.js';
import { signalList, signalProps } from '../../render/signals.js';
import {
  STORY_CHART_MARKUP,
  STORY_EXHIBIT_MARKUP,
  STORY_KPI_ATTRIBUTE,
} from '../../render/story-exhibit-styles.js';
import { anchor, keepTokensWhole } from './editorial-helpers.js';

/** The blocks that can illustrate a story. */
const EXHIBIT_TYPES = [
  'chart',
  'stats',
  'data-table',
  'quote',
  'benchmark-comparison',
  'kpi',
  'image',
  'callout',
  'text',
];

/**
 * A body that opens with a label ("Why it matters: …") takes no drop cap: the
 * raised letter would split the label's first word.
 */
function openingMark(paragraph: string): string {
  const words = paragraph.replace(/<[^>]*>/gu, '');
  return /^[^.!?:]{2,40}:(?:\s|$)/u.test(words) ? ' data-ak-opening="label"' : '';
}

function citations(node: IrNode, context: RenderContext): string {
  const cites = citeIds(node.props.cites);
  if (cites.length === 0) return '';
  const sources = chromeFor(context.ir.meta.locale)('Sources');
  return `<p class="ak-story-cites"><span class="ak-story-cites-label">${sources}</span> ${sourceChips(cites, context)}</p>`;
}

function exhibits(node: IrNode, context: RenderContext): string {
  const blocks = context.renderChildren(node);
  const holds = (type: string): boolean =>
    node.children.some((id) => context.byId(id)?.type === type);
  const marked = holds('chart') ? STORY_CHART_MARKUP : STORY_EXHIBIT_MARKUP;
  const opening = holds('kpi') ? `${marked} ${STORY_KPI_ATTRIBUTE}` : marked;
  return blocks === '' ? '' : `<div ${opening}>${blocks}</div>`;
}

function photo(node: IrNode, context: RenderContext): string {
  const source = stringProp(node, 'image');
  if (source === '') return '';
  const alt = stringProp(node, 'alt');
  const caption = stringProp(node, 'caption');
  const credit = stringProp(node, 'credit');
  const resolved = resolveMedia(source, context.ir.policy.network, 'images');
  const chrome = chromeFor(context.ir.meta.locale);
  const picture = resolved.allowed
    ? `<img src="${escapeAttribute(resolved.src)}" alt="${escapeAttribute(alt)}" loading="lazy" decoding="async" />`
    : `<p class="ak-story-photo-fallback"><strong>${escapeText(alt)}</strong> <span>${chrome('Remote image not loaded: {reason}.', { reason: chrome(blockedReason(context.ir.policy.network, 'images') as ChromeKey) })}</span></p>`;
  const text = [
    caption === '' ? '' : inlineHtml(node.props.caption),
    credit === '' ? '' : `<span class="ak-story-credit">${escapeText(credit)}</span>`,
  ]
    .filter((part) => part !== '')
    .join(' ');
  return `<figure class="ak-story-photo">${picture}${text === '' ? '' : `<figcaption>${text}</figcaption>`}</figure>`;
}

export const storyBlock: BlockModule = {
  definition: semantic({
    type: 'story',
    category: 'content',
    tags: ['article', 'news', 'headline', 'newspaper'],
    useCases: ['newspaper article', 'lead story', 'brief'],
    purpose: 'An editorial story: kicker, headline, source, optional photo, summary and body.',
    summary:
      'Story: `title`, `prominence` lead|feature|brief, `category`, `source`, `summary`, `body`, `image`, `cites`.',
    props: {
      title: strProp({ required: true, maxLength: 240 }),
      prominence: enumStr(['lead', 'feature', 'brief'], {
        default: 'feature',
        description: 'Sets the type scale: lead is the front-page story, brief the smallest.',
      }),
      category: strProp({ maxLength: 60, description: 'Small kicker above the headline.' }),
      source: strProp({ maxLength: 120 }),
      byline: strProp({ maxLength: 120 }),
      meta: strProp({
        maxLength: 120,
        description: 'Supplied extra line, e.g. engagement counts.',
      }),
      summary: txt({ maxLength: 600, description: 'Standfirst under the headline.' }),
      body: txt({
        maxLength: 6000,
        description:
          'Story text; blank lines split paragraphs. A lead story opens with a drop cap, unless its body opens with a label.',
      }),
      href: urlProp({ description: 'Makes the headline a link.' }),
      image: urlProp({ asset: 'images', description: 'Local photo or allowlisted URL.' }),
      alt: strProp({
        maxLength: 300,
        description: 'Required when image is set; empty marks it decorative.',
      }),
      caption: txt({ maxLength: 300 }),
      credit: strProp({ maxLength: 120, description: 'Photo credit, shown after the caption.' }),
      cites: citesProp('Ids of `references` entries the story draws on; each links to #ref-<id>.'),
      ...annotationProps,
      ...signalProps,
      ...anchorProps,
    },
    // Written as `blocks`: what illustrates the story, in the order written.
    slots: { children: { accepts: EXHIBIT_TYPES, min: 0, max: 4 } },
    network: 'optional',
    assets: ['media'],
    runtimeFeatures: ['story'],
    a11y: 'An <article> labelled by its headline (<h2>, or <h3> inside a titled section); titles of its blocks sit one level below; the photo keeps its alt text and a figcaption.',
  }),
  check: (node, { bag }) => {
    if (typeof node.props.image === 'string' && typeof node.props.alt !== 'string') {
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: `${node.path}.alt`,
        nodeId: node.id,
        message: 'a story image needs alt text (an empty string marks it decorative)',
      });
    }
  },
  render: (node, context) => {
    const prominence = stringProp(node, 'prominence', 'feature');
    const titleId = `${node.id}-title`;
    const title = escapeText(stringProp(node, 'title'));
    const href = stringProp(node, 'href');
    const category = stringProp(node, 'category');
    const source = stringProp(node, 'source');
    const byline = stringProp(node, 'byline');
    const meta = stringProp(node, 'meta');
    const summary = stringProp(node, 'summary');
    const paragraphs = inlineParagraphs(node.props.body);
    // Each " · " part of the supplied meta is its own item, so a wrap falls
    // between items and the separator stays with the item it follows.
    const byLine = [source, byline, ...meta.split(/\s+\u00b7\s+/u)].filter((part) => part !== '');
    const level = nestedHeadingLevel(node, context.byId);
    const chrome = chromeFor(context.ir.meta.locale);
    return element(
      'article',
      nodeAttributes(node, {
        class: 'ak-block ak-story',
        'data-prominence': prominence,
        'aria-labelledby': titleId,
      }),
      [
        category === '' ? '' : `<p class="ak-story-kicker">${escapeText(category)}</p>`,
        `<h${level} class="ak-story-title" id="${escapeAttribute(titleId)}">${href === '' ? title : anchor(href, title)}</h${level}>`,
        statusFlags(node.props, chrome),
        byLine.length === 0
          ? ''
          : `<p class="ak-story-meta">${byLine.map((part) => `<span>${keepTokensWhole(escapeText(part))}</span>`).join(' ')}</p>`,
        summary === '' ? '' : `<p class="ak-story-summary">${inlineHtml(node.props.summary)}</p>`,
        photo(node, context),
        exhibits(node, context),
        paragraphs.length === 0
          ? ''
          : `<div class="ak-story-body">${paragraphs
              .map((part, index) => `<p${index === 0 ? openingMark(part) : ''}>${part}</p>`)
              .join('')}</div>`,
        entryNotes(node.props, chrome),
        signalList(node.props, chrome, numberMarks(context.ir.meta.locale)),
        citations(node, context),
      ].join(''),
    );
  },
};
