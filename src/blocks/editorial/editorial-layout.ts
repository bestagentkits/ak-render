/**
 * Editorial layout: a broadsheet composition of semantic regions. The author
 * names what each region holds (rail, lead, secondary, aside); the compiler
 * owns the columns, rules and breakpoints. Regions stay in reading order in the
 * DOM at every width, so no column is reordered with CSS. With a rail, the
 * secondary blocks run under the lead in its column.
 */

import type { IrNode } from '../../ir.js';
import type { JsonValue } from '../../json.js';
import type { BlockModule } from '../../registry/block-module.js';
import { anchorProps, blocks, define, enumStr, str } from '../../registry/define-helpers.js';
import { entryStatuses } from '../../render/annotations.js';
import { element, nodeAttributes, stringProp } from '../../render/block-helpers.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { escapeAttribute, inlineParagraphs } from '../../render/escape.js';
import type { RenderContext } from '../../render/render-context.js';
import { entrySignals } from '../../render/signals.js';
import {
  digestEstimate,
  type Estimate,
  type Exhibit,
  listEstimate,
  storiesUnderLead,
  storyHeight,
} from './column-balance.js';
import { RAIL_MARKUP } from './summary-styles.js';

/** Characters a rich-text prop prints, markup left out. */
function printed(value: unknown): number {
  return inlineParagraphs(value as JsonValue)
    .join('')
    .replace(/<[^>]*>/gu, '').length;
}

const count = (value: unknown): number => (Array.isArray(value) ? value.length : 0);

/** The height-bearing part of a block a story holds. */
/** Chart kinds whose narrow drawing is one row per category. */
const ROW_CHARTS: ReadonlySet<string> = new Set([
  'bar',
  'stacked-bar',
  'stacked-bar-100',
  'funnel',
  'progress',
]);

function exhibit(node: IrNode): Exhibit | undefined {
  switch (node.type) {
    case 'stats':
    case 'kpi':
      return { type: node.type, items: count(node.props.items) };
    case 'chart': {
      const kind = stringProp(node, 'kind');
      return {
        type: 'chart',
        // Bound charts name their categories in the rows, so a middling count.
        labels: count(node.props.labels) || 6,
        series: kind === 'bar' ? count(node.props.series) || 1 : 1,
        plot: !ROW_CHARTS.has(kind),
      };
    }
    case 'data-table':
      return { type: 'data-table', rows: node.data?.rows.length ?? 0 };
    case 'benchmark-comparison':
      return { type: 'benchmark-comparison', rows: count(node.props.metrics) };
    case 'quote':
    case 'callout':
    case 'text':
      return { type: node.type, chars: printed(node.props.text) };
    case 'image':
      return { type: 'image' };
    default:
      return undefined;
  }
}

function storyBlockHeight(story: IrNode, lead: boolean, context: RenderContext): Estimate {
  return storyHeight(
    {
      title: stringProp(story, 'title').length,
      text: printed(story.props.summary) + printed(story.props.body),
      body: story.props.body !== undefined,
      picture: stringProp(story, 'image') !== '',
      notes: [printed(story.props.why), printed(story.props.caveat)].filter((chars) => chars > 0),
      flagged: entryStatuses(story.props.status).length > 0,
      signals: entrySignals(story.props.signals).length,
      exhibits: story.children.flatMap((id) => {
        const child = context.byId(id);
        return (child && exhibit(child)) ?? [];
      }),
    },
    lead,
  );
}

/** A column that holds only stories has a height that can be told from their text. */
function estimates(
  ids: readonly string[],
  context: RenderContext,
  lead: boolean,
): Estimate[] | undefined {
  const out: Estimate[] = [];
  for (const [index, id] of ids.entries()) {
    const story = context.byId(id);
    if (story?.type !== 'story' || story.when !== undefined) return undefined;
    out.push(storyBlockHeight(story, lead && index === 0, context));
  }
  return out;
}

