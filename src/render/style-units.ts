/**
 * Shared CSS fragments for feature sheets: the transition shorthand, motion
 * timings and the spacing unit, plus the quiet disclosure summary. Feature
 * sheets in `src/render/` and in block modules both build on them.
 */

export const TRANSITION = 'transition:var(--ak-transition)';

/**
 * The quiet disclosure summary: a mono label with a chevron that turns when the
 * `<details>` opens. A chart's data table and an adapter diagram's text
 * description both sit behind one.
 */
export function disclosureSummary(details: string): string {
  return `${details} summary{display:inline-flex;align-items:center;gap:.55em;cursor:pointer;list-style:none;font-family:var(--ak-font-mono);font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--ak-color-text-muted);${TRANSITION}}
${details} summary::-webkit-details-marker{display:none}
${details} summary::before{content:"";width:.42em;height:.42em;border-right:1.5px solid currentColor;border-bottom:1.5px solid currentColor;transform:rotate(-45deg);${TRANSITION}}
${details}[open] summary::before{transform:rotate(45deg)}
${details} summary:hover{color:var(--ak-color-accent)}
${details}[open] summary{margin-bottom:calc(var(--ak-space-unit) * 1.5)}`;
}

/**
 * The size of a `stats` figure at each width, for the theme and for the
 * headline metrics dialect. A figure too long for its cell is capped by these,
 * so the sheets that set them read them from here.
 */
export const STAT_FIGURE = 'calc(var(--ak-font-size-base) * pow(var(--ak-font-scale),3.6))';
export const STAT_FIGURE_WIDE = 'calc(var(--ak-font-size-base) * pow(var(--ak-font-scale),4.4))';
export const STAT_FIGURE_PHONE = 'calc(var(--ak-font-size-base) * 1.85)';
export const STAT_HEADLINE = 'calc(var(--ak-font-size-base) * pow(var(--ak-font-scale),4.6))';
export const STAT_HEADLINE_PHONE = 'calc(var(--ak-font-size-base) * 2.2)';

/**
 * Set on `<html>` by a capture that holds the whole page in one image (see
 * `withStillMark`). Nothing in such an image can be scrolled to, so a sheet that
 * keeps part of itself behind a scroll position opens it under this mark.
 */
export const STILL_MARK = 'data-ak-still';

/**
 * Set by the exporter on a table or flow it has measured, on screen and on paper
 * (see `fitStill`). What carries one is laid out by the level it records, and no
 * longer by the rules for a surface nothing measured.
 */
export const STILL_FIT = 'data-ak-still-fit';
export const PAPER_FIT = 'data-ak-paper-fit';

/** Scopes a rule to a page that is read, not captured whole. Adds no specificity. */
export const WHEN_READ = `:where(html:not([${STILL_MARK}]))`;

/**
 * Rules for a still: under `scope` no chart or table keeps a side of itself
 * behind a sideways scroll. A chart is drawn at the width it has, as in print,
 * and a table wraps, whatever in a cell was held to one line included. The
 * tables that `squeezed` selects also give up cell padding, heading tracking and
 * the sort mark, for the columns where wrapping alone is not enough. A table the
 * exporter has measured takes neither.
 */
export function wholeInStill(scope: string, squeezed: string): string {
  const still = `html[${STILL_MARK}]`;
  const cells = `${still} ${scope} .ak-table-wrap:not([${STILL_FIT}]) :is(th,td)`;
  const tight = `${still} ${squeezed}:not([${STILL_FIT}] *)`;
  // Named by attribute: the chart feature is told by its class selector, and a
  // page without a chart must not seem to carry its sheet.
  const drawing = `${still} ${scope} [class~="ak-chart-canvas"]>svg`;
  return `@media screen{${drawing}{min-width:0!important}${cells},${cells} *{white-space:normal;overflow-wrap:anywhere}${tight} :is(th,td){padding-inline:calc(var(--ak-space-unit) * .5)}${tight} thead th{letter-spacing:0}${tight} .ak-dt-sort-icon{display:none}}`;
}

export const EASE_OUT = 'cubic-bezier(.16,1,.3,1)';
export const SLOW = 'calc(var(--ak-motion-duration) * 4)';
export const MID = 'calc(var(--ak-motion-duration) * 1.6)';
export const UNIT = (n: number) => `calc(var(--ak-space-unit) * ${n})`;

/** The page's own mono label: the size of a story's kicker, not of its text. */
export const PAGE_LABEL =
  'font-family:var(--ak-font-mono);font-size:.72rem;line-height:1.5;letter-spacing:.08em;text-transform:uppercase';

/** Keeps a page's rhythm off a deck slide, which is fitted to its own spacing. */
export const OFF_SLIDE = ':where(:not(.ak-slide *))';

/** The smallest words on a deck slide, which is read from across a room. */
export const SLIDE_LABEL_SIZE = 'font-size:.85rem';

/**
 * Rules off a story from one before it that holds `held`, so the next kicker and
 * headline never read as the caption of its last note or exhibit. Only columns
 * read top to bottom take the rule: an aside set two across would step its
 * second story down.
 */
export function storySeparator(held: string): string {
  const next = `.ak-story:has(> ${held}) + .ak-story${OFF_SLIDE}`;
  const rule = `{padding-top:${UNIT(3)};border-top:var(--ak-border-width) solid var(--ak-color-border)}`;
  return [
    `:is(.ak-main,.ak-section,.ak-stack,.ak-bs-lead,.ak-bs-secondary) > ${next}${rule}`,
    `.ak-broadsheet:not([data-regions~="secondary"],[data-regions~="rail"]) > .ak-bs-aside > ${next}${rule}`,
    `@media (min-width:1100px),(max-width:699px){.ak-bs-aside > ${next}${rule}}`,
  ].join('\n');
}

/** One rule per value of an integer attribute, e.g. `[data-ak-pct="42"]{width:42%}`. */
export function steppedRules(
  selector: string,
  attribute: string,
  property: string,
  step: number,
): string {
  const rules: string[] = [];
  for (let value = 0; value <= 100; value += step) {
    rules.push(`${selector}[${attribute}="${value}"]{${property}:${value}%}`);
  }
  return rules.join('');
}
