/**
 * Front-page column heights, estimated from text alone so the same input always
 * yields the same page. A block is a part that stays the same height in any
 * column (kicker, headline rules, meta line, padding) plus text that reflows:
 * the narrower the column, the taller. The weights are pixels fitted on the
 * newspaper theme, and the composer and the layout block share them, so a plan
 * the composer made is never second-guessed at render time.
 */

/** The editorial-layout grid at a 1440px desktop: with a rail, and without. */
export const THREE_COLUMNS = [609, 364, 305] as const;
export const TWO_COLUMNS = [657, 438] as const;
/** With a rail: the column holding the lead and what follows it, then the aside. */
export const RAILED_COLUMNS = [628, 290] as const;
/** Lead and secondary on a tablet, where any rail drops below them. */
export const TABLET_COLUMNS = [441, 294] as const;

/** One placed block's estimated height: `fixed + flow / column width`. */
export interface Estimate {
  fixed: number;
  flow: number;
  /** A picture grows with its column, not with its text. */
  picture: boolean;
}

export interface StoryText {
  /** Characters of the headline. */
  title: number;
  /** Characters of standfirst and body together. */
  text: number;
  /** Whether a body follows the standfirst as its own paragraph. */
  body: boolean;
  picture: boolean;
  /** Characters of each note under the body: why it matters, the caveat. */
  notes?: readonly number[];
  /** Whether status flags sit under the headline. */
  flagged?: boolean;
  /** Signals listed under the notes. */
  signals?: number;
  /** The blocks the story holds. */
  exhibits?: readonly Exhibit[];
}

/** A block a story holds, as far as its height depends on it. */
export type Exhibit =
  | { type: 'stats' | 'kpi'; items: number }
  /** `series` draws one labelled row per value; `plot` is a fixed drawing. */
  | { type: 'chart'; labels: number; series?: number; plot?: boolean }
  | { type: 'data-table' | 'benchmark-comparison'; rows: number }
  | { type: 'quote' | 'callout' | 'text'; chars: number }
  | { type: 'image' };

type Part = Pick<Estimate, 'fixed' | 'flow'>;

/** A part whose height in the widest and in the narrowest column is known. */
function between(wide: number, narrow: number): Part {
  const [widest, , narrowest] = THREE_COLUMNS;
  const flow = (narrow - wide) / (1 / narrowest - 1 / widest);
  return { fixed: wide - flow / widest, flow };
}

function exhibitPart(exhibit: Exhibit): Part {
  switch (exhibit.type) {
    // Figures run four across in the widest column and two in the narrowest,
    // metric cards two and one.
    case 'stats':
      return between(
        16 + 134 * Math.ceil(exhibit.items / 4),
        16 + 134 * Math.ceil(exhibit.items / 2),
      );
    case 'kpi':
      return between(8 + 128 * Math.ceil(exhibit.items / 2), 8 + 128 * exhibit.items);
    // A story shows the narrow drawing: rows that grow with the categories and
    // series, or a plot of about one height.
    case 'chart': {
      const row = 27 + 27 * Math.min(exhibit.series ?? 1, 3);
      return { fixed: exhibit.plot ? 430 : 150 + row * Math.min(exhibit.labels, 12), flow: 0 };
    }
    case 'data-table':
      return { fixed: 50 + 55 * exhibit.rows, flow: 0 };
    case 'benchmark-comparison':
      return { fixed: 158 + 55 * exhibit.rows, flow: 0 };
    case 'quote':
      return { fixed: 60, flow: 290 * exhibit.chars };
    case 'callout':
      return { fixed: 130, flow: 260 * exhibit.chars };
    case 'text':
      return { fixed: 30, flow: 180 * exhibit.chars };
    case 'image':
      return { fixed: 16, flow: 0 };
  }
}

/** What a story carries around its text: flags, notes, signals and blocks. */
function extraParts(story: StoryText): Part[] {
  const signals = story.signals ?? 0;
  return [
    ...(story.flagged ? [{ fixed: 32, flow: 0 }] : []),
    ...(story.notes ?? []).map((chars) => ({ fixed: 70, flow: 170 * chars })),
    // Two signals to a line in the widest column, one in the narrowest.
    ...(signals === 0 ? [] : [between(12 + 26 * Math.ceil(signals / 2), 12 + 26 * signals)]),
    ...(story.exhibits ?? []).map(exhibitPart),
  ];
}

