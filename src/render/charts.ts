/**
 * Deterministic SVG charts.
 *
 * Common chart types are rendered as SVG rather than with a charting library:
 * no dependency, no network, and byte-identical output. Every chart also emits a
 * text summary and a data table, so the values are available to assistive
 * technology and to anyone who cannot read the plot.
 *
 * All geometry is rounded to two decimals before it reaches the markup, because
 * floating-point noise would otherwise break byte-determinism across engines.
 *
 * Colour never appears here: shapes carry a series class (`ak-chart-s0` …
 * `ak-chart-s5`) and the stylesheet maps each class onto the theme accent and
 * hue rotations of it, so a chart always follows the active preset and colour
 * scheme and no two series share a colour.
 *
 * This module owns the original kinds and the original figure. A chart with
 * `encoded` set (a later kind, a dataset binding or an overlay) is rendered by
 * `chart-figure-encoded.ts`, which reuses the bar and line drawing below.
 */

import { withMarks } from '../data/number-marks.js';
import { type CompactDrawing, SLIM_WIDTH } from './chart-compact.js';
import { compactLines } from './chart-compact-plot.js';
import { COMPACT_MAX_BARS, compactRows, type RowOverlays } from './chart-compact-rows.js';
import { renderEncodedChart } from './chart-figure-encoded.js';
import { textClass, toneClass, withHighlightNote } from './chart-highlight.js';
import { chartHints, chartViewBox, sheetDrawing } from './chart-legibility.js';
import {
  bandCentre,
  CARTESIAN,
  clampTo,
  type Frame,
  flatPadding,
  formatNumber,
  niceBounds,
  plotWidth,
  pointX,
  RADIAL,
  round,
  SPARK,
  safeId,
  scaleY,
  seriesClass,
  type TickBounds,
  WIDTH,
} from './chart-scales.js';
import {
  categoryLabels,
  clipText,
  gridAndTicks,
  type NumberFormatter,
  pointTitle,
  textValueLabel,
} from './chart-svg-parts.js';
import type { ChartInput, ChartSeries } from './chart-types.js';
import { chromeFor } from './chrome-strings.js';
import { escapeAttribute, escapeText, renderAttributes } from './escape.js';

export type { ChartInput, ChartSeries } from './chart-types.js';

/** Bars wider than this read as slabs rather than marks. */
const MAX_BAR_WIDTH = 56;
const PROGRESS_ROW = 32;
/** Width of one value-label character in viewBox units. */
const VALUE_ADVANCE = 7.2;
const PROGRESS_LABEL_WIDTH = 132;

/**
 * How a bar or line chart scales and labels its values. The original kinds use
 * `defaultCartesian`; encoded charts pass their own frame, bounds and format.
 */
export interface CartesianOptions {
  frame: Frame;
  bounds: TickBounds;
  /** Gridlines and value ticks, already drawn for this frame and bounds. */
  grid: string;
  format: NumberFormatter;
  title: (label: string, series: ChartSeries, index: number) => string;
}

function defaultCartesian(input: ChartInput): CartesianOptions {
  const bounds = niceBounds(input.series);
  return {
    frame: CARTESIAN,
    bounds,
    grid: gridAndTicks(bounds, CARTESIAN, (value) => formatNumber(value, input.marks)),
    format: (value) => formatNumber(value, input.marks),
    title: (label, series, index) => pointTitle(label, series, index, input.marks),
  };
}

/** Fragment-safe id prefix for gradients, derived from the block id. */
export function gradientId(input: ChartInput, seriesIndex: number): string {
  return `ak-grad-${safeId(input.id)}-${seriesIndex}`;
}

