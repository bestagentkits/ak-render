/**
 * Front-page column balance of a composed publication: where top stories and
 * takeaways go so the editorial-layout columns come out most even. The height
 * estimates are the ones the layout block uses (blocks/editorial/column-balance.ts).
 */

import {
  digestEstimate,
  type Estimate,
  type Exhibit,
  layoutSpread,
  listEstimate as listHeight,
  storyHeight,
} from '../blocks/editorial/column-balance.js';
import type { PublicationStory } from './publication-slots.js';

export type { Estimate };

/** The blocks the composer gives a story, as the layout block will read them. */
function exhibits({ figures, compare, quote }: PublicationStory): Exhibit[] {
  return [
    ...(figures === undefined ? [] : [{ type: 'stats' as const, items: figures.length }]),
    ...(compare === undefined ? [] : [{ type: 'chart' as const, labels: compare.items.length }]),
    ...(quote === undefined ? [] : [{ type: 'quote' as const, chars: quote.text.length }]),
  ];
}

export function storyEstimate(story: PublicationStory, lead: boolean): Estimate {
  return storyHeight(
    {
      title: story.title.length,
      text: (story.summary?.length ?? 0) + (story.body?.length ?? 0),
      body: story.body !== undefined,
      picture: story.image !== undefined,
      notes: [story.why, story.caveat].flatMap((note) => note?.length ?? []),
      flagged: story.status !== undefined,
      signals: story.signals?.length ?? 0,
      exhibits: exhibits(story),
    },
    lead,
  );
}

export function briefsEstimate(items: readonly PublicationStory[]): Estimate {
  const chars = items.reduce(
    (sum, item) => sum + item.title.length + (item.summary?.length ?? 0),
    0,
  );
  return digestEstimate(items.length, chars);
}

export function listEstimate(texts: readonly string[]): Estimate {
  return listHeight(
    texts.length,
    texts.reduce((sum, text) => sum + text.length, 0),
  );
}

export interface FrontPagePlan {
  /** Top stories placed under the lead story: the first `toLead` of them. */
  toLead: number;
  /** Top stories placed in the rail under the briefs: the last `toRail` of them. */
  toRail: number;
  /** Where the takeaways go, if there are any. */
  insights: 'lead' | 'secondary' | 'rail';
}

/**
 * The placement whose worst column spread, over the three-column and the
 * two-column grid, is smallest. Top stories keep their order: a prefix joins
 * the lead, the rest stay in the secondary column (at least one), and a suffix
 * may close the rail. Ties keep the earliest candidate, which moves the fewest
 * stories, so a page that is already balanced is left as it is.
 */
export function planFrontPage(
  lead: readonly Estimate[],
  tops: readonly Estimate[],
  briefs: Estimate | undefined,
  insights: Estimate | undefined,
): FrontPagePlan {
  const places: FrontPagePlan['insights'][] =
    insights === undefined
      ? ['rail']
      : briefs === undefined
        ? ['lead', 'secondary']
        : ['rail', 'secondary', 'lead'];
  let best: FrontPagePlan = { toLead: 0, toRail: 0, insights: places[0] ?? 'rail' };
  let bestScore = Number.POSITIVE_INFINITY;
  const maxRail = briefs === undefined ? 0 : tops.length - 1;
  for (let toRail = 0; toRail <= maxRail; toRail += 1) {
    for (let toLead = 0; toLead + toRail < tops.length; toLead += 1) {
      for (const place of places) {
        const columns: Estimate[][] = [
          [...lead, ...tops.slice(0, toLead)],
          tops.slice(toLead, tops.length - toRail),
          briefs === undefined ? [] : [briefs, ...tops.slice(tops.length - toRail)],
        ];
        if (insights !== undefined) {
          columns[place === 'lead' ? 0 : place === 'secondary' ? 1 : 2]?.push(insights);
        }
        const [first = [], second = [], third = []] = columns;
        const score = layoutSpread(first, second, third);
        if (score < bestScore) {
          bestScore = score;
          best = { toLead, toRail, insights: place };
        }
      }
    }
  }
  return best;
}
