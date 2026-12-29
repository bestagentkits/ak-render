/**
 * Building blocks of the skin sheets.
 *
 * A skin is one preset's signature: atmosphere, hero, section voice, panels,
 * KPIs, tables and charts together. It stays token-driven (no colour literals,
 * no `url()`, no animation), so it follows both colour schemes, custom token
 * overrides, the night band and reduced motion. Rules for a feature block go in
 * that feature's sheet so a page without it ships none of them.
 */

import type { RuntimeFeature } from '../../registry/roster.js';
import { at, type RecipeSheet, scoped } from '../recipe-scope.js';

export { unit } from '../recipe-scope.js';

/** A selector list and its declarations, without the skin scope. */
export type Rule = readonly [selectors: string, body: string];

/** How a skin sizes a hero title on a narrow screen. */
export interface PhoneTitle {
  /** The size a title takes when its longest word fits, as a CSS length. */
  size?: string;
  /** Page and hero padding beside the title, in px, at 320. */
  gutter?: number;
  /** Width of an average letter of the display face, in em. */
  letter?: number;
  /** Extra em for capitals, whose widths vary too much for an average on a short word. */
  spare?: number;
  /** Set the size on every title, for a skin whose own phone size is too small. */
  always?: boolean;
}

export interface SkinParts {
  phone?: PhoneTitle;
  /** `body` background; print drops it. */
  ground?: string;
  /** Rules for every page. */
  base?: readonly Rule[];
  /** Declarations shared by cards, stat strips, code, charts, KPIs and filters. */
  panel?: string;
  chart?: readonly Rule[];
  kpi?: readonly Rule[];
  filter?: readonly Rule[];
  cta?: readonly Rule[];
  /** Declarations of bento tiles. */
  tile?: string;
  /** Screen-width overrides, wrapped in the 768px query. */
  narrow?: readonly Rule[];
  print?: readonly Rule[];
}

export const PANELS = '.ak-card,.ak-surface,.ak-stats,.ak-code';
/**
 * The heading of every titled top-level block, including those in the columns
 * of a layout. Blocks that draw their own card keep their title inside it.
 */
export const SECTION_HEAD =
  ':is(.ak-main,.ak-layout-main,.ak-layout-side) > .ak-block:not(.ak-card,.ak-breakdown,.ak-toolbar,.ak-feedback) > .ak-section-head';
export const SECTION_TAB = `${SECTION_HEAD}::before`;
/** Every block title, cards and checklists included; titles with a class style themselves. */
export const SECTION_TITLE = '.ak-main h2:not([class])';
/** The accented comparison card, whose base tint would paint over a panel's own ground. */
export const LEAD_COMPARE = '.ak-compare .ak-surface:first-child';
export const EYEBROW = '.ak-hero .ak-eyebrow';
export const EYEBROW_DASH = '.ak-hero .ak-eyebrow::before';
export const LEDE = '.ak-hero p:not(.ak-eyebrow)';
export const TITLE = '.ak-hero h1';

/** Exact colours in print, for filled surfaces whose text would otherwise vanish. */
export const EXACT = '-webkit-print-color-adjust:exact;print-color-adjust:exact';

/** What a top-level section head needs before a skin restyles it. */
const HEAD_FRAME: readonly Rule[] = [
  [
    SECTION_HEAD,
    'position:relative;padding-top:calc(var(--ak-space-unit) * 2.5);margin-bottom:calc(var(--ak-space-unit) * 3);border-top:var(--ak-border-width) solid var(--ak-color-border)',
  ],
  [
    SECTION_TAB,
    'content:"";position:absolute;left:0;top:calc(var(--ak-border-width) * -1);width:2.5rem;height:2px;background:var(--ak-color-accent)',
  ],
];

/**
 * Table heads print on the page's own ground with its own ink, and keep both:
 * with backgrounds off a filled head would leave light text on white paper.
 */
const PRINT_HEAD: Rule = [
  ':is(.ak-main,.ak-layout-main,.ak-layout-side) table thead th',
  `background:var(--ak-color-background);color:var(--ak-color-text);${EXACT}`,
];

/**
 * Up to 768px a title whose longest word would not fit the screen shrinks until
 * it does; any other keeps the skin's size. One rule covers every phone width,
 * so the size never jumps between two of them.
 */
