/** Running what the vector and image engines made, and saying why they made nothing. */

import type { VectorEditResult, VectorProblem } from '../../../vector/types.js';
import type { App } from '../app.js';
import { type MessageKey, t } from '../i18n.js';

const REFUSALS: Partial<Record<VectorProblem['code'], MessageKey>> = {
  VECTOR_LOCKED: 'refusedLocked',
  VECTOR_BOUNDS: 'errBounds',
  VECTOR_TARGET: 'vectorTarget',
};

export const engineRefusal = (code: VectorProblem['code']): string =>
  t(REFUSALS[code] ?? 'vectorRefused');

/** One batch from the engine is one undo step. Returns whether it was applied. */
export function runEngine(
  app: App,
  result: VectorEditResult,
  label: string,
  gesture?: string,
): boolean {
  if (!result.ok) {
    app.message(engineRefusal(result.code));
    return false;
  }
  return app.run(result.commands, { label, ...(gesture ? { gesture } : {}) });
}
