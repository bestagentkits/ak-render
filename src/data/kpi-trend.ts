/**
 * The direction of a KPI card whose author wrote a signed delta and no
 * `trend`. The schema defaults `trend` to "flat", so only the authored item
 * can tell an omitted direction from a chosen one.
 *
 * A sign says which way a figure moved, never whether that is an improvement,
 * so an inferred direction carries no verdict unless `good` was written too.
 */

import type { IrNode } from '../ir.js';
import { isPlainObject } from '../json.js';

/** "up" or "down" from the sign of a figure; undefined without a sign, a digit or a change. */
export function deltaTrend(delta: string): 'up' | 'down' | undefined {
  const text = delta.trim();
  const sign = text.charAt(0);
  if (sign !== '+' && sign !== '-' && sign !== '−') return undefined;
  // A placeholder such as "-", "- n/a" or "+ TBD" names no figure to read.
  const digits = text.match(/\d/gu);
  // "+0%" and "-0.0" state no change, whatever sign they carry.
  if (digits === null || digits.every((digit) => digit === '0')) return undefined;
  return sign === '+' ? 'up' : 'down';
}

/**
 * Fill `trend` for items that left it out; an authored trend is never changed.
 * Where the direction is inferred and `good` was left out, the schema's default
 * is dropped, so the renderer judges nothing.
 */
export function inferKpiTrends(node: IrNode, rawItems: unknown): void {
  const items = node.props.items;
  if (!Array.isArray(items) || !Array.isArray(rawItems)) return;
  items.forEach((item, index) => {
    const authored: unknown = rawItems[index];
    if (!isPlainObject(item) || !isPlainObject(authored)) return;
    if (authored.trend !== undefined || typeof item.delta !== 'string') return;
    const trend = deltaTrend(item.delta);
    if (trend === undefined) return;
    item.trend = trend;
    if (authored.good === undefined) delete item.good;
  });
}
