/**
 * Bounded repairs of presentation: a size or colour that was set by hand is
 * given back to the theme, and a hand-placed object back to its slot. No word,
 * number or picture changes, a lock is never overridden, a change is made only
 * where its finding clears or lessens without worsening clipping or low
 * contrast on the slide. It stops after two passes whatever is left.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { resetObject } from '../arrange.js';
import { deckCollisions } from '../collisions.js';
import type { DeckEditResult } from '../edit-core.js';
import { deckFonts, type ResolvedObject, resolveDeck } from '../geometry.js';
import { compileDeck } from '../html/compile.js';
import { fitRows } from '../html/rows.js';
import { withDeckIds } from '../identity.js';
import { updateObject } from '../operations.js';
import type { DeckDocument, DeckObject } from '../types.js';
import { validateDeck } from '../validate.js';
import { logoBox } from './brand.js';
import { ratiosOf, reviewDesign, worstContrast } from './review.js';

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

/** A finding with the numbers validation measured it by. */
type Found = RepairIssue & { details?: Record<string, unknown> | undefined };

function issues(deck: DeckDocument): Found[] {
  const { diagnostics } = validateDeck(deck, { strict: true });
  const overlaps = deckCollisions(diagnostics);
  return [
    ...diagnostics
      .filter((d) => d.details?.rule !== 'deck/overlap')
      .map((d) => ({
        rule: String(d.details?.rule ?? d.code),
        objects: d.nodeId === undefined ? [] : [d.nodeId],
        message: `${d.path}: ${d.message}`,
        details: d.details,
      })),
    ...overlaps.map(({ rule, objects, message }) => ({ rule, objects, message })),
    ...reviewDesign(deck).map(({ rule, objects, message }) => ({ rule, objects, message })),
  ];
}

/** Text that does not fit, from a risk to a certain cut. It is weighed as one. */
const FIT: Record<string, number> = {
  'deck/text-tight': 1,
  'deck/text-likely-cut': 2,
  'deck/table-overflow': 3,
  'deck/text-overflow': 3,
};

/** Every way the stage says content may not all be seen or read, worst highest. */
const CUT_LEVEL: Record<string, number> = {
  ...FIT,
  'deck/block-tight': 1,
  'deck/chart-label-truncated': 1,
  'deck/chart-label-omitted': 1,
  'deck/frame-text-small': 1,
  'deck/block-likely-cut': 2,
  'deck/block-overflow': 3,
  'deck/chart-overflow': 3,
};

interface Cut {
  level: number;
  /** Units of height missing, where the finding is measured. */
  excess: number;
  w: number;
  h: number;
}

/** Isolate the edited slide, including neighbours whose text might reflow. */
function slideOf(deck: DeckDocument, id: string): DeckDocument {
  const slide = deck.slides.find((s) => s.objects?.some((o) => o.id === id));
  return { ...deck, slides: slide === undefined ? [] : [{ ...slide, hidden: false }] };
}

function contrastsOf(alone: DeckDocument) {
  const { slides, theme } = resolveDeck(alone);
  const slide = slides[0];
  const out = new Map<string, ReturnType<typeof ratiosOf>>();
  if (slide === undefined) return out;
  const visible = slide.objects.filter((o) => !o.hidden);
  for (const object of visible) {
    if (object.type === 'text') out.set(object.id, ratiosOf(theme, slide, object, visible));
  }
  return out;
}

/** A better worst ratio can hide a loss in the other scheme or a smaller font. */
function contrastRisk(before: DeckDocument, after: DeckDocument): string | undefined {
  const was = contrastsOf(before);
  for (const [id, ratios] of contrastsOf(after)) {
    const previous = was.get(id) ?? [];
    if (previous.length > 0 && ratios.length === 0) {
      return `make the contrast of "${id}" impossible to measure`;
    }
    for (const { scheme, ratio, needed } of ratios) {
      if (ratio >= needed) continue;
      const old = previous.find((r) => r.scheme === scheme);
      if (old === undefined || ratio < old.ratio || needed > old.needed) {
        return `leave the contrast of "${id}" in the ${scheme} scheme at ${ratio.toFixed(1)}:1, under ${needed}:1`;
      }
    }
  }
  return undefined;
}