export function barChart(input: ChartInput, options = defaultCartesian(input)): string {
  const { frame, bounds } = options;
  const groups = Math.max(input.labels.length, 1);
  const seriesCount = Math.max(input.series.length, 1);
  const band = plotWidth(frame) / groups;
  const gap = Math.min(4, band * 0.04);
  const barWidth = round(
    Math.max(2, Math.min(MAX_BAR_WIDTH, (band * 0.72 - gap * (seriesCount - 1)) / seriesCount)),
  );
  const groupWidth = barWidth * seriesCount + gap * (seriesCount - 1);
  const zeroY = scaleY(clampTo(0, bounds), bounds, frame);
  const parts: string[] = [];
  // One gradient per series: full strength at the cap, easing off toward the
  // baseline, so a bar reads as lit from above instead of a flat slab.
  const defs = input.series.map(
    (_, seriesIndex) =>
      `<linearGradient id="${gradientId(input, seriesIndex)}" class="${toneClass(input.highlight, seriesIndex)}" x1="0" y1="0" x2="0" y2="1"><stop class="ak-chart-stop ak-chart-stop--bar" offset="0"/><stop class="ak-chart-stop ak-chart-stop--bar ak-chart-stop--end" offset="1"/></linearGradient>`,
  );

  input.series.forEach((series, seriesIndex) => {
    input.labels.forEach((label, index) => {
      const value = series.values[index] ?? 0;
      const x = round(
        bandCentre(index, groups, frame) - groupWidth / 2 + seriesIndex * (barWidth + gap),
      );
      const y = scaleY(clampTo(value, bounds), bounds, frame);
      const height = round(Math.abs(zeroY - y));
      const top = Math.min(y, zeroY);
      // A bar that ends on the floor of the plot has no room under it: its
      // figure would sit on the category label, so it is written inside.
      const inside = value < 0 && top + height + 14 > frame.height - frame.bottom + 8;
      const below = inside ? top + height - 7 : top + height + 14;
      parts.push(
        `<rect class="ak-chart-bar ${toneClass(input.highlight, seriesIndex, index)}" tabindex="0" x="${x}" y="${top}" width="${barWidth}" height="${height}" rx="${round(
          Math.min(4, barWidth / 4),
        )}" fill="url(#${gradientId(input, seriesIndex)})"><title>${escapeText(options.title(label, series, index))}</title></rect>`,
        textValueLabel(
          x + barWidth / 2,
          value < 0 ? below : top - 7,
          options.format(value),
          inside,
        ),
      );
    });
  });

  return `<defs>${defs.join('')}</defs>${options.grid}${categoryLabels(
    input.labels,
    (index) => bandCentre(index, groups, frame),
    frame,
    input.highlight?.label,
  )}${parts.join('')}`;
}

function linePath(values: number[], bounds: TickBounds, frame: Frame): string {
  return values
    .map(
      (value, index) =>
        `${index === 0 ? 'M' : 'L'}${pointX(index, values.length, frame)},${scaleY(clampTo(value, bounds), bounds, frame)}`,
    )
    .join(' ');
}

/** Keeps the first and last point's label inside the plot, off the value ticks. */
function clearOfAxis(x: number, text: string, frame: Frame): number {
  const half = (text.length * VALUE_ADVANCE) / 2;
  return round(Math.min(Math.max(x, frame.left + half + 2), frame.width - half));
}

