/**
 * Sheets for the summary parts of the editorial blocks: the three
 * `digest-list` variants, the links of a plain digest list and the
 * `editorial-layout` rail. Each is a feature of its own, turned on by the markup that needs it, so a page that uses none of
 * them carries none of their rules.
 *
 * - `broadsheet-rail`: a summary column before the lead. Three columns from
 *   1100px; from 700px the rail sits beside the lead and the aside goes below;
 *   one column under that. Nothing is reordered with CSS.
 * - `digest-highlights`: numbered links to the entries of the page.
 * - `digest-ranked`: a ranked list whose bars measure each item against the
 *   largest value in the same list.
 * - `digest-briefs`: a strip of short items, each under its own rule.
 * - `digest-links`: touch targets for the headline links of a plain list.
 */

import type { FeatureModule } from '../../registry/block-module.js';
import { steppedRules, UNIT as unit } from '../../render/style-units.js';

export const DIGEST_VARIANTS = ['briefs', 'highlights', 'ranked'] as const;
export type DigestVariant = (typeof DIGEST_VARIANTS)[number];

/** Opens the rail of an editorial layout. */
export const RAIL_MARKUP = 'class="ak-bs-rail"';
/** Marks a digest list that takes a variant. */
export const digestMarkup = (variant: DigestVariant): string => `data-ak-digest="${variant}"`;
/** Marks a plain digest list that holds a headline link. */
export const DIGEST_LINKS_MARKUP = 'data-ak-linked="digest"';

const INK = 'var(--ak-color-text)';
const MUTED = 'var(--ak-color-text-muted)';
const HAIRLINE = `var(--ak-border-width) solid ${INK}`;
const DOUBLE = `calc(var(--ak-border-width) * 3) double ${INK}`;
const MONO = 'font-family:var(--ak-font-mono);font-size:.72rem;line-height:1.4';
const EXACT = 'print-color-adjust:exact;-webkit-print-color-adjust:exact';

// Doubled class: these outrank the two-region rules of the `broadsheet` sheet.
const RAIL = '.ak-block.ak-broadsheet[data-regions~="rail"]';
const RAIL_ASIDE = `${RAIL}[data-regions~="aside"]`;

const RAIL_CSS = [
  `.ak-bs-rail{display:flex;flex-direction:column;gap:var(--ak-gap);min-width:0}`,
  `.ak-bs-rail > .ak-block,.ak-bs-rail > [data-ak-when] > .ak-block{margin-top:0}`,
  `.ak-bs-rail + .ak-bs-lead{padding-top:${unit(3)};border-top:${DOUBLE}}`,
  // Stories that follow the lead in its column are ruled off from it.
  `.ak-bs-rail + .ak-bs-lead > .ak-story + .ak-story{padding-top:${unit(2)};border-top:var(--ak-border-width) solid var(--ak-color-border)}`,
  `@media (min-width:700px){`,
  `${RAIL}{grid-template-columns:minmax(0,1fr) minmax(0,2fr)}`,
  `${RAIL} > .ak-bs-rail{padding-right:${unit(3)}}`,
  `${RAIL} > .ak-bs-lead{padding:0 0 0 ${unit(3)};border-top:0;border-left:${HAIRLINE}}`,
  `${RAIL} > .ak-bs-aside{grid-column:1 / -1;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;gap:var(--ak-gap) ${unit(3)};margin-top:${unit(3)};padding:${unit(3)} 0 0;border-top:${DOUBLE};border-left:0}`,
  `${RAIL} > .ak-bs-aside > :only-child{grid-column:1 / -1}`,
  `}`,
  `@media (min-width:1100px){`,
  `${RAIL}{grid-template-columns:minmax(0,1fr) minmax(0,3fr)}`,
  `${RAIL_ASIDE}{grid-template-columns:minmax(0,24fr) minmax(0,52fr) minmax(0,24fr)}`,
  `${RAIL_ASIDE} > .ak-bs-lead{padding-right:${unit(3)}}`,
  // The two-across strip aligns to the start; the column stretches its blocks again.
  `${RAIL} > .ak-bs-aside{grid-column:auto;display:flex;flex-direction:column;align-items:stretch;margin-top:0;padding:0 0 0 ${unit(3)};border-top:0;border-left:${HAIRLINE}}`,
  `${RAIL} > .ak-bs-aside .ak-story[data-prominence="feature"] .ak-story-title{font-size:clamp(1.2rem,1.7vw,1.5rem)}`,
  `}`,
].join('\n');

const sheet = (variant: DigestVariant): string => `.ak-digest[${digestMarkup(variant)}]`;

/**
 * A full touch target for a headline link on narrow screens. Padding taken back
 * by a margin keeps the text where it was, so numbers still line up with it, and
 * the items stand far enough apart that two targets never overlap.
 */