/**
 * How cut each object of one slide is, as validation and the drawn stage both
 * say; `undefined` where the slide cannot be drawn.
 */
function cutsOf(alone: DeckDocument): Map<string, Cut> | undefined {
  let drawn: Diagnostic[];
  try {
    drawn = compileDeck(alone, { allowOverflow: true }).diagnostics;
  } catch {
    return undefined;
  }
  const resolved = resolveDeck(alone);
  const slide = resolved.slides[0];
  if (slide === undefined) return undefined;
  const { heading } = deckFonts(alone);
  const out = new Map<string, Cut>();
  for (const d of [...resolved.diagnostics, ...drawn]) {
    const level = CUT_LEVEL[String(d.details?.rule)];
    const object = slide.objects.find((o) => o.id === d.nodeId);
    if (level === undefined || object === undefined) continue;
    const { frame, table } = object;
    const stage = fitRows(slide.layout, object, heading);
    const needed = stage.overflow?.needed ?? stage.likely ?? stage.tight;
    const excess = Math.max(
      Number(d.details?.needed) - Number(d.details?.available) || 0,
      needed === undefined ? 0 : needed - frame.h,
      table === undefined ? 0 : table.rowHeights.reduce((sum, h) => sum + h, 0) - frame.h,
      // Too narrow for a glyph is worse than any height.
      d.details?.availableWidth === undefined ? 0 : Number.MAX_SAFE_INTEGER,
    );
    const found = out.get(object.id);
    out.set(object.id, {
      level: Math.max(level, found?.level ?? 0),
      excess: Math.max(excess, found?.excess ?? 0),
      w: frame.w,
      h: frame.h,
    });
  }
  return out;
}

/** The first object of the slide that the change would cut worse. */
function cutWorse(before: DeckDocument, after: DeckDocument, id: string): string | undefined {
  const was = cutsOf(before);
  if (was === undefined) return undefined;
  const is = cutsOf(after);
  if (is === undefined) return id;
  for (const [object, now] of is) {
    const then = was.get(object);
    if (then === undefined || now.level > then.level) return object;
    if (now.level < then.level) continue;
    if (now.excess > then.excess + 0.5) return object;
    // A chart or block has no measure: a smaller box holds less of it.
    if (now.excess === 0 && (now.w < then.w - 0.5 || now.h < then.h - 0.5)) return object;
  }
  return undefined;
}

type Box = Pick<ResolvedObject['frame'], 'x' | 'y' | 'w' | 'h'> & { rotation?: number };

/** The area two boxes share, each taken as the upright box around it. */
function shared(a: Box, b: Box): number {
  const upright = ({ x, y, w, h, rotation = 0 }: Box) => {
    const turn = (rotation * Math.PI) / 180;
    const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
    const wide = w * cos + h * sin;
    const high = w * sin + h * cos;
    return { x: x + (w - wide) / 2, y: y + (h - high) / 2, w: wide, h: high };
  };
  const [p, q] = [upright(a), upright(b)];
  const across = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
  const down = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
  return Math.max(0, across) * Math.max(0, down);
}

/**
 * How bad the findings of one rule are for one object, as numbers compared in
 * order, lower being better; `undefined` once there is none.
 */