export function lineChart(
  input: ChartInput,
  area: boolean,
  options = defaultCartesian(input),
): string {
  const { frame, bounds } = options;
  const parts: string[] = [];
  const baseY = scaleY(clampTo(0, bounds), bounds, frame);
  const defs: string[] = [];
  input.series.forEach((series, seriesIndex) => {
    const colour = toneClass(input.highlight, seriesIndex);
    const path = linePath(series.values, bounds, frame);
    // A lone line over a zero baseline gets a faint wash under it, so the trend
    // has weight; several lines would muddy one another.
    const wash = !area && input.series.length === 1 && bounds.min === 0;
    if (area || wash) {
      // Stops inherit the series colour through the gradient's series class,
      // so the fade stays theme-driven while the path references it by id.
      const id = gradientId(input, seriesIndex);
      defs.push(
        `<linearGradient id="${id}" class="${colour}" x1="0" y1="0" x2="0" y2="1"><stop class="ak-chart-stop" offset="0"/><stop class="ak-chart-stop ak-chart-stop--end" offset="1"/></linearGradient>`,
      );
      parts.push(
        `<path class="ak-chart-area${wash ? ' ak-chart-area--wash' : ''} ${colour}" fill="url(#${id})" d="${path} L${pointX(series.values.length - 1, series.values.length, frame)},${baseY} L${pointX(
          0,
          series.values.length,
          frame,
        )},${baseY} Z"/>`,
      );
    }
    parts.push(`<path class="ak-chart-line ${colour}" d="${path}"/>`);
    series.values.forEach((value, index) => {
      const label = input.labels[Math.min(index, input.labels.length - 1)] ?? '';
      const cx = pointX(index, series.values.length, frame);
      const cy = scaleY(clampTo(value, bounds), bounds, frame);
      parts.push(
        `<circle class="ak-chart-point ${toneClass(input.highlight, seriesIndex, index)}" tabindex="0" cx="${cx}" cy="${cy}" r="4"><title>${escapeText(
          options.title(label, series, index),
        )}</title></circle>`,
        textValueLabel(
          clearOfAxis(cx, options.format(value), frame),
          cy - 12,
          options.format(value),
        ),
      );
    });
  });
  const count = Math.max(
    ...input.series.map((series) => series.values.length),
    input.labels.length,
    1,
  );
  const gradients = defs.length === 0 ? '' : `<defs>${defs.join('')}</defs>`;
  return `${gradients}${options.grid}${categoryLabels(
    input.labels,
    (index) => pointX(index, count, frame),
    frame,
    input.highlight?.label,
  )}${parts.join('')}`;
}

/** A sparkline is a trend glyph, so it scales to its own data range, not to zero. */
export function sparkline(input: ChartInput): string {
  const frame = SPARK;
  const values = input.series.flatMap((series) => series.values);
  const low = values.length === 0 ? 0 : Math.min(...values);
  const high = values.length === 0 ? 1 : Math.max(...values);
  const padding = flatPadding(low);
  const bounds =
    high === low ? { min: low - padding, max: high + padding } : { min: low, max: high };
  const ticks = { ...bounds, step: 1 };
  const parts: string[] = [];
  input.series.forEach((series, seriesIndex) => {
    const colour = seriesClass(seriesIndex);
    parts.push(
      `<path class="ak-chart-line ${colour}" d="${linePath(series.values, ticks, frame)}"/>`,
    );
    const last = series.values.length - 1;
    if (last >= 0) {
      parts.push(
        `<circle class="ak-chart-point ${colour}" cx="${pointX(last, series.values.length, frame)}" cy="${scaleY(
          series.values[last] ?? 0,
          bounds,
          frame,
        )}" r="3.5"/>`,
      );
    }
  });
  return parts.join('');
}

/** The narrow donut: a ring that fills its 360 units, so the total stays large. */
const NARROW_RING = { width: 360, height: 260, radius: 124, inner: 84, whole: 8, name: 18 };
/** The slim ring keeps nearly the same hole in fewer units. */
const SLIM_RING = { width: SLIM_WIDTH, height: 216, radius: 104, inner: 78, whole: 6, name: 15 };

export function narrowDonut(input: ChartInput): CompactDrawing {
  const ring = input.compactWidth === SLIM_WIDTH ? SLIM_RING : NARROW_RING;
  return {
    body: radialChart(input, true, ring),
    viewBox: { width: ring.width, height: ring.height },
  };
}

/** A total too long for the hole at full size is set smaller. */
export function totalClass(text: string, whole: number): string {
  if (text.length <= whole) return 'ak-chart-total';
  return `ak-chart-total ak-chart-total--${text.length <= whole + 3 ? 'long' : 'longest'}`;
}