export function storyHeight(story: StoryText, lead: boolean): Estimate {
  // A second picture grows with its column too; one of them is counted that
  // way and the rest at a column's middle width.
  const images = (story.exhibits ?? []).filter((exhibit) => exhibit.type === 'image').length;
  const spare = Math.max(0, images - (story.picture ? 0 : 1));
  const extras = extraParts(story);
  return {
    fixed: extras.reduce(
      (sum, part) => sum + part.fixed,
      (lead ? 184 : 172) + (story.body ? 44 : 0) + 220 * spare,
    ),
    flow: extras.reduce(
      (sum, part) => sum + part.flow,
      (lead ? 454 : 200) * story.title + 172 * story.text,
    ),
    picture: story.picture || images > 0,
  };
}

/** A digest of short items, each a headline and a line or two. */
export function digestEstimate(items: number, chars: number): Estimate {
  return { fixed: 55 + 54 * items, flow: 173 * chars, picture: false };
}

/** A list of takeaways, each a few lines of running text. */
export function listEstimate(items: number, chars: number): Estimate {
  return { fixed: 45 + 18 * items, flow: 336 * chars, picture: false };
}

const GAP = 24;

export function columnHeight(column: readonly Estimate[], width: number): number {
  return column.reduce(
    (sum, block) =>
      sum + GAP + block.fixed + block.flow / width + (block.picture ? 0.6 * width : 0),
    0,
  );
}

/** How far the shortest column falls short of the longest, from 0 to 1. */
export function spread(heights: readonly number[]): number {
  const longest = Math.max(...heights);
  return longest === 0 ? 0 : 1 - Math.min(...heights) / longest;
}

/**
 * The worst column spread a placement shows on a desktop or a tablet. The rail
 * is a third desktop column; below that width it drops under the other two.
 */
export function layoutSpread(
  lead: readonly Estimate[],
  secondary: readonly Estimate[],
  rail: readonly Estimate[],
): number {
  const pair = (widths: Widths): [number, number] => [
    columnHeight(lead, widths[0]),
    columnHeight(secondary, widths[1]),
  ];
  const desktop =
    rail.length === 0
      ? pair(TWO_COLUMNS)
      : [...pair(THREE_COLUMNS), columnHeight(rail, THREE_COLUMNS[2])];
  return Math.max(spread(desktop), spread(pair(TABLET_COLUMNS)));
}

type Widths = readonly [number, number, ...number[]];

/** A lead column this much shorter than its neighbour leaves a hole a reader sees. */
const GROSS_SPREAD = 0.4;

/**
 * How many stories from the head of the secondary column belong under the lead.
 * Moving a head keeps the reading order. A page already in reasonable balance is
 * left as its author wrote it, and the secondary column keeps at least one story.
 */
export function storiesUnderLead(
  lead: readonly Estimate[],
  secondary: readonly Estimate[],
  rail: readonly Estimate[] = [],
): number {
  const score = (moved: number): number =>
    layoutSpread([...lead, ...secondary.slice(0, moved)], secondary.slice(moved), rail);
  // A long lead beside a short secondary is not this fix's case.
  const desktop: Widths = rail.length === 0 ? TWO_COLUMNS : THREE_COLUMNS;
  const heights = (widths: Widths): [number, number] => [
    columnHeight(lead, widths[0]),
    columnHeight(secondary, widths[1]),
  ];
  const [leadHeight, secondaryHeight] = heights(desktop);
  if (leadHeight >= secondaryHeight) return 0;
  // Only a lead far shorter than its neighbour is a hole. The rail never asks
  // for a move; it only helps choose one.
  const gap = Math.max(spread(heights(desktop)), spread(heights(TABLET_COLUMNS)));
  if (gap <= GROSS_SPREAD) return 0;
  let best = 0;
  for (let moved = 1; moved < secondary.length; moved += 1) {
    if (score(moved) < score(best)) best = moved;
  }
  return best;
}
