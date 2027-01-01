/**
 * Gauge and treemap. A gauge is a 180° band with an optional target tick; a
 * treemap is a squarified layout of tinted, labelled cells.
 */

import { COMPACT_WIDTH, SLIM_WIDTH } from './chart-compact.js';
import { compactTreemap } from './chart-compact-plot.js';
import { toneClass } from './chart-highlight.js';
import { numberFormatter, round, seriesClass, WIDTH } from './chart-scales.js';
import { clipText, rectPath } from './chart-svg-parts.js';
import { squarify } from './chart-treemap-layout.js';
import type { ChartInput, EncodedChart, KindRender } from './chart-types.js';
import { totalClass } from './charts.js';
import { chromeFor } from './chrome-strings.js';
import { escapeText } from './escape.js';

const TREEMAP_HEIGHT = 360;

function arcPoint(cx: number, cy: number, radius: number, angle: number): string {
  return `${round(cx + radius * Math.cos(angle))},${round(cy + radius * Math.sin(angle))}`;
}

/** An annular band from `from` to `to` (radians, clockwise in SVG space). */
function band(cx: number, cy: number, outer: number, inner: number, from: number, to: number) {
  return `M${arcPoint(cx, cy, outer, from)} A${outer},${outer} 0 0 1 ${arcPoint(cx, cy, outer, to)} L${arcPoint(
    cx,
    cy,
    inner,
    to,
  )} A${inner},${inner} 0 0 0 ${arcPoint(cx, cy, inner, from)} Z`;
}

interface GaugeDial {
  cx: number;
  cy: number;
  outer: number;
  inner: number;
  /** Set on the slim dial: its width, and the longest total its hole takes whole. */
  slim?: { width: number; whole: number };
}

interface GaugeReading {
  label: string;
  ratio: number;
  value: string;
  min: string;
  max: string;
  /** The tooltip on the filled band. */
  title: string;
  target?: { ratio: number; text: string };
}

/**
 * The band, target tick and figures of one dial. The target is named beside its
 * tick, or on its own line under the dial where the sides have no room for it.
 */
function gaugeBody(dial: GaugeDial, reading: GaugeReading, targetBelow: boolean): string {
  const { cx, cy, outer, inner } = dial;
  const start = Math.PI;
  const parts = [
    `<path class="ak-chart-track" d="${band(cx, cy, outer, inner, start, 2 * Math.PI)}"/>`,
  ];
  const { slim } = dial;
  // On a slim dial a long bound is moved in from the edge it would cross.
  const within = (x: number, text: string): number => {
    if (slim === undefined) return x;
    const half = text.length * 4.2;
    return round(Math.min(Math.max(x, half), slim.width - half));
  };
  if (reading.ratio > 0) {
    parts.push(
      `<path class="ak-chart-slice ak-chart-gauge ${seriesClass(0)}" tabindex="0" d="${band(
        cx,
        cy,
        outer,
        inner,
        start,
        start + Math.PI * reading.ratio,
      )}"><title>${escapeText(reading.title)}</title></path>`,
    );
  }
  const target = reading.target;
  if (target !== undefined) {
    const angle = start + Math.PI * target.ratio;
    parts.push(
      `<line class="ak-chart-target" x1="${round(cx + (inner - 8) * Math.cos(angle))}" y1="${round(
        cy + (inner - 8) * Math.sin(angle),
      )}" x2="${round(cx + (outer + 8) * Math.cos(angle))}" y2="${round(cy + (outer + 8) * Math.sin(angle))}"/>`,
      targetBelow
        ? `<text class="ak-chart-label" x="${cx}" y="${cy + 46}" text-anchor="middle">${escapeText(target.text)}</text>`
        : `<text class="ak-chart-label" x="${round(cx + (outer + 16) * Math.cos(angle))}" y="${round(
            cy + (outer + 16) * Math.sin(angle),
          )}" text-anchor="${Math.cos(angle) < -0.2 ? 'end' : Math.cos(angle) > 0.2 ? 'start' : 'middle'}">${escapeText(
            target.text,
          )}</text>`,
    );
  }
  parts.push(
    `<text class="${totalClass(reading.value, slim?.whole ?? Number.POSITIVE_INFINITY)}" x="${cx}" y="${cy - 14}" text-anchor="middle">${escapeText(reading.value)}</text>`,
    `<text class="ak-chart-label" x="${cx}" y="${cy + 6}" text-anchor="middle">${escapeText(reading.label)}</text>`,
    `<text class="ak-chart-label" x="${within(cx - (outer + inner) / 2, reading.min)}" y="${cy + 22}" text-anchor="middle">${escapeText(
      reading.min,
    )}</text>`,
    `<text class="ak-chart-label" x="${within(cx + (outer + inner) / 2, reading.max)}" y="${cy + 22}" text-anchor="middle">${escapeText(
      reading.max,
    )}</text>`,
  );
  return parts.join('');
}

