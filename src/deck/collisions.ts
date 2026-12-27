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
      const manual = new Set(d.details.manual as string[] | undefined);
      for (const pair of d.details.pairs as [string, string][]) {
        const [hand] = [pair[1], pair[0]].filter((id) => manual.has(id));
        out.push({
          rule: 'deck/overlap',
          objects: [...pair],
          message: `"${pair[0]}" and "${pair[1]}" cover each other on slide "${String(d.details.slide)}"${
            hand === undefined
              ? ''
              : `: "${hand}" has a hand-placed frame, which auto layout does not move around`
          }`,
          fix:
            hand === undefined
              ? `move or resize "${pair[1]}" (patch its frame), or give them different slots`
              : `move or resize "${hand}" (patch its frame), or remove its frame to return it to the layout`,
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
