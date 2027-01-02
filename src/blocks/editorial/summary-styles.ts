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
import { steppedRules, UNIT as unit, WHEN_READ, wholeInStill } from '../../render/style-units.js';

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
// Only a rail with a link in it travels. Its scroll box is then worked from the
// keyboard through what it holds; one with nothing to focus would hide its lower
// part from a reader without a pointer, so it stays in the flow of the page.
const TRAVELLING = `${RAIL} > .ak-bs-rail:has(a[href])`;
// Room inside the scroll box for the focus ring of a link on its edge, taken
// back by a margin so that nothing moves.
const RING = unit(1);
// The size of a figure in a story, which is as large as one in the rail is set.
const RAIL_FIGURE = 'var(--ak-figure,calc(var(--ak-font-size-base) * 1.75))';

const RAIL_CSS = [
  `.ak-bs-rail{display:flex;flex-direction:column;gap:var(--ak-gap);min-width:0}`,
  `.ak-bs-rail > .ak-block,.ak-bs-rail > [data-ak-when] > .ak-block{margin-top:0}`,
  `.ak-bs-rail + .ak-bs-lead{padding-top:${unit(3)};border-top:${DOUBLE}}`,
  // Stories that follow the lead in its column are ruled off from it.
  `.ak-bs-rail + .ak-bs-lead > .ak-story + .ak-story{padding-top:${unit(2)};border-top:var(--ak-border-width) solid var(--ak-color-border)}`,
  // The rail is narrow, so a figure there is never split inside its digits: the
  // cells run one to a row unless the rail is wide, and a figure is set as large
  // as its cell holds on one line, up to the size of a figure in a story. Only a
  // value too long for any readable size still wraps.
  `.ak-bs-rail .ak-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))}`,
  `.ak-bs-rail .ak-stats > .ak-stat{container-type:inline-size;min-width:0;padding:${unit(1.5)} ${unit(2)}}`,
  `.ak-bs-rail .ak-stats .ak-stat dd{font-size:min(${RAIL_FIGURE},12cqi);overflow-wrap:anywhere}`,
  // A list with long text is fitted to its cells by rules that outrank the one
  // above and stop at the theme's size, so here they stop at the rail's. The
  // class after the attribute outranks the headline metrics dialect too.
  `.ak-main .ak-bs-rail .ak-stats[data-ak-fit].ak-stats{--ak-stat-cap:${RAIL_FIGURE}}`,
  // A phrase list is fitted for a word that a narrow cell of the page would
  // split. The rail sets no figure large enough for that, so there it keeps the
  // size an unfitted figure has.
  `.ak-main .ak-bs-rail .ak-stats[data-ak-fit="phrase"].ak-stats{--ak-stat-cap:min(${RAIL_FIGURE},12cqi)}`,
  `.ak-bs-rail .ak-stats .ak-stat dd > a{max-width:100%;overflow-wrap:anywhere}`,
  // A label word wider than its cell wraps rather than run out of it.
  `.ak-bs-rail .ak-stats .ak-stat dt{overflow-wrap:anywhere}`,
  `.ak-bs-rail .ak-stats .ak-stat dt::before{flex-shrink:0}`,
  // An inverse band just above casts its shadow over the top of every column,
  // and its deep padding leaves a slab around the one line it usually holds.
  `[data-surface="inverse"]:has(+ ${RAIL}){box-shadow:none;padding-block:${unit(3)}}`,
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
  // The rail is the short column, so its links and figures travel with the
  // reader instead of leaving it empty beside a long lead. A rail taller than
  // the window is capped to it and scrolls by itself, then hands the scroll
  // back to the page, so none of it is ever held out of sight. A picture of the
  // whole page cannot be scrolled, so there the rail stands at its full height.
  `@media screen and (min-height:600px){`,
  `${WHEN_READ} ${TRAVELLING}{align-self:start;position:sticky;top:${unit(2)};max-height:calc(100vh - ${unit(4)});overflow-y:auto;margin:calc(-1 * ${RING}) 0 calc(-1 * ${RING}) calc(-1 * ${RING});padding-block:${RING};padding-left:${RING};scroll-padding-block:${RING};scrollbar-width:thin;scrollbar-color:color-mix(in srgb,${INK} 28%,transparent) transparent}`,
  // A capped column would otherwise squeeze a block that clips its own corners.
  `${WHEN_READ} ${TRAVELLING} > *{flex-shrink:0}`,
  `}`,
  // The two-across strip aligns to the start; the column stretches its blocks again.
  `${RAIL} > .ak-bs-aside{grid-column:auto;display:flex;flex-direction:column;align-items:stretch;margin-top:0;padding:0 0 0 ${unit(3)};border-top:0;border-left:${HAIRLINE}}`,
  `${RAIL} > .ak-bs-aside .ak-story[data-prominence="feature"] .ak-story-title{font-size:clamp(1.2rem,1.7vw,1.5rem)}`,
  `}`,
  // Stories in the aside are ruled off like those under the lead, except where
  // the aside runs two across.
  `@media (min-width:1100px),(max-width:699px){.ak-bs-rail ~ .ak-bs-aside > .ak-story + .ak-story{padding-top:${unit(2)};border-top:var(--ak-border-width) solid var(--ak-color-border)}}`,
  // The rail takes width from every column, so a still opens the charts and
  // tables of all of them, and the tables beside the lead sit tighter too.
  wholeInStill(RAIL, `${RAIL} > :not(.ak-bs-lead) .ak-table-wrap table`),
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
  // A linked highlight is told apart without a pointer over it.
  `${HIGHLIGHTS} .ak-digest-title-line a{text-decoration-line:underline;text-decoration-color:var(--ak-color-accent);text-decoration-thickness:2px;text-underline-offset:.18em}`,
  touchTarget('highlights'),
  `@media (max-width:768px){${HIGHLIGHTS} .ak-digest-item::before{top:13px}}`,
].join('\n');