/** A narrow row drawing of single bars from zero, or none when there are too many. */
export function barRows(
  input: ChartInput,
  bounds: TickBounds,
  format: NumberFormatter,
  title: CartesianOptions['title'],
  overlays?: RowOverlays,
): CompactDrawing | undefined {
  if (input.labels.length * Math.max(1, input.series.length) > COMPACT_MAX_BARS) return undefined;
  return compactRows(
    input.labels.map((label, index) => ({
      label,
      named: input.highlight?.label === index,
      marks: input.series.map((series, seriesIndex) => {
        const value = series.values[index] ?? 0;
        return {
          from: 0,
          to: value,
          tone: toneClass(input.highlight, seriesIndex, index),
          figure: format(value),
          title: title(label, series, index),
        };
      }),
    })),
    bounds,
    overlays,
    input.compactWidth,
  );
}

export function radialChart(
  input: ChartInput,
  donut: boolean,
  narrow?: typeof NARROW_RING,
): string {
  const series = input.series[0];
  if (series === undefined) return '';
  const values = input.labels.map((_, index) => Math.max(series.values[index] ?? 0, 0));
  const sum = values.reduce((total, value) => total + value, 0);
  const total = sum || 1;
  const centreX = (narrow ?? RADIAL).width / 2;
  const centreY = (narrow ?? RADIAL).height / 2;
  const radius = narrow?.radius ?? 104;
  const inner = donut ? (narrow?.inner ?? 64) : 0;
  const parts: string[] = [];
  let angle = -Math.PI / 2;

  values.forEach((value, index) => {
    // A single full slice cannot be drawn as one arc, so cap it just short.
    const sweep = Math.min((value / total) * Math.PI * 2, Math.PI * 2 - 0.0001);
    const start = angle;
    const end = angle + sweep;
    angle = end;
    const large = sweep > Math.PI ? 1 : 0;
    const x1 = round(centreX + radius * Math.cos(start));
    const y1 = round(centreY + radius * Math.sin(start));
    const x2 = round(centreX + radius * Math.cos(end));
    const y2 = round(centreY + radius * Math.sin(end));
    const label = input.labels[index] ?? '';
    const title = `<title>${escapeText(`${label}: ${withMarks(String(value), input.marks)} (${withMarks(String(round((value / total) * 100)), input.marks)}%)`)}</title>`;
    const colour = `ak-chart-slice ${toneClass(input.highlight, index, index)}`;
    if (inner > 0) {
      const ix1 = round(centreX + inner * Math.cos(start));
      const iy1 = round(centreY + inner * Math.sin(start));
      const ix2 = round(centreX + inner * Math.cos(end));
      const iy2 = round(centreY + inner * Math.sin(end));
      parts.push(
        `<path class="${colour}" tabindex="0" d="M${x1},${y1} A${radius},${radius} 0 ${large} 1 ${x2},${y2} L${ix2},${iy2} A${inner},${inner} 0 ${large} 0 ${ix1},${iy1} Z">${title}</path>`,
      );
    } else {
      parts.push(
        `<path class="${colour}" tabindex="0" d="M${centreX},${centreY} L${x1},${y1} A${radius},${radius} 0 ${large} 1 ${x2},${y2} Z">${title}</path>`,
      );
    }
  });
  if (donut) {
    const figure = formatNumber(sum, input.marks);
    parts.push(
      `<text class="${totalClass(figure, narrow?.whole ?? Number.POSITIVE_INFINITY)}" x="${centreX}" y="${centreY - 2}" text-anchor="middle">${escapeText(
        figure,
      )}</text><text class="ak-chart-label" x="${centreX}" y="${centreY + (narrow ? 22 : 16)}" text-anchor="middle">${escapeText(
        narrow ? clipText(series.label, narrow.name) : series.label,
      )}</text>`,
    );
  }
  return parts.join('');
}

export function progressFrame(rows: number): Frame {
  return {
    width: WIDTH,
    height: Math.max(rows, 1) * PROGRESS_ROW,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  };
}

