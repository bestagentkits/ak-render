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
