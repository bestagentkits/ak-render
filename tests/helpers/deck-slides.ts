/** One-slide decks by layout, and what a strict compile says about them. */
import { compileDeck } from '../../src/deck/html/compile.js';

export const slideDeck = (
  layout: string,
  objects: Record<string, unknown>[],
  theme: string | Record<string, unknown> = 'editorial',
) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'Room' },
  theme,
  slides: [{ id: 'a', layout, objects }],
});

/** Words of an ordinary sentence, cut to `length` characters. */
export const words = (length: number): string =>
  'Source: finance ledger export for the quarter, checked by the accounting team before the review and signed off by both leads'
    .repeat(3)
    .slice(0, length)
    .trim();

/** Findings about content that may not be seen, from a compile that writes anyway. */
export function compiled(deck: unknown): { rule: string; severity: string }[] {
  const lost = /overflow|tight/u;
  const found = (diagnostics: { severity: string; details?: Record<string, unknown> }[]) =>
    diagnostics
      .map((d) => ({ rule: String(d.details?.rule), severity: d.severity }))
      .filter((d) => lost.test(d.rule));
  try {
    return found(compileDeck(deck).diagnostics);
  } catch {
    // Refused: what it was refused for, read from a compile that writes anyway.
    return found(compileDeck(deck, { allowOverflow: true }).diagnostics).map((d) => ({
      ...d,
      severity: d.rule.endsWith('overflow') ? 'error' : d.severity,
    }));
  }
}
