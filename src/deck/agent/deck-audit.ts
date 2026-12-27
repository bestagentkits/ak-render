/**
 * A static, browser-free review of a deck for agents: layout problems with the
 * ids to patch, missing alternative text and the talk's total time. It never
 * repeats notes, sources or other private text.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { deckCollisions } from '../collisions.js';
import { reviewDesign } from '../design/review.js';
import { deckNodes } from '../outline.js';
import { validateDeck } from '../validate.js';

export const AUDIT_FINDINGS = 25;

export const AUDIT_SCOPE =
  'static deck audit: layout, text fit, alternative text and design; no browser, preset or publication check ran';

export interface DeckFinding {
  rule: string;
  severity: 'error' | 'warning';
  objects: string[];
  message: string;
  fix?: string;
}

export interface DeckAudit {
  ok: boolean;
  kind: 'deck';
  /** What was checked: a deck has no browser or preset audit. */
  scope: string;
  slides: number;
  seconds: number;
  findings: DeckFinding[];
  /** How many findings were left out of `findings`. */
  omitted?: number;
}

const finding = (d: Diagnostic): DeckFinding => ({
  rule: String(d.details?.rule ?? d.code),
  severity: d.severity === 'error' ? 'error' : 'warning',
  objects: d.nodeId === undefined ? [] : [d.nodeId],
  message: `${d.path}: ${d.message}`,
});

export function auditDeck(input: unknown): DeckAudit {
  const { deck, diagnostics } = validateDeck(input, { strict: true });
  const explained = new Set(['deck/overlap', 'deck/bounds']);
  const findings: DeckFinding[] = [
    ...diagnostics.filter((d) => !explained.has(String(d.details?.rule))).map(finding),
    ...deckCollisions(diagnostics).map((c) => ({ ...c, severity: 'warning' as const })),
  ];
  for (const { block, value } of deckNodes(deck)) {
    if ((block.type === 'image' || block.type === 'chart') && value.alt === undefined) {
      findings.push({
        rule: 'deck/missing-alt',
        severity: 'warning',
        objects: [block.id],
        message: `${block.type} "${block.id}" has no alternative text`,
        fix: 'add a short "alt" that says what it shows',
      });
    }
  }
  if (deck !== undefined) {
    for (const { rule, severity, objects, message, fix } of reviewDesign(deck)) {
      findings.push({ rule, severity, objects, message, fix });
    }
  }
  findings.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  const slides = deck?.slides.filter((slide) => slide.hidden !== true) ?? [];
  return {
    ok: !findings.some((f) => f.severity === 'error'),
    kind: 'deck',
    scope: AUDIT_SCOPE,
    slides: slides.length,
    seconds: slides.reduce((total, slide) => total + (slide.duration ?? 0), 0),
    findings: findings.slice(0, AUDIT_FINDINGS),
    ...(findings.length > AUDIT_FINDINGS ? { omitted: findings.length - AUDIT_FINDINGS } : {}),
  };
}