export function progressChart(
  input: ChartInput,
  format: NumberFormatter = (value) => formatNumber(value, input.marks),
): string {
  const series = input.series[0];
  if (series === undefined) return '';
  const max = Math.max(1, ...series.values);
  const trackStart = PROGRESS_LABEL_WIDTH;
  const trackWidth = WIDTH - trackStart - 56;
  const parts: string[] = [];
  input.labels.forEach((label, index) => {
    const value = series.values[index] ?? 0;
    const centre = index * PROGRESS_ROW + PROGRESS_ROW / 2;
    const filled = round((trackWidth * Math.max(0, Math.min(value, max))) / max);
    parts.push(
      `<text class="${textClass('ak-chart-label ak-chart-label--row', input.highlight?.label === index)}" x="0" y="${centre + 4}" text-anchor="start">${escapeText(label)}</text>`,
    );
    parts.push(
      `<rect class="ak-chart-track" x="${trackStart}" y="${centre - 5}" width="${trackWidth}" height="10" rx="5"/>`,
    );
    parts.push(
      `<rect class="ak-chart-bar ${toneClass(input.highlight, 0, index)}" tabindex="0" x="${trackStart}" y="${centre - 5}" width="${filled}" height="10" rx="5"><title>${escapeText(
        `${label}: ${withMarks(String(value), input.marks)}`,
      )}</title></rect>`,
    );
    parts.push(
      `<text class="${textClass('ak-chart-label', input.highlight?.label === index)}" x="${WIDTH}" y="${centre + 4}" text-anchor="end">${escapeText(
        format(value),
      )}</text>`,
    );
  });
  return parts.join('');
}

/** A legend whenever colour alone would otherwise have to carry meaning. */
function legend(input: ChartInput): string {
  const radial = input.kind === 'pie' || input.kind === 'donut';
  const entries = radial ? input.labels : input.series.map((series) => series.label);
  if (input.kind === 'progress' || input.kind === 'sparkline') return '';
  if (!radial && entries.length < 2) return '';
  return `<ul class="ak-chart-legend" aria-hidden="true">${entries
    .map(
      (entry, index) =>
        `<li><span class="ak-chart-swatch ${toneClass(input.highlight, index, radial ? index : undefined)}"></span>${escapeText(entry)}</li>`,
    )
    .join('')}</ul>`;
}

