/** A chart in words, for a reader who cannot see it. */

import type { ChartObject } from './types.js';

/** The author's `alt`, else the title and every value of every series. */
export function chartSummary(chart: ChartObject): string {
  if (chart.alt !== undefined) return chart.alt;
  const series = chart.series.map(
    (s) => `${s.name}: ${s.values.map((v, i) => `${chart.categories[i]} ${v}`).join(', ')}`,
  );
  return `${chart.title ?? `${chart.chart} chart`}. ${series.join('. ')}`;
}
