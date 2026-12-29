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

export interface SkinParts {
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
export const SECTION_HEAD = '.ak-main > .ak-section > .ak-section-head';
export const SECTION_TAB = `${SECTION_HEAD}::before`;
export const SECTION_TITLE = `${SECTION_HEAD} h2`;
export const EYEBROW = '.ak-hero .ak-eyebrow';
export const EYEBROW_DASH = '.ak-hero .ak-eyebrow::before';
export const LEDE = '.ak-hero p:not(.ak-eyebrow)';
export const TITLE = '.ak-hero h1';

/** Exact colours in print, for filled surfaces whose text would otherwise vanish. */
export const EXACT = '-webkit-print-color-adjust:exact;print-color-adjust:exact';

export function skin(value: string, parts: SkinParts): RecipeSheet[] {
  const scope = at('skin', value);
  const write = (rules: readonly Rule[]): string =>
    rules.map(([selectors, body]) => scoped(scope, selectors, body)).join('\n');

  const base: Rule[] = [['.ak-hero::before', 'display:none'], ...(parts.base ?? [])];
  const print: Rule[] = [['body', 'background:none'], ...(parts.print ?? [])];
  if (parts.ground !== undefined) base.unshift(['body', `background:${parts.ground}`]);
  if (parts.panel !== undefined) base.push([PANELS, parts.panel]);
  const css = [write(base)];
  if (parts.narrow !== undefined) css.push(`@media (max-width:768px){${write(parts.narrow)}}`);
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
  // Narrow data tables turn their header cells into sort chips; a filled table
  // head must not follow them there, or the chip text vanishes.
  if (base.some(([selectors]) => selectors === 'thead th')) {
    const chips = write([
      [
        '.ak-data-table[data-ak-table-ready] thead th',
        'background:none;border:0;color:var(--ak-color-text)',
      ],
    ]);
    sheets.push({ feature: 'data-table', css: `@media screen and (max-width:560px){${chips}}` });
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