/** The rail mixes digests, lists and stories; anything else counts as running text. */
function railEstimate(node: IrNode, context: RenderContext): Estimate {
  if (node.type === 'story') return storyBlockHeight(node, false, context);
  const items = Array.isArray(node.props.items) ? node.props.items : [];
  const chars = items.reduce<number>((sum, item) => {
    if (typeof item === 'string') return sum + item.length;
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return sum;
    return sum + printed(item.title) + printed(item.text);
  }, 0);
  if (node.type === 'digest-list') return digestEstimate(items.length, chars);
  const own = items.length === 0 ? printed(node.props.text) : chars;
  return listEstimate(items.length, own);
}

/** Secondary stories that go under a lead too short to hold its column. */
function headsToMove(
  leadIds: readonly string[],
  secondaryIds: readonly string[],
  asideIds: readonly string[],
  context: RenderContext,
): number {
  if (secondaryIds.length < 2) return 0;
  const lead = estimates(leadIds, context, true);
  const secondary = estimates(secondaryIds, context, false);
  if (lead === undefined || secondary === undefined) return 0;
  const rail = asideIds.flatMap((id) => {
    const node = context.byId(id);
    return node === undefined ? [] : [railEstimate(node, context)];
  });
  return storiesUnderLead(lead, secondary, rail);
}

export const editorialLayoutBlock: BlockModule = {
  definition: define({
    type: 'editorial-layout',
    category: 'layout',
    tags: ['broadsheet', 'columns', 'newspaper', 'responsive'],
    useCases: ['newspaper front page', 'lead with rail'],
    purpose: 'Broadsheet composition: lead, secondary and aside regions with column rules.',
    summary:
      'Editorial layout: `lead`, `secondary` and `aside` block lists; three columns wide, one when narrow.',
    props: {
      variant: enumStr(['broadsheet'], { default: 'broadsheet' }),
      // Declared before `lead`: the order of these slots is their reading order.
      rail: blocks({ maxItems: 4, description: 'Left summary column, read first.' }),
      lead: blocks({ required: true, maxItems: 6, description: 'Widest column: the lead story.' }),
      secondary: blocks({ maxItems: 8, description: 'Middle column: features.' }),
      aside: blocks({ maxItems: 8, description: 'Right rail: briefs, lists.' }),
      label: str({ maxLength: 80, description: 'Accessible name of the aside.' }),
      ...anchorProps,
    },
    runtimeFeatures: ['broadsheet'],
    a11y: 'Regions follow rail, lead, secondary, aside in the DOM; the aside is a labelled <aside>.',
  }),
  render: (node, context) => {
    const leadIds = node.slots?.lead ?? [];
    const secondaryIds = node.slots?.secondary ?? [];
    const railed = (node.slots?.rail ?? []).length > 0;
    // With a rail, one column holds the lead and everything secondary under it.
    const moved = railed
      ? secondaryIds.length
      : headsToMove(leadIds, secondaryIds, node.slots?.aside ?? [], context);
    const column = (ids: readonly string[]): string =>
      context.renderChildren({ ...node, children: [...ids] });
    const lead = column([...leadIds, ...secondaryIds.slice(0, moved)]);
    const secondary = column(secondaryIds.slice(moved));
    const aside = context.renderSlot(node, 'aside');
    const rail = context.renderSlot(node, 'rail');
    const label = stringProp(node, 'label', chromeFor(context.ir.meta.locale)('Briefs'));
    return element(
      'div',
      nodeAttributes(node, {
        class: 'ak-block ak-broadsheet',
        'data-variant': stringProp(node, 'variant', 'broadsheet'),
        'data-regions': [
          rail === '' ? '' : 'rail',
          'lead',
          secondary === '' ? '' : 'secondary',
          aside === '' ? '' : 'aside',
        ]
          .filter((region) => region !== '')
          .join(' '),
      }),
      [
        rail === '' ? '' : `<div ${RAIL_MARKUP}>${rail}</div>`,
        `<div class="ak-bs-lead">${lead}</div>`,
        secondary === '' ? '' : `<div class="ak-bs-secondary">${secondary}</div>`,
        aside === ''
          ? ''
          : `<aside class="ak-bs-aside" aria-label="${escapeAttribute(label)}">${aside}</aside>`,
      ].join(''),
    );
  },
};