const RANKED = sheet('ranked');
const RANKED_CSS = [
  `${RANKED} .ak-digest-note{margin:0;color:${MUTED};font-size:.8rem;line-height:1.4}`,
  `${RANKED} .ak-digest-item{display:grid;grid-template-columns:1.25rem minmax(0,1fr) auto;align-items:baseline;column-gap:.75em}`,
  // The number is a column of its own, so it shares the title's baseline.
  `${RANKED} .ak-digest-item[data-ak-rank]::before{content:attr(data-ak-rank);grid-column:1;color:var(--ak-color-accent);${MONO};font-size:.85rem;font-weight:700;font-variant-numeric:tabular-nums}`,
  `${RANKED} .ak-digest-item[data-ak-rank]:has(> .ak-digest-date)::before{grid-row:2}`,
  `${RANKED} .ak-digest-item > :is(.ak-digest-date,.ak-digest-bar,.ak-digest-text){grid-column:2 / -1}`,
  `${RANKED} .ak-digest-title-line{grid-column:2}`,
  touchTarget('ranked'),
  // A short list would leave its box narrower than the digest above it.
  `@media (min-width:1100px){.ak-bs-aside:has(${RANKED}) .ak-digest{align-self:stretch}}`,
  `${RANKED} .ak-digest-value{grid-column:3;font-weight:700;font-variant-numeric:tabular-nums;text-align:right}`,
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
 * otherwise keep their targets apart. Nothing is tapped on paper, which is
 * narrow too.
 */
const LINKS_CSS = `@media screen and (max-width:768px){${LINKED} .ak-digest-item[data-ak-link]{position:relative;min-height:calc(44px + var(--ak-border-width))}${LINKED} .ak-digest-title-line a::after{content:"";position:absolute;inset:0 0 auto;height:44px}${LINKED} .ak-digest-text a{position:relative;z-index:1}}`;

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
