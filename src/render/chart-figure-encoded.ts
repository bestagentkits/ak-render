/**
 * The figure for an encoded chart: a later kind, a dataset binding, or an
 * original kind with formats, bounds or overlays.
 *
 * The SVG is `role="img"` and labelled by its own `<title>` and `<desc>`; the
 * figure adds the compiler-placed legend, the numbered notes, a screen-reader
 * summary and the fallback table, so every value is readable without the plot.
 */

import { SLIM_WIDTH } from './chart-compact.js';
import { withHighlightNote } from './chart-highlight.js';
import { encodedSeriesChart, scatterChart, stackedBarChart } from './chart-kinds-cartesian.js';
import { encodedOriginalKind, funnelChart, heatmapChart } from './chart-kinds-composite.js';
import { gaugeChart, treemapChart } from './chart-kinds-gauge-treemap.js';
import { histogramChart, waterfallChart } from './chart-kinds-histogram-waterfall.js';
import { chartHints, chartViewBox, sheetDrawing } from './chart-legibility.js';
import { annotationLayer, annotationList, markerLayer, overlaySummary } from './chart-overlays.js';
import { numberFormatter, safeId, WIDTH } from './chart-scales.js';
import { renderLegend, renderTable, seriesTable } from './chart-text.js';
import type { ChartInput, EncodedChart, KindRender } from './chart-types.js';
import { narrowSvgs } from './charts.js';
import { chromeFor } from './chrome-strings.js';
import { escapeText, renderAttributes } from './escape.js';

function drawKind(input: ChartInput, encoded: EncodedChart): KindRender {
  switch (input.kind) {
    case 'bar':
    case 'line':
    case 'area':
      return encodedSeriesChart(input, encoded);
    case 'stacked-bar':
      return stackedBarChart(input, encoded, false);
    case 'stacked-bar-100':
      return stackedBarChart(input, encoded, true);
    case 'histogram':
      return histogramChart(input, encoded);
    case 'waterfall':
      return waterfallChart(input, encoded);
    case 'scatter':
      return scatterChart(input, encoded);
    case 'heatmap':
      return heatmapChart(input, encoded);
    case 'funnel':
      return funnelChart(input, encoded);
    case 'gauge':
      return gaugeChart(input, encoded);
    case 'treemap':
      return treemapChart(input, encoded);
    default:
      return encodedOriginalKind(input, encoded);
  }
}

/** Kinds whose magnitude lives in the `value` encoding rather than on the y axis. */
const VALUE_KINDS: readonly string[] = ['pie', 'donut', 'progress', 'funnel', 'gauge', 'treemap'];

export function renderEncodedChart(input: ChartInput, encoded: EncodedChart): string {
  const chrome = chromeFor(input.marks?.language);
  const drawn = drawKind(input, encoded);
  const xFormat = numberFormatter(encoded.x.format);
  const yFormat = numberFormatter(
    (VALUE_KINDS.includes(input.kind) ? encoded.value : encoded.y).format,
  );
  const plot = drawn.plot;
  const markers = plot === undefined ? [] : encoded.markers;
  const annotations = plot === undefined ? [] : encoded.annotations;
  const overlays =
    plot === undefined ? '' : `${markerLayer(markers, plot)}${annotationLayer(annotations, plot)}`;
  const authored = input.description !== undefined && input.description !== '';
  const summary = withHighlightNote(
    [
      authored ? input.description : drawn.summary,
      overlaySummary(markers, annotations, xFormat, yFormat, chrome),
    ]
      .filter((part) => part !== undefined && part !== '')
      .join(' '),
    input.highlight,
    chrome,
  );
  const base = `ak-chart-${safeId(input.id)}`;
  const table = drawn.table ?? encoded.table ?? seriesTable(input, yFormat);
  const caption =
    input.title === undefined ? '' : `<figcaption>${escapeText(input.title)}</figcaption>`;
  const labelledBy = `${base}-title ${base}-desc`;
  // Named by the wide drawing's title and description; only one of the two is
  // ever displayed, so the name is read once.
  const slim =
    input.slim && drawn.compact !== undefined
      ? drawKind({ ...input, compactWidth: SLIM_WIDTH }, encoded).compact
      : undefined;
  // A sheet is too narrow for a treemap's wide drawing, which also leaves its small parts
  // unnamed, so there it takes the narrow layout at the wide drawing's width.
  const paper =
    input.kind === 'treemap'
      ? drawKind({ ...input, compactWidth: WIDTH }, encoded).compact
      : undefined;
  const compact = narrowSvgs(drawn.compact, slim, { 'aria-labelledby': labelledBy }, paper);
  const viewBox = chartViewBox(drawn.body, drawn.viewBox.width, drawn.viewBox.height);
  const sheet =
    drawn.compact === undefined
      ? undefined
      : sheetDrawing(input.kind, drawn.body, viewBox, drawn.compact.body, overlays);

  return [
    `<figure class="ak-chart"${renderAttributes({
      'data-ak-kind': input.kind,
      ...chartHints(
        input.kind,
        input.series.length,
        drawn.body,
        drawn.viewBox.width,
        overlays !== '',
      ),
      'data-ak-compact': compact === '' ? undefined : 'on',
      'data-ak-sheet': sheet === undefined ? undefined : 'on',
      'data-ak-highlight': input.highlight?.mode,
    })}>`,
    caption,
    `<div class="ak-chart-canvas"><svg viewBox="${sheet?.viewBox ?? viewBox}" role="img"${renderAttributes(
      {
        'aria-labelledby': labelledBy,
        'data-ak-chart': input.id,
      },
    )}><title${renderAttributes({ id: `${base}-title` })}>${escapeText(
      input.title ?? chrome('Chart'),
    )}</title><desc${renderAttributes({ id: `${base}-desc` })}>${escapeText(summary)}</desc>${
      sheet?.body ?? drawn.body
    }${overlays}</svg>${compact}</div>`,
    renderLegend(drawn.legend),
    annotationList(annotations, xFormat, yFormat),
    `<p class="ak-sr">${escapeText(summary)}</p>`,
    `<details class="ak-details"><summary>${chrome('Chart data table')}</summary><div class="ak-chart-table-scroll">${renderTable(
      input.title ?? chrome('Chart data'),
      table,
    )}</div></details>`,
    '</figure>',
  ]
    .filter((part) => part !== '')
    .join('');
}