function dataTable(input: ChartInput): string {
  const head = input.labels.map((label) => `<th scope="col">${escapeText(label)}</th>`).join('');
  const rows = input.series
    .map((series) => {
      const cells = input.labels
        .map(
          (_, index) =>
            `<td>${escapeText(withMarks(String(series.values[index] ?? ''), input.marks))}</td>`,
        )
        .join('');
      return `<tr><th scope="row">${escapeText(series.label)}</th>${cells}</tr>`;
    })
    .join('');
  return `<table class="ak-chart-table"><caption>${escapeText(
    input.title ?? chromeFor(input.marks?.language)('Chart data'),
  )}</caption><thead><tr><th scope="col">${chromeFor(input.marks?.language)('Series')}</th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

function textSummary(input: ChartInput): string {
  if (input.description !== undefined && input.description !== '') return input.description;
  const lines = input.series.map((series) => {
    const pairs = input.labels
      .map((label, index) =>
        `${label} ${withMarks(String(series.values[index] ?? ''), input.marks)}`.trim(),
      )
      .join(', ');
    return `${series.label}: ${pairs}`;
  });
  return lines.join('. ');
}

function chartBody(input: ChartInput): { body: string; frame: Frame } {
  switch (input.kind) {
    case 'bar':
      return { body: barChart(input), frame: CARTESIAN };
    case 'line':
      return { body: lineChart(input, false), frame: CARTESIAN };
    case 'area':
      return { body: lineChart(input, true), frame: CARTESIAN };
    case 'pie':
      return { body: radialChart(input, false), frame: RADIAL };
    case 'donut':
      return { body: radialChart(input, true), frame: RADIAL };
    case 'sparkline':
      return { body: sparkline(input), frame: SPARK };
    case 'progress':
      return { body: progressChart(input), frame: progressFrame(input.labels.length) };
    default:
      return { body: '', frame: CARTESIAN };
  }
}

/** The narrow drawing of an original kind, for the kinds that need one. */
function narrowBody(input: ChartInput): CompactDrawing | undefined {
  const format: NumberFormatter = (value) => formatNumber(value, input.marks);
  const title: CartesianOptions['title'] = (label, series, index) =>
    pointTitle(label, series, index, input.marks);
  switch (input.kind) {
    case 'bar':
      return barRows(input, niceBounds(input.series), format, title);
    case 'line':
    case 'area':
      return compactLines(input.labels, input.series, input.kind === 'area', {
        bounds: niceBounds(input.series),
        tick: format,
        format,
        title,
        highlight: input.highlight,
        width: input.compactWidth,
      });
    case 'donut':
      return input.series.length === 0 ? undefined : narrowDonut(input);
    case 'progress':
      return barRows(
        { ...input, series: input.series.slice(0, 1) },
        { min: 0, max: Math.max(1, ...(input.series[0]?.values ?? [])), step: 1 },
        format,
        (label, series, index) =>
          `${label}: ${withMarks(String(series.values[index] ?? 0), input.marks)}`,
      );
    default:
      return undefined;
  }
}

/** The drawings beside the wide one, in the order `narrowSvgs` takes them. */
const DRAWING_CLASSES = ['ak-chart-compact', 'ak-chart-compact ak-chart-slim', 'ak-chart-paper'];

/** The narrow drawing of a figure and, for a very narrow column, the slim one. */
export function narrowSvgs(
  narrow: CompactDrawing | undefined,
  slim: CompactDrawing | undefined,
  names: Record<string, string>,
  paper?: CompactDrawing,
): string {
  return [narrow, slim, paper]
    .map((drawing, index) =>
      drawing === undefined
        ? ''
        : `<svg class="${DRAWING_CLASSES[index]}" viewBox="0 0 ${drawing.viewBox.width} ${drawing.viewBox.height}" role="img"${renderAttributes(names)}>${drawing.body}</svg>`,
    )
    .join('');
}

/** Render one chart block as a figure containing SVG, a summary, and a table. */
export function renderChart(input: ChartInput): string {
  if (input.encoded !== undefined) return renderEncodedChart(input, input.encoded);
  const { body, frame } = chartBody(input);
  const narrow = narrowBody(input);
  const slim =
    input.slim && narrow !== undefined
      ? narrowBody({ ...input, compactWidth: SLIM_WIDTH })
      : undefined;
  const chrome = chromeFor(input.marks?.language);
  const summary = withHighlightNote(textSummary(input), input.highlight, chrome);
  const ariaLabel = input.title === undefined ? summary : `${input.title}. ${summary}`;
  const caption =
    input.title === undefined ? '' : `<figcaption>${escapeText(input.title)}</figcaption>`;
  const viewBox = chartViewBox(body, frame.width, frame.height);
  const sheet =
    narrow === undefined ? undefined : sheetDrawing(input.kind, body, viewBox, narrow.body);

  return [
    `<figure class="ak-chart"${renderAttributes({
      'data-ak-kind': input.kind,
      ...chartHints(input.kind, input.series.length, body, frame.width, false),
      'data-ak-compact': narrow === undefined ? undefined : 'on',
      'data-ak-sheet': sheet === undefined ? undefined : 'on',
      'data-ak-highlight': input.highlight?.mode,
    })}>`,
    caption,
    `<div class="ak-chart-canvas"><svg viewBox="${sheet?.viewBox ?? viewBox}" role="img"${renderAttributes(
      {
        'aria-label': ariaLabel,
        'data-ak-chart': input.id,
      },
    )}><title>${escapeText(input.title ?? chrome('Chart'))}</title>${sheet?.body ?? body}</svg>${narrowSvgs(
      narrow,
      slim,
      { 'aria-label': ariaLabel },
    )}</div>`,
    legend(input),
    `<p class="ak-sr">${escapeText(summary)}</p>`,
    `<details class="ak-details"><summary>${chrome('Chart data table')}</summary><div class="ak-chart-table-scroll">${dataTable(input)}</div></details>`,
    '</figure>',
  ]
    .filter((part) => part !== '')
    .join('');
}

/** Escape helper re-exported for chart consumers that build their own chart markup. */
export { escapeAttribute };
