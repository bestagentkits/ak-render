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
}

export function storyHeight(story: StoryText, lead: boolean): Estimate {
  return {
    fixed: (lead ? 184 : 172) + (story.body ? 44 : 0),
    flow: (lead ? 454 : 200) * story.title + 172 * story.text,
    picture: story.picture,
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
