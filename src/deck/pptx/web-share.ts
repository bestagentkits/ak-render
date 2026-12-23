/**
 * How the web deck composes a pie or doughnut: the diameter, and where each
 * legend entry and share goes. It is read from the web's own drawing, so two
 * share charts on a slide are set alike in both outputs.
 */

import { slideChart } from '../html/charts.js';
import type { ChartObject } from '../types.js';

export interface ShareEntry {
  /** The left of the key, the middle of the entry and where the share ends. */
  x: number;
  y: number;
  end: number;
  lines: string[];
  share: string;
}

export interface ShareLayout {
  /** The square the circle fills, from the chart frame's corner. */
  plot: { x: number; y: number; w: number; h: number };
  entries: ShareEntry[];
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};
const plain = (text: string): string =>
  text.replace(/&(?:amp|lt|gt|quot|#39);/gu, (entity) => ENTITIES[entity] ?? entity);

const ENTRY =
  /<rect class="ak-chart-swatch [^"]*" x="([\d.-]+)" y="([\d.-]+)"[^>]*\/><text class="ak-chart-key"[^>]*>((?:<tspan[^>]*>[^<]*<\/tspan>)*)<\/text><text class="ak-chart-share" x="([\d.-]+)"[^>]*>([^<]*)<\/text>/gu;

/** `undefined` where the web deck does not list every slice. */
export function webShareLayout(
  chart: ChartObject,
  frame: { w: number; h: number },
): ShareLayout | undefined {
  const { html } = slideChart(chart, 'share', frame);
  const start = html.indexOf('<svg class="ak-plot ak-plot--wide"');
  const wide = html.slice(start, html.indexOf('</svg>', start));
  const height = /viewBox="0 0 [\d.]+ ([\d.]+)"/u.exec(wide);
  const arc = /<path class="ak-chart-slice [^"]*" d="M([\d.-]+),([\d.-]+) A([\d.-]+),/u.exec(wide);
  if (start < 0 || height === null || arc === null) return undefined;
  // What the title and its gap take above the drawing.
  const head = Math.max(0, frame.h - Number(height[1]));
  // The first slice starts at the top of the circle.
  const [cx, top, radius] = [Number(arc[1]), Number(arc[2]), Number(arc[3])];
  const entries = [...wide.matchAll(ENTRY)].map(
    (found): ShareEntry => ({
      x: Number(found[1]),
      y: head + Number(found[2]) + 8,
      end: Number(found[4]),
      lines: [...(found[3] ?? '').matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/gu)].map((line) =>
        plain(line[1] ?? ''),
      ),
      share: found[5] ?? '',
    }),
  );
  if (entries.length !== chart.categories.length) return undefined;
  return { plot: { x: cx - radius, y: head + top, w: 2 * radius, h: 2 * radius }, entries };
}