const touchTarget = (variant: DigestVariant): string =>
  `@media (max-width:768px){${sheet(variant)} .ak-digest-item{padding-block:13px}${sheet(variant)} .ak-digest-title-line a{display:block;margin-block:-13px;padding-block:13px}}`;

const HIGHLIGHTS = sheet('highlights');
const HIGHLIGHTS_CSS = [
  `${HIGHLIGHTS}{counter-reset:ak-digest}`,
  `${HIGHLIGHTS} .ak-digest-item{position:relative;counter-increment:ak-digest;padding-left:2.2rem}`,
  `${HIGHLIGHTS} .ak-digest-item::before{content:counter(ak-digest);position:absolute;top:${unit(1)};left:0;color:var(--ak-color-accent);font-family:var(--ak-font-heading);font-size:1.6rem;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}`,
  `${HIGHLIGHTS} .ak-digest-kicker{color:${MUTED};${MONO};font-weight:700;letter-spacing:.08em;text-transform:uppercase}`,
  touchTarget('highlights'),
  `@media (max-width:768px){${HIGHLIGHTS} .ak-digest-item::before{top:13px}}`,
].join('\n');

const RANKED = sheet('ranked');
const RANKED_CSS = [
  `${RANKED} .ak-digest-note{margin:0;color:${MUTED};font-size:.8rem;line-height:1.4}`,
  `${RANKED} .ak-digest-item{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:baseline;column-gap:.75em;padding-left:2rem}`,
  `${RANKED} .ak-digest-item[data-ak-rank]::before{content:attr(data-ak-rank);position:absolute;top:${unit(1)};left:0;color:var(--ak-color-accent);${MONO};font-size:.85rem;font-weight:700;font-variant-numeric:tabular-nums}`,
  `${RANKED} .ak-digest-item > :is(.ak-digest-date,.ak-digest-bar,.ak-digest-text){grid-column:1 / -1}`,
  touchTarget('ranked'),
  `@media (max-width:768px){${RANKED} .ak-digest-item[data-ak-rank]::before{top:13px}}`,
  `${RANKED} .ak-digest-value{font-weight:700;font-variant-numeric:tabular-nums;text-align:right}`,
  `${RANKED} .ak-digest-bar{display:block;height:6px;margin:.2em 0;border-radius:999px;overflow:hidden;background:color-mix(in srgb,${INK} 10%,transparent);${EXACT}}`,
  `${RANKED} .ak-digest-fill{display:block;height:100%;background:var(--ak-color-accent);${EXACT}}`,
  `${RANKED} .ak-digest-fill[data-ak-pct="0"]{display:none}`,
  steppedRules(`${RANKED} .ak-digest-fill`, 'data-ak-pct', 'width', 1),
].join('\n');

const BRIEFS = sheet('briefs');
const BRIEFS_CSS = [
  `${BRIEFS} .ak-digest-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));column-gap:${unit(3)}}`,
  `${BRIEFS} .ak-digest-item{align-content:start;border-top:calc(var(--ak-border-width) * 2) solid ${INK}}`,
  `${BRIEFS} .ak-digest-item + .ak-digest-item{border-top:calc(var(--ak-border-width) * 2) solid ${INK}}`,
  `${BRIEFS} .ak-digest-title{border-bottom:0;padding-bottom:0}`,
  touchTarget('briefs'),
].join('\n');

const LINKED = `.ak-digest[${DIGEST_LINKS_MARKUP}]`;
/**
 * On narrow screens a headline link of a plain list answers over the first 44px
 * of its item, so no word moves and the item's text past that stays its own to
 * select.
 * Only an item shorter than a target grows to one, as two of them could not
 * otherwise keep their targets apart.
 */
const LINKS_CSS = `@media (max-width:768px){${LINKED} .ak-digest-item[data-ak-link]{position:relative;min-height:calc(44px + var(--ak-border-width))}${LINKED} .ak-digest-title-line a::after{content:"";position:absolute;inset:0 0 auto;height:44px}${LINKED} .ak-digest-text a{position:relative;z-index:1}}`;

const digestFeature = (variant: DigestVariant, css: string): FeatureModule => ({
  name: `digest-${variant}`,
  marker: `${sheet(variant)} `,
  markup: digestMarkup(variant),
  css,
});

export const SUMMARY_FEATURES: readonly FeatureModule[] = [
  {
    name: 'broadsheet-rail',
    marker: '.ak-bs-rail{',
    markup: RAIL_MARKUP,
    css: RAIL_CSS,
  },
  digestFeature('highlights', HIGHLIGHTS_CSS),
  digestFeature('ranked', RANKED_CSS),
  digestFeature('briefs', BRIEFS_CSS),
  { name: 'digest-links', marker: `${LINKED} `, markup: DIGEST_LINKS_MARKUP, css: LINKS_CSS },
];
