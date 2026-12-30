/**
 * A static, browser-free review of a deck for agents: layout problems with the
 * ids to patch, missing alternative text and the talk's total time. It never
 * repeats notes, sources or other private text.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { isPlainObject } from '../../json.js';
import { parseSpec } from '../../spec/parse.js';
import { deckCollisions } from '../collisions.js';
import { reviewDesign } from '../design/review.js';
import { deckIds } from '../identity.js';
import { deckNodes } from '../outline.js';
import type { DeckDocument } from '../types.js';
import { validateDeck } from '../validate.js';

export const AUDIT_FINDINGS = 25;

export const AUDIT_SCOPE =
  'static deck audit: layout, text fit, alternative text and design; no browser, preset or publication check ran';

export interface DeckFinding {
  rule: string;
  severity: 'error' | 'warning';
  objects: string[];
  /** Where each of `objects` is written, as a JSON path; else the finding's slide. */
  paths?: string[];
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

/** The JSON path of every slide, object and group, by the id a finding names. */
function writtenPaths(deck: DeckDocument): Map<string, string> {
  const ids = deckIds(deck);
  const paths = new Map<string, string>();
  deck.slides.forEach((slide, i) => {
    paths.set(ids.slides[i] as string, `slides[${i}]`);
    ids.objects[i]?.forEach((id, j) => {
      paths.set(id, `slides[${i}].objects[${j}]`);
    });
    slide.groups?.forEach((group, k) => {
      paths.set(group.id, `slides[${i}].groups[${k}]`);
    });
  });
  return paths;
}

/** Adds where to edit; a message from a diagnostic already begins with it. */
function located(found: DeckFinding, paths: Map<string, string>, slide?: string): DeckFinding {
  const named = found.objects.length > 0 ? found.objects : slide === undefined ? [] : [slide];
  const at = named.flatMap((id) => paths.get(id) ?? []);
  if (at.length === 0) return found;
  const message = found.message.startsWith('slides[')
    ? found.message
    : `${at.join(', ')}: ${found.message}`;
  return { ...found, paths: at, message };
}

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
  // Ids are derived from where a thing is written, so an id finds its path again.
  const written =
    deck ??
    (findings.some((f) => f.objects.length > 0) ? (parseSpec(input) as DeckDocument) : undefined);
  const paths =
    written !== undefined && isPlainObject(written) && Array.isArray(written.slides)
      ? writtenPaths(written)
      : new Map<string, string>();
  const placed = findings.map((found) => located(found, paths));
  if (deck !== undefined) {
    for (const { rule, severity, objects, slide, message, fix } of reviewDesign(deck)) {
      placed.push(located({ rule, severity, objects, message, fix }, paths, slide));
    }
  }
  placed.sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error'));
  const slides = deck?.slides.filter((slide) => slide.hidden !== true) ?? [];
  return {
    ok: !placed.some((f) => f.severity === 'error'),
    kind: 'deck',
    scope: AUDIT_SCOPE,
    slides: slides.length,
    seconds: slides.reduce((total, slide) => total + (slide.duration ?? 0), 0),
    findings: placed.slice(0, AUDIT_FINDINGS),
    ...(placed.length > AUDIT_FINDINGS ? { omitted: placed.length - AUDIT_FINDINGS } : {}),
  };
}
