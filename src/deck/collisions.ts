/**
 * Explains overlapping and off-stage objects from the findings validation
 * already makes; it changes nothing and adds no second geometry rule.
 */

import type { Diagnostic } from '../diagnostics.js';

export interface Collision {
  rule: 'deck/overlap' | 'deck/off-stage';
  objects: string[];
  message: string;
  fix: string;
}

export function deckCollisions(diagnostics: readonly Diagnostic[]): Collision[] {
  const out: Collision[] = [];
  for (const d of diagnostics) {
    if (d.details?.rule === 'deck/overlap') {
      for (const pair of d.details.pairs as [string, string][]) {
        out.push({
          rule: 'deck/overlap',
          objects: [...pair],
          message: `"${pair[0]}" and "${pair[1]}" cover each other on slide "${String(d.details.slide)}"`,
          fix: `move or resize "${pair[1]}" (patch its frame), or give them different slots`,
        });
      }
    } else if (d.details?.rule === 'deck/bounds') {
      out.push({
        rule: 'deck/off-stage',
        objects: d.nodeId === undefined ? [] : [d.nodeId],
        message: `${d.path}: ${d.message}`,
        fix: 'move or resize the frame so it stays inside the 1280 x 720 stage',
      });
    }
  }
  return out;
}
