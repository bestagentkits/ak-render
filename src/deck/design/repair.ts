/**
 * Bounded repairs of presentation: a size or colour that was set by hand is
 * given back to the theme, and a hand-placed object back to its slot. No word,
 * number or picture changes, a lock is never overridden, and it stops after two
 * passes whatever is left.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { resetObject } from '../arrange.js';
import { deckCollisions } from '../collisions.js';
import type { DeckEditResult } from '../edit-core.js';
import { withDeckIds } from '../identity.js';
import { updateObject } from '../operations.js';
import type { DeckDocument, DeckObject } from '../types.js';
import { validateDeck } from '../validate.js';
import { reviewDesign } from './review.js';

export const REPAIR_PASSES = 2;

export interface RepairChange {
  pass: number;
  object: string;
  rule: string;
  change: 'fontSize removed' | 'color removed' | 'returned to its slot';
}

export interface RepairIssue {
  rule: string;
  objects: string[];
  message: string;
  /** Why it was not repaired, where a repair was tried. */
  reason?: string;
}

export interface DeckRepair {
  /** False when the input is not a usable deck; see `diagnostics`. */
  ok: boolean;
  diagnostics: Diagnostic[];
  deck?: DeckDocument;
  passes: number;
  applied: RepairChange[];
  unresolved: RepairIssue[];
}

const TOO_SMALL = new Set([
  'deck/font-size-below-minimum',
  'design/distance-readability',
  'deck/text-overflow',
  'deck/text-likely-cut',
  'deck/text-tight',
  'design/hierarchy',
]);
const MISPLACED = new Set([
  'deck/overlap',
  'deck/text-overflow',
  'deck/table-overflow',
  'design/logo-overlap',
]);

function issues(deck: DeckDocument): RepairIssue[] {
  const { diagnostics } = validateDeck(deck, { strict: true });
  const overlaps = deckCollisions(diagnostics);
  return [
    ...diagnostics
      .filter((d) => d.details?.rule !== 'deck/overlap')
      .map((d) => ({
        rule: String(d.details?.rule ?? d.code),
        objects: d.nodeId === undefined ? [] : [d.nodeId],
        message: `${d.path}: ${d.message}`,
      })),
    ...overlaps.map(({ rule, objects, message }) => ({ rule, objects, message })),
    ...reviewDesign(deck).map(({ rule, objects, message }) => ({ rule, objects, message })),
  ];
}

function objectsById(deck: DeckDocument): Map<string, DeckObject> {
  return new Map(
    deck.slides.flatMap((s) => (s.objects ?? []).map((o) => [o.id as string, o] as const)),
  );
}

interface Attempt {
  change: RepairChange['change'];
  run: (deck: DeckDocument) => DeckEditResult;
}

function attempts(rule: string, object: DeckObject): Attempt[] {
  const id = object.id as string;
  const out: Attempt[] = [];
  if (TOO_SMALL.has(rule) && 'fontSize' in object && object.fontSize !== undefined) {
    out.push({ change: 'fontSize removed', run: (d) => updateObject(d, id, { fontSize: null }) });
  }
  if (rule === 'design/contrast' && 'color' in object && object.color !== undefined) {
    out.push({ change: 'color removed', run: (d) => updateObject(d, id, { color: null }) });
  }
  // A picture or shape behind the logo is composition; moving it is the author's call.
  const backdrop =
    rule === 'design/logo-overlap' && (object.type === 'image' || object.type === 'shape');
  if (MISPLACED.has(rule) && !backdrop && object.frame !== undefined) {
    out.push({ change: 'returned to its slot', run: (d) => resetObject(d, id) });
  }
  return out;
}

export function repairDeck(input: unknown): DeckRepair {
  const checked = validateDeck(input);
  if (checked.deck === undefined) {
    return {
      ok: false,
      diagnostics: checked.diagnostics,
      passes: 0,
      applied: [],
      unresolved: [],
    };
  }
  // Ids are written out so that every finding names an object an edit can reach.
  let deck = withDeckIds(checked.deck);
  const applied: RepairChange[] = [];
  const refused = new Map<string, string>();
  let passes = 0;
  let open = issues(deck);
  while (passes < REPAIR_PASSES && open.length > 0) {
    const before = applied.length;
    for (const issue of open) {
      for (const id of issue.objects) {
        const object = objectsById(deck).get(id);
        if (object === undefined) continue;
        for (const attempt of attempts(issue.rule, object)) {
          const result = attempt.run(deck);
          if (!result.ok) {
            refused.set(`${issue.rule} ${id}`, result.diagnostics[0]?.message ?? 'refused');
            continue;
          }
          deck = result.deck;
          applied.push({ pass: passes + 1, object: id, rule: issue.rule, change: attempt.change });
        }
      }
    }
    if (applied.length === before) break;
    passes += 1;
    open = issues(deck);
  }
  const unresolved = open.map((issue) => {
    const reason = issue.objects.map((id) => refused.get(`${issue.rule} ${id}`)).find(Boolean);
    return reason === undefined ? issue : { ...issue, reason };
  });
  return { ok: true, diagnostics: checked.diagnostics, deck, passes, applied, unresolved };
}
