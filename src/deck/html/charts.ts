/**
 * Slide charts, drawn at the size they are shown so their type is in stage
 * units. Column, line and area reuse the page renderers; bar and part-to-whole
 * charts need slide-specific layouts. Each chart is drawn twice, wide for the
 * stage and compact for the reflowed phone view, and always carries its data as
 * a table for assistive technology.
 */

import { formatNumber, niceBounds, round, seriesClass } from '../../render/chart-scales.js';
import { gridAndTicks, pointTitle } from '../../render/chart-svg-parts.js';
import { barChart, type CartesianOptions, lineChart } from '../../render/charts.js';
import { escapeAttribute, escapeText } from '../../render/escape.js';
import type { ChartObject } from '../types.js';

interface Size {
  width: number;
  height: number;
}

/** Above this many marks, value labels would collide, so only axes remain. */
const LABEL_BUDGET = 24;

const svg = (size: Size, variant: string, label: string, body: string): string =>
  `<svg class="ak-plot ak-plot--${variant}" viewBox="0 0 ${size.width} ${size.height}" role="img" aria-label="${escapeAttribute(label)}">${body}</svg>`;

function input(chart: ChartObject, id: string) {
  return {
    kind: chart.chart,
    id,
    labels: chart.categories,
    series: chart.series.map((s) => ({ label: s.name, values: s.values })),
  };
}

function cartesian(chart: ChartObject, id: string, size: Size, compact: boolean): string {
  const data = input(chart, id);
  const bounds = niceBounds(data.series);
  const frame = {
    ...size,
    top: 28,
    right: 12,
    bottom: compact ? 30 : 34,
    left: compact ? 44 : 64,
  };
  const options: CartesianOptions = {
    frame,
    bounds,
    grid: gridAndTicks(bounds, frame),
    format: formatNumber,
    title: pointTitle,
  };
  return chart.chart === 'column'
    ? barChart(data, options)
    : lineChart(data, chart.chart === 'area', options);
}

function horizontal(chart: ChartObject, size: Size, compact: boolean): string {
  const bounds = niceBounds(input(chart, '').series);
  const left = compact ? 108 : 220;
  const right = 64;
  const rows = chart.categories.length;
  const row = size.height / rows;
  const count = chart.series.length;
  const thick = Math.max(2, Math.min(40, (row * 0.68) / count));
  const span = bounds.max - bounds.min || 1;
  const x = (value: number): number =>
    round(left + ((value - bounds.min) / span) * (size.width - left - right));
  const zero = x(Math.min(Math.max(0, bounds.min), bounds.max));
  return chart.categories
    .map((category, i) => {
      const top = i * row + (row - thick * count) / 2;
      const bars = chart.series
        .map((series, s) => {
          const value = series.values[i] ?? 0;
          const end = x(value);
          const y = round(top + s * thick);
          return `<rect class="ak-chart-bar ak-chart-bar--flat ${seriesClass(s)}" x="${Math.min(zero, end)}" y="${y}" width="${round(Math.abs(end - zero))}" height="${round(thick - 2)}" rx="3"/><text class="ak-chart-value" x="${Math.max(zero, end) + 8}" y="${round(y + thick / 2 + 4)}">${escapeText(formatNumber(value))}</text>`;
        })
        .join('');
      return `<text class="ak-chart-label" x="${left - 14}" y="${round(i * row + row / 2 + 5)}" text-anchor="end">${escapeText(category)}</text>${bars}`;
    })
    .join('');
}

