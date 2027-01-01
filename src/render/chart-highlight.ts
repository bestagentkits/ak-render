/**
 * Picking one series or one category out of a chart.
 *
 * The named marks carry `ak-chart-hi` in both drawings and the figure says how
 * to read it: `series` and `label` draw them in the accent and quiet the rest,
 * `group` (a category of a several-series chart) keeps the series colours, so
 * they still tell the series apart, and fades the other categories. A chart
 * with no highlight gets the same classes as ever, and no sheet.
 */

import { seriesClass } from './chart-scales.js';
import type { Chrome } from './chrome-strings.js';

export interface ChartHighlight {
  mode: 'series' | 'label' | 'group';
  /** Index of the highlighted series. */
  series?: number;
  /** Index of the highlighted category. */
  label?: number;
  /** What the author named, for the text summary. */
  name: string;
}

/** Kinds that draw one series, one mark to a category. */
const ONE_SERIES_KINDS: readonly string[] = ['pie', 'donut', 'progress', 'funnel', 'treemap'];

/**
 * Kinds whose marks can be picked out. Elsewhere the colour carries the value
 * (heatmap, waterfall) or there is nothing to compare with (gauge, sparkline,
 * the computed bins of a histogram).
 */
export const HIGHLIGHT_KINDS: readonly string[] = [
  'bar',
  'stacked-bar',
  'stacked-bar-100',
  'line',
  'area',
  'scatter',
  ...ONE_SERIES_KINDS,
];

/**
 * What `name` picks out: a series when the chart draws several, else a
 * category. Undefined when nothing would stand out.
 */
export function resolveHighlight(
  kind: string,
  labels: readonly string[],
  series: readonly { label: string }[],
  name: string,
): ChartHighlight | undefined {
  if (name === '' || !HIGHLIGHT_KINDS.includes(kind)) return undefined;
  const several = series.length > 1 && !ONE_SERIES_KINDS.includes(kind);
  const at = several ? series.findIndex((entry) => entry.label === name) : -1;
  if (at >= 0) return { mode: 'series', series: at, name };
  // A scatter's categories are numbers on its axis, not names.
  const label = kind === 'scatter' ? -1 : labels.indexOf(name);
  if (label < 0) return undefined;
  return { mode: several ? 'group' : 'label', label, name };
}

/** The colour class of a mark, marked when the highlight names its series or category. */
export function toneClass(
  highlight: ChartHighlight | undefined,
  series: number,
  label?: number,
): string {
  const tone = seriesClass(series);
  if (highlight === undefined) return tone;
  const named = highlight.series === series || (label !== undefined && highlight.label === label);
  return named ? `${tone} ak-chart-hi` : tone;
}

/** The chart's text summary, naming what is picked out. */
export function withHighlightNote(
  summary: string,
  highlight: ChartHighlight | undefined,
  chrome: Chrome,
): string {
  if (highlight === undefined) return summary;
  const ended = summary === '' || /[.!?…]$/.test(summary) ? summary : `${summary}.`;
  return `${ended} ${chrome('Highlighted: {name}.', { name: highlight.name })}`.trim();
}

/** Opens a highlighted figure; its presence turns on the `chart-highlight` sheet. */
export const HIGHLIGHT_MARKUP = 'data-ak-highlight="';

const CHART = '.ak-chart[data-ak-highlight]';
const ACCENTED = '.ak-chart:is([data-ak-highlight="series"],[data-ak-highlight="label"])';

export const CHART_HIGHLIGHT_CSS = [
  `${CHART}{--ak-muted:color-mix(in srgb,var(--ak-color-text-muted) 55%,var(--ak-color-surface))}`,
  `${ACCENTED} :is(.ak-chart-bar,.ak-chart-slice,.ak-chart-cell,.ak-chart-dot,.ak-chart-swatch):not(.ak-chart-hi){--ak-series:var(--ak-muted)}`,
  // Lines and points follow only when a whole series is named: a named
  // category leaves the lines as they are and stands its points out.
  `.ak-chart[data-ak-highlight="series"] :is(.ak-chart-line,.ak-chart-point,.ak-chart-area,linearGradient):not(.ak-chart-hi){--ak-series:var(--ak-muted)}`,
  `${ACCENTED} .ak-chart-hi{--ak-series:var(--ak-color-accent)}`,
  `.ak-chart[data-ak-highlight="group"] :is(.ak-chart-bar,.ak-chart-dot,.ak-chart-point):not(.ak-chart-hi,:hover,:focus-visible){opacity:.35}`,
  // Flat fills, so the accent is not eased away; the outline repeats the
  // emphasis for a reader who cannot tell the colours apart.
  `${CHART} .ak-chart-bar{fill:var(--ak-series,var(--ak-c0))}`,
  `${CHART} :is(.ak-chart-bar,.ak-chart-slice).ak-chart-hi{stroke:var(--ak-color-text);stroke-width:1.5}`,
  `${CHART} .ak-chart-line.ak-chart-hi{stroke-width:4}`,
  `.ak-chart[data-ak-highlight="label"] .ak-chart-point.ak-chart-hi{fill:var(--ak-series);stroke:var(--ak-color-text);stroke-width:1.5;r:6px}`,
  `${CHART} .ak-chart-cell.ak-chart-hi{fill:color-mix(in srgb,var(--ak-series,var(--ak-c0)) 38%,var(--ak-color-surface));stroke-width:3}`,
].join('\n');