function phoneTitle(phone: PhoneTitle = {}): Rule[] {
  const size = phone.size ?? 'calc(var(--ak-font-size-base) * 2.2)';
  const fit = `calc((100vw - ${phone.gutter ?? 34}px) / (var(--ak-word) * ${phone.letter ?? 0.58} + ${phone.spare ?? 0}))`;
  const steps = Array.from({ length: 25 }, (_, index): Rule => {
    const letters = index + 8;
    return [`.ak-hero h1[data-ak-word="${letters}"]`, `--ak-word:${letters}`];
  });
  const every: Rule[] = phone.always === true ? [['.ak-hero.ak-hero h1', `font-size:${size}`]] : [];
  return [
    ...every,
    ...steps,
    ['.ak-hero.ak-hero h1[data-ak-word]', `font-size:min(${size},${fit})`],
  ];
}

export function skin(value: string, parts: SkinParts): RecipeSheet[] {
  const scope = at('skin', value);
  const write = (rules: readonly Rule[]): string =>
    rules.map(([selectors, body]) => scoped(scope, selectors, body)).join('\n');

  const base: Rule[] = [
    ['.ak-hero::before', 'display:none'],
    ['.ak-hero h1 .ak-word', 'max-width:100%;overflow-wrap:anywhere'],
    ['.ak-main h2', 'overflow-wrap:anywhere'],
    ...HEAD_FRAME,
    ...(parts.base ?? []),
  ];
  const print: Rule[] = [['body', 'background:none'], ...(parts.print ?? []), PRINT_HEAD];
  if (parts.ground !== undefined) base.unshift(['body', `background:${parts.ground}`]);
  if (parts.panel !== undefined) base.push([PANELS, parts.panel]);
  // A breakdown is a figure beside charts, so it takes the chart's frame.
  const frame = [
    ...(parts.panel === undefined ? [] : [parts.panel]),
    ...(parts.chart ?? [])
      .filter(([selectors]) => selectors === '.ak-chart')
      .map(([, body]) => body),
  ];
  for (const body of frame) base.push(['.ak-breakdown', body]);
  const css = [write(base)];
  if (parts.narrow !== undefined) css.push(`@media (max-width:768px){${write(parts.narrow)}}`);
  css.push(`@media screen and (max-width:768px){${write(phoneTitle(parts.phone))}}`);
  css.push(`@media print{${write(print)}}`);
  const sheets: RecipeSheet[] = [{ css: css.join('\n') }];

  const feature = (name: RuntimeFeature, root: string, rules: readonly Rule[] = []): void => {
    const all: Rule[] = parts.panel === undefined || root === '' ? [] : [[root, parts.panel]];
    all.push(...rules);
    if (all.length > 0) sheets.push({ feature: name, css: write(all) });
  };
  feature('chart', '.ak-chart', parts.chart);
  feature('kpi', '.ak-kpi-card', parts.kpi);
  feature('filter-bar', '.ak-filter-bar', parts.filter);
  if (base.some(([selectors]) => selectors === 'thead th')) {
    // The sort button and its arrow take the head's own ink, so a filled head
    // stays legible when sorted, hovered or focused.
    const head = '.ak-data-table thead th';
    const ink = write([
      [`${head} :is(.ak-dt-sort,.ak-dt-sort:hover,.ak-dt-sort-icon)`, 'color:inherit;opacity:1'],
      [`${head} .ak-dt-sort:focus-visible`, 'outline-color:currentColor'],
    ]);
    // Narrow data tables turn their header cells into sort chips; a filled
    // table head must not follow them there, or the chip text vanishes.
    const chips = write([
      [
        '.ak-data-table[data-ak-table-ready] thead th',
        'background:none;border:0;color:var(--ak-color-text)',
      ],
    ]);
    sheets.push({
      feature: 'data-table',
      css: `${ink}\n@media screen and (max-width:560px){${chips}}`,
    });
  }
  feature('cta', '', parts.cta);
  if (parts.tile !== undefined) feature('bento', '', [['.ak-bento .ak-tile', parts.tile]]);
  return sheets;
}

/** Recolour a filled KPI card so its label, value, verdict and spark stay legible. */
export function filledKpi(card: string, fill: string, ink: string, plate: string): Rule[] {
  return [
    [card, `background:${fill};color:${ink};border-color:transparent;${EXACT}`],
    [`${card} :is(.ak-kpi-label,.ak-kpi-value,.ak-caption)`, `color:${ink}`],
    [`${card} .ak-kpi-delta`, `background:${plate}`],
    [`${card} .ak-kpi-line`, `stroke:${ink}`],
    [`${card} .ak-kpi-stop`, `stop-color:${ink}`],
  ];
}

/** A translucent step of a theme colour. */
export const wash = (token: string, percent: number): string =>
  `color-mix(in srgb,var(--ak-color-${token}) ${percent}%,transparent)`;

/** A theme colour blended into another, opaque. */
export const blend = (token: string, percent: number, into = 'surface'): string =>
  `color-mix(in srgb,var(--ak-color-${token}) ${percent}%,var(--ak-color-${into}))`;
