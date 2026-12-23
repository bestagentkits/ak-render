/**
 * What the audience would not see in full. The web deck refuses to write such a
 * slide, and the export asks the same measures, so both give one verdict.
 */

import type { Diagnostic } from '../../diagnostics.js';
import type { ResolvedDeck, ResolvedSlide } from '../geometry.js';
import { slideChart } from '../html/charts.js';
import { arrangeCards, fitRows } from '../html/rows.js';
import type { FontChoice } from '../text-metrics.js';

export interface Clipped {
  objectId: string;
  rule: 'deck/text-overflow' | 'deck/text-tight' | 'deck/table-overflow' | 'deck/chart-overflow';
  message: string;
}

const GEOMETRY = new Set(['deck/text-overflow', 'deck/table-overflow']);
const CHART =
  'the chart has more categories than can be named at a readable size; split it over two slides or group them';

/** The rules of every finding that means clipped content. */
export const CLIPPING: ReadonlySet<string> = new Set([...GEOMETRY, 'deck/chart-overflow']);

/** The slide as the web deck sizes it, and what still does not fit. */
export function fitSlide(
  slide: ResolvedSlide,
  layout: string,
  deck: Pick<ResolvedDeck, 'diagnostics'>,
  heading: FontChoice,
): { slide: ResolvedSlide; clipped: Clipped[]; tight: Clipped[] } {
  const tight: Clipped[] = [];
  const clipped: Clipped[] = deck.diagnostics.flatMap((d) => {
    const rule = String(d.details?.rule);
    if (!GEOMETRY.has(rule) || d.details?.slide !== slide.id || d.nodeId === undefined) return [];
    const message = `${d.message}. To split: copy the slide and divide its content between the two`;
    return [{ objectId: d.nodeId, rule: rule as Clipped['rule'], message }];
  });
  const objects = arrangeCards(layout, slide.objects, heading).map((object) => {
    const fit = fitRows(layout, object, heading);
    if (fit.overflow !== undefined) {
      const what = object.table === undefined ? 'text' : 'table';
      clipped.push({
        objectId: object.id,
        rule: fit.overflow.rule,
        message: `the ${what} does not fit the "${layout}" layout at the smallest readable size: it needs ${fit.overflow.needed} of ${Math.round(object.frame.h)} units of height. To split: copy the slide and divide it between the two, or shorten the text`,
      });
    }
    if (fit.tight !== undefined) {
      tight.push({
        objectId: object.id,
        rule: 'deck/text-tight',
        message: `the text may need ${fit.tight} of ${Math.round(object.frame.h)} units of height at the smallest readable size; look at the slide, and shorten it or split the slide if a line is cut`,
      });
    }
    const source = object.source;
    if (source.type === 'chart' && slideChart(source, 'chart', object.frame).issues.dense) {
      clipped.push({ objectId: object.id, rule: 'deck/chart-overflow', message: CHART });
    }
    return fit.object;
  });
  return { slide: { ...slide, objects }, clipped, tight };
}

export const clippedDiagnostic = (
  found: Clipped,
  path: string,
  slideId: string,
  allowed: boolean,
): Diagnostic => ({
  code: 'SPEC_BOUNDS_ERROR',
  severity: allowed ? 'warning' : 'error',
  path,
  nodeId: found.objectId,
  message: found.message,
  details: { rule: found.rule, slide: slideId },
});