export function gaugeChart(input: ChartInput, encoded: EncodedChart): KindRender {
  const format = numberFormatter(encoded.value.format);
  const min = encoded.value.min ?? 0;
  const max = encoded.value.max ?? 100;
  const value = input.series[0]?.values[0] ?? 0;
  const share = (amount: number) =>
    max > min ? Math.min(1, Math.max(0, (amount - min) / (max - min))) : 0;
  const label = input.labels[0] ?? input.series[0]?.label ?? '';
  const target = encoded.target;
  const chrome = chromeFor(input.marks?.language);
  const reading: GaugeReading = {
    label,
    ratio: share(value),
    value: format(value),
    min: format(min),
    max: format(max),
    title: chrome('{label}: {value} of {max}', { label, value: format(value), max: format(max) }),
  };
  let targetText = '';
  if (target !== undefined && max > min) {
    reading.target = {
      ratio: share(target),
      text: chrome('Target {value}', { value: format(target) }),
    };
    targetText = `; ${chrome('target {value}', { value: format(target) })}`;
  }
  const slim = input.compactWidth === SLIM_WIDTH;
  const dial: GaugeDial = slim
    ? {
        cx: SLIM_WIDTH / 2,
        cy: 118,
        outer: 104,
        inner: 76,
        slim: { width: SLIM_WIDTH, whole: 6 },
      }
    : { cx: COMPACT_WIDTH / 2, cy: 160, outer: 140, inner: 104 };
  return {
    body: gaugeBody({ cx: WIDTH / 2, cy: 200, outer: 160, inner: 118 }, reading, false),
    viewBox: { width: WIDTH, height: 232 },
    compact: {
      body: gaugeBody(
        dial,
        // The label sits inside the band, so it is clipped to the hole.
        { ...reading, label: clipText(label, slim ? 15 : 22) },
        true,
      ),
      // The dial's centre line, then room for the bounds and the target.
      viewBox: {
        width: dial.cx * 2,
        height: dial.cy + (reading.target === undefined ? 30 : 54),
      },
    },
    legend: [],
    summary: `${chrome('{label}: {value} on a scale of {min} to {max}', {
      label,
      value: format(value),
      min: format(min),
      max: format(max),
    })}${targetText}.`,
    table: {
      columns: [
        { label: chrome('Measure'), numeric: false },
        { label: chrome('Value'), numeric: true },
        { label: chrome('Minimum'), numeric: true },
        { label: chrome('Maximum'), numeric: true },
        ...(target === undefined ? [] : [{ label: chrome('Target'), numeric: true }]),
      ],
      rows: [
        [
          label,
          format(value),
          format(min),
          format(max),
          ...(target === undefined ? [] : [format(target)]),
        ],
      ],
    },
  };
}

export function treemapChart(input: ChartInput, encoded: EncodedChart): KindRender {
  const format = numberFormatter(encoded.value.format);
  const share = numberFormatter({ format: 'percent', marks: input.marks });
  const values = input.labels.map((_, index) => input.series[0]?.values[index] ?? 0);
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0);
  const rects = squarify(values, { x: 0, y: 0, width: WIDTH, height: TREEMAP_HEIGHT });
  const parts: string[] = [];
  rects.forEach((rect, index) => {
    const value = values[index] ?? 0;
    if (value <= 0 || rect.width <= 0 || rect.height <= 0) return;
    const label = input.labels[index] ?? '';
    const percent = total > 0 ? share((value / total) * 100) : '';
    parts.push(
      `<path class="ak-chart-cell ${toneClass(input.highlight, index, index)}" tabindex="0" d="${rectPath(
        rect.x + 1.5,
        rect.y + 1.5,
        Math.max(0, rect.width - 3),
        Math.max(0, rect.height - 3),
      )}"><title>${escapeText(`${label}: ${format(value)} (${percent})`)}</title></path>`,
    );
    if (rect.width >= 64 && rect.height >= 34) {
      parts.push(
        `<text class="ak-chart-cell-label" x="${round(rect.x + 10)}" y="${round(rect.y + 22)}">${escapeText(
          clipText(label, Math.floor((rect.width - 16) / 7.5)),
        )}</text>`,
      );
      if (rect.height >= 54) {
        parts.push(
          `<text class="ak-chart-cell-value" x="${round(rect.x + 10)}" y="${round(rect.y + 40)}">${escapeText(
            clipText(`${format(value)} · ${percent}`, Math.floor((rect.width - 16) / 7)),
          )}</text>`,
        );
      }
    }
  });
  return {
    body: parts.join(''),
    viewBox: { width: WIDTH, height: TREEMAP_HEIGHT },
    compact: compactTreemap(
      input.labels.map((label, index) => {
        const value = values[index] ?? 0;
        const percent = total > 0 ? share((Math.max(0, value) / total) * 100) : '';
        return {
          label,
          value,
          figure: `${format(value)} · ${percent}`,
          title: `${label}: ${format(value)} (${percent})`,
          tone: toneClass(input.highlight, index, index),
        };
      }),
      input.compactWidth,
    ),
    legend: [],
    summary: `${input.series[0]?.label ?? 'Total'} ${format(total)}: ${input.labels
      .map((label, index) => {
        const value = values[index] ?? 0;
        return `${label} ${format(value)}${total > 0 ? ` (${share((Math.max(0, value) / total) * 100)})` : ''}`;
      })
      .join(', ')}`,
  };
}