function radial(chart: ChartObject, size: Size, compact: boolean): string {
  const series = chart.series[0];
  if (series === undefined) return '';
  const values = chart.categories.map((_, i) => Math.max(series.values[i] ?? 0, 0));
  const sum = values.reduce((a, b) => a + b, 0);
  const total = sum || 1;
  const radius = compact ? 96 : Math.min(size.height / 2 - 4, size.width / 4);
  const inner = chart.chart === 'doughnut' ? radius * 0.64 : 0;
  const cx = compact ? size.width / 2 : size.width * 0.3;
  const cy = compact ? radius + 4 : size.height / 2;
  const point = (angle: number, r: number): string =>
    `${round(cx + r * Math.cos(angle))},${round(cy + r * Math.sin(angle))}`;
  let angle = -Math.PI / 2;
  const slices = values.map((value, i) => {
    const sweep = Math.min((value / total) * Math.PI * 2, Math.PI * 2 - 0.0001);
    const start = angle;
    angle += sweep;
    const large = sweep > Math.PI ? 1 : 0;
    const arc = `M${point(start, radius)} A${round(radius)},${round(radius)} 0 ${large} 1 ${point(angle, radius)}`;
    const back =
      inner > 0
        ? `L${point(angle, inner)} A${round(inner)},${round(inner)} 0 ${large} 0 ${point(start, inner)}`
        : `L${round(cx)},${round(cy)}`;
    return `<path class="ak-chart-slice ${seriesClass(i)}" d="${arc} ${back} Z"/>`;
  });
  const legendX = compact ? 16 : size.width * 0.58;
  const rowH = compact ? 30 : Math.min(52, size.height / values.length);
  const legendTop = compact ? radius * 2 + 30 : (size.height - rowH * values.length) / 2;
  const legend = values.map((value, i) => {
    const y = round(legendTop + i * rowH + rowH / 2);
    return `<rect class="ak-chart-swatch ${seriesClass(i)}" x="${round(legendX)}" y="${y - 8}" width="16" height="16" rx="4"/><text class="ak-chart-key" x="${round(legendX + 28)}" y="${y + 6}">${escapeText(chart.categories[i] ?? '')}</text><text class="ak-chart-share" x="${compact ? size.width - 16 : size.width - 40}" y="${y + 6}" text-anchor="end">${round(Math.round((value / total) * 1000) / 10)}%</text>`;
  });
  const centre =
    inner > 0
      ? `<text class="ak-chart-total" x="${round(cx)}" y="${round(cy + 8)}" text-anchor="middle">${escapeText(formatNumber(sum))}</text><text class="ak-chart-label" x="${round(cx)}" y="${round(cy + 34)}" text-anchor="middle">${escapeText(series.name)}</text>`
      : '';
  return `${slices.join('')}${centre}${legend.join('')}`;
}

function table(chart: ChartObject): string {
  const head = chart.categories.map((c) => `<th scope="col">${escapeText(c)}</th>`).join('');
  const rows = chart.series
    .map(
      (s) =>
        `<tr><th scope="row">${escapeText(s.name)}</th>${s.values.map((v) => `<td>${escapeText(formatNumber(v))}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<table class="ak-sr"><caption>${escapeText(chart.title ?? 'Chart data')}</caption><thead><tr><th scope="col">Series</th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** The inner markup of a chart object of the given stage size. */
export function slideChart(chart: ChartObject, id: string, box: { w: number; h: number }): string {
  const round1 = chart.chart === 'pie' || chart.chart === 'doughnut';
  const legendRow = !round1 && chart.series.length > 1;
  const head = (chart.title === undefined ? 0 : 36) + (legendRow ? 30 : 0);
  const wide = { width: Math.round(box.w), height: Math.max(80, Math.round(box.h - head)) };
  const compact = {
    width: 360,
    height: round1
      ? 222 + chart.categories.length * 30
      : chart.chart === 'bar'
        ? Math.max(200, chart.categories.length * 26 * chart.series.length)
        : 250,
  };
  const label =
    chart.alt ??
    `${chart.title ?? `${chart.chart} chart`}. ${chart.series.map((s) => `${s.name}: ${s.values.map((v, i) => `${chart.categories[i]} ${v}`).join(', ')}`).join('. ')}`;
  const draw = (size: Size, small: boolean): string => {
    if (round1) return radial(chart, size, small);
    if (chart.chart === 'bar') return horizontal(chart, size, small);
    return cartesian(chart, `${id}-${small ? 's' : 'w'}`, size, small);
  };
  const marks = chart.categories.length * chart.series.length;
  const title =
    chart.title === undefined
      ? ''
      : `<p class="ak-plot-title" aria-hidden="true">${escapeText(chart.title)}</p>`;
  const legend = legendRow
    ? `<ul class="ak-plot-legend" aria-hidden="true">${chart.series.map((s, i) => `<li class="${seriesClass(i)}">${escapeText(s.name)}</li>`).join('')}</ul>`
    : '';
  return `<div class="ak-deck-chart${marks <= LABEL_BUDGET ? ' ak-deck-chart--labeled' : ''}">${title}${legend}${svg(wide, 'wide', label, draw(wide, false))}${svg(compact, 'compact', label, draw(compact, true))}${table(chart)}</div>`;
}