function badness(
  deck: DeckDocument,
  found: readonly Found[],
  rule: string,
  id: string,
): number[] | undefined {
  const fit = FIT[rule] !== undefined;
  const own = found.filter(
    (i) => i.objects.includes(id) && (fit ? FIT[i.rule] !== undefined : i.rule === rule),
  );
  if (own.length === 0) return undefined;
  if (fit) {
    const excess = own.map((i) => Number(i.details?.needed) - Number(i.details?.available) || 0);
    return [Math.max(...own.map((i) => FIT[i.rule] as number)), Math.max(...excess)];
  }
  if (rule === 'design/contrast') return [-(worstContrast(deck, id) ?? 0)];
  const slide = resolveDeck(deck).slides.find((s) => s.objects.some((o) => o.id === id));
  const object = slide?.objects.find((o) => o.id === id);
  if (slide === undefined || object === undefined) return [0];
  if (rule === 'deck/overlap') {
    const others = new Set(own.flatMap((i) => i.objects).filter((other) => other !== id));
    const area = slide.objects
      .filter((o) => others.has(o.id))
      .reduce((sum, o) => sum + shared(object.frame, o.frame), 0);
    return [own.length, area];
  }
  if (rule === 'design/logo-overlap') {
    const logo = logoBox(slide.layout);
    return [logo === undefined ? 0 : shared(object.frame, logo)];
  }
  if (rule === 'design/hierarchy') {
    const heading = slide.objects.find((o) => own[0]?.objects[0] === o.id);
    const rivals = slide.objects.filter(
      (o) => o !== heading && !o.hidden && o.type === 'text' && o.slot !== 'metrics',
    );
    const largest = Math.max(...rivals.map((o) => o.text?.fontSize ?? 0));
    return [-((heading?.text?.fontSize ?? 0) / largest)];
  }
  // What is left asks for larger text.
  return [-(object.text?.fontSize ?? object.table?.fontSize ?? 0)];
}

function lessens(after: number[] | undefined, before: number[]): boolean {
  if (after === undefined) return true;
  const at = before.findIndex((value, i) => after[i] !== value);
  return at >= 0 && (after[at] as number) < (before[at] as number);
}

const WOULD_NOT: Record<RepairChange['change'], string> = {
  'fontSize removed': 'removing the fontSize would not lessen this finding',
  'color removed': 'removing the color would not improve the contrast',
  'returned to its slot': 'returning it to its slot would not lessen this finding',
};

const ACTION: Record<RepairChange['change'], string> = {
  'fontSize removed': 'removing the fontSize',
  'color removed': 'removing the color',
  'returned to its slot': 'returning it to its slot',
};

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
  let current = issues(deck);
  let open = current;
  while (passes < REPAIR_PASSES && open.length > 0) {
    const before = applied.length;
    for (const issue of open) {
      for (const id of issue.objects) {
        const object = objectsById(deck).get(id);
        if (object === undefined) continue;
        for (const attempt of attempts(issue.rule, object)) {
          const before = badness(deck, current, issue.rule, id);
          // An earlier change may have cleared it already.
          if (before === undefined) break;
          const result = attempt.run(deck);
          if (!result.ok) {
            refused.set(`${issue.rule} ${id}`, result.diagnostics[0]?.message ?? 'refused');
            continue;
          }
          const next = issues(result.deck);
          if (!lessens(badness(result.deck, next, issue.rule, id), before)) {
            refused.set(`${issue.rule} ${id}`, WOULD_NOT[attempt.change]);
            continue;
          }
          const original = slideOf(deck, id);
          const proposed = slideOf(result.deck, id);
          const risk = contrastRisk(original, proposed);
          if (risk !== undefined) {
            refused.set(`${issue.rule} ${id}`, `${ACTION[attempt.change]} would ${risk}`);
            continue;
          }
          // A colour takes no room.
          const cut =
            attempt.change === 'color removed' ? undefined : cutWorse(original, proposed, id);
          if (cut !== undefined) {
            refused.set(
              `${issue.rule} ${id}`,
              `${ACTION[attempt.change]} would cut the text of "${cut}" worse`,
            );
            continue;
          }
          deck = result.deck;
          current = next;
          applied.push({ pass: passes + 1, object: id, rule: issue.rule, change: attempt.change });
        }
      }
    }
    if (applied.length === before) break;
    passes += 1;
    open = current;
  }
  const unresolved = open.map(({ details: _details, ...issue }) => {
    const reason = issue.objects.map((id) => refused.get(`${issue.rule} ${id}`)).find(Boolean);
    return reason === undefined ? issue : { ...issue, reason };
  });
  return { ok: true, diagnostics: checked.diagnostics, deck, passes, applied, unresolved };
}
