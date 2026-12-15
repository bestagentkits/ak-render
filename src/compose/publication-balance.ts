import type { PublicationStory } from './publication-slots.js';

/**
 * Front-page column balance, decided from the content alone so the same input
 * always yields the same page. Each block's printed area is estimated from its
 * text; a column's height is its blocks' area over the column's share of the
 * row. The shares are the editorial-layout grid: 46/30/24 with three columns
 * (desktop) and 60/40 for lead and secondary (tablet, the rail drops below).
 * The weights are relative areas fitted on the newspaper theme; only their
 * ratios matter, so they hold across widths that scale type evenly.
 */

const THREE_COLUMNS = [46, 30, 24] as const;
const TWO_COLUMNS = [60, 40] as const;

/** One placed block's estimated area, in arbitrary but shared units. */
export interface Estimate {
  area: number;
  /** A picture grows with its column, not with its text. */
  picture: boolean;
}

export function storyEstimate(story: PublicationStory, lead: boolean): Estimate {
  const text = (story.summary?.length ?? 0) + (story.body?.length ?? 0);
  return {
    area:
      70 +
      (lead ? 1.3 : 0.3) * story.title.length +
      0.3 * text +
      (story.author === undefined ? 0 : 10),
    picture: story.image !== undefined,
  };
}

export function briefsEstimate(items: readonly PublicationStory[]): Estimate {
  const chars = items.reduce(
    (sum, item) => sum + item.title.length + (item.summary?.length ?? 0),
    0,
  );
  return { area: 20 + 12 * items.length + 0.22 * chars, picture: false };
}

export function listEstimate(texts: readonly string[]): Estimate {
  const chars = texts.reduce((sum, text) => sum + text.length, 0);
  return { area: 20 + 20 * texts.length + 0.25 * chars, picture: false };
}

function height(column: readonly Estimate[], share: number): number {
  // Text area spreads over the column; a picture is about 3:5 of the column
  // width (one share point is about 11px at 1440 and one height unit 90px).
  return column.reduce(
    (sum, block) => sum + block.area / share + (block.picture ? 0.07 * share : 0),
    0,
  );
}

function spread(heights: readonly number[]): number {
  const longest = Math.max(...heights);
  return longest === 0 ? 0 : 1 - Math.min(...heights) / longest;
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
        const wide = [height(first, THREE_COLUMNS[0]), height(second, THREE_COLUMNS[1])];
        const score = Math.max(
          spread(third.length === 0 ? wide : [...wide, height(third, THREE_COLUMNS[2])]),
          spread([height(first, TWO_COLUMNS[0]), height(second, TWO_COLUMNS[1])]),
        );
        if (score < bestScore) {
          bestScore = score;
          best = { toLead, toRail, insights: place };
        }
      }
    }
  }
  return best;
}
