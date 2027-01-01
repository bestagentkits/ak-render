/** A chart in words, for a reader who cannot see it. */

import { withMarks } from '../data/number-marks.js';
import { chromeFor } from '../render/chrome-strings.js';
import type { ChartObject } from './types.js';

/** The author's `alt`, else the title and every value of every series. */
export function chartSummary(chart: ChartObject): string {
  if (chart.alt !== undefined) return chart.alt;
  const series = chart.series.map(
    (s) =>
      `${s.name}: ${s.values.map((v, i) => `${chart.categories[i]} ${withMarks(String(v), chart.marks)}`).join(', ')}`,
  );
  const kind = chromeFor(chart.marks?.language)(`${chart.chart} chart`);
  return `${chart.title ?? kind}. ${series.join('. ')}`;
}
