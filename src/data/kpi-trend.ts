/**
 * The direction of a KPI card whose author wrote a signed delta and no
 * `trend`. The schema defaults `trend` to "flat", so only the authored item
 * can tell an omitted direction from a chosen one.
 */

import type { IrNode } from '../ir.js';
import { isPlainObject } from '../json.js';

/** "up" or "down" from a leading sign; undefined for unsigned or zero deltas. */
export function deltaTrend(delta: string): 'up' | 'down' | undefined {
  const text = delta.trim();
  const sign = text.charAt(0);
  if (sign !== '+' && sign !== '-' && sign !== '−') return undefined;
  // "+0%" and "-0.0" state no change, whatever sign they carry.
  const digits = text.match(/\d/gu);
  if (digits !== null && digits.every((digit) => digit === '0')) return undefined;
  return sign === '+' ? 'up' : 'down';
}

/** Fill `trend` for items that left it out; an authored trend is never changed. */
export function inferKpiTrends(node: IrNode, rawItems: unknown): void {
  const items = node.props.items;
  if (!Array.isArray(items) || !Array.isArray(rawItems)) return;
  items.forEach((item, index) => {
    const authored: unknown = rawItems[index];
    if (!isPlainObject(item) || !isPlainObject(authored)) return;
    if (authored.trend !== undefined || typeof item.delta !== 'string') return;
    const trend = deltaTrend(item.delta);
    if (trend !== undefined) item.trend = trend;
  });
}
