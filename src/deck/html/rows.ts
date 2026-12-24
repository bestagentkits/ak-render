/**
 * Room for what the stylesheet adds around text and table cells.
 *
 * The shared geometry fits bare lines. Some layouts draw those lines as rows or
 * cards, with a wider indent, borders, padding or letter spacing, so a list that
 * fits the geometry can still run out of its box on screen. The same metrics are
 * applied here to what the stylesheet really draws: the text is set smaller
 * until it fits, and reported when the smallest size is still too big.
 *
 * The numbers come from `box-metrics.ts`, which `styles.ts` also writes from.
 */

import { inlinePlainText } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import { LIST_INDENT, lineRoom, type ResolvedObject, TABLE_TEXT, TEXT_INSET } from '../geometry.js';
import { getLayout } from '../layouts.js';
import { afterFigures, numericColumns } from '../numeric-columns.js';
import {
  certainLines,
  createMeasurer,
  type FontChoice,
  hasReference,
  wrapParagraph,
} from '../text-metrics.js';
import {
  AGENDA,
  ATTRIBUTION,
  CARD,
  CELL,
  COMPARISON,
  KICKER_SPACING_EM,
  PROCESS_TOP,
  ROADMAP,
} from './box-metrics.js';

interface Box {
  /** Side padding of the box, both sides together. */
  sides: number;
  /** Height taken from the box by padding, borders and ornaments. */
  extra: number;
  /** Indent of a list item at the top level, in text sizes. */
  indent: number;
  /** Added under each list item, in text sizes and stage units. */
  item?: { em: number; px: number };
  /** The first of several paragraphs is a heading, the rest rows or details. */
  stacked?: {
    scale: number;
    min?: number;
    pad?: number;
    gapEm: number;
    headGap: number;
    rule: number;
  };
  /** Uppercase, bold and spaced, in text sizes. */
  spacing?: number;
}

const PLAIN: Box = { sides: 2 * TEXT_INSET.x, extra: 2 * TEXT_INSET.y, indent: LIST_INDENT };
const CARDS = { ...CARD, headGap: 0, rule: 0 };

function boxFor(layout: string, slot: string | undefined): Box | undefined {
  if (layout === 'agenda' && slot === 'body') {
    return { ...PLAIN, indent: AGENDA.indentEm, item: { em: 2 * AGENDA.padEm, px: AGENDA.rule } };
  }
  if (layout === 'comparison' && (slot === 'left' || slot === 'right')) {
    // The heading keeps a margin, padding and a rule under it; each row a hairline.
    const headGap = COMPARISON.headGapEm + COMPARISON.headPadEm;
    const stacked = {
      scale: 1,
      gapEm: 0,
      headGap,
      rule: COMPARISON.rowRule,
      pad: COMPARISON.rowPad,
    };
    return { ...PLAIN, sides: 2 * COMPARISON.side, extra: 2 * COMPARISON.padY, stacked };
  }
  if (layout === 'process' && slot === 'steps') {
    return { ...PLAIN, extra: PROCESS_TOP + TEXT_INSET.y, stacked: CARDS };
  }
  if (layout === 'roadmap' && slot === 'phases') {
    const extra = ROADMAP.top + ROADMAP.rule + ROADMAP.bottom;
    return { ...PLAIN, sides: 2 * ROADMAP.side, extra, stacked: CARDS };
  }
  if (layout === 'quote' && slot === 'attribution') {
    return { ...PLAIN, extra: PLAIN.extra + ATTRIBUTION.bar + ATTRIBUTION.gap };
  }
  if ((layout === 'cover' || layout === 'section') && slot === 'kicker') {
    return { ...PLAIN, spacing: KICKER_SPACING_EM };
  }
  return undefined;
}

/** Slack over the font tables for code spans, bold runs and browser rounding. */
const SLACK = 1.03;
/** What Chromium adds to a table row set in a system serif stack. */
const SERIF_ROW_EXTRA = 3;

interface Run {
  font: FontChoice;
  weight: number;
  size: number;
  width: number;
  /** Letter spacing as a share of the size. */
  spacing?: number;
}

/**
 * Which lines are counted: with room to spare for any face, as the reference
 * face sets them, or the fewest any browser breaking could give.
 */
type Count = 'most' | 'usual' | 'least';

function lineCount(text: string, run: Run, count: Count): number {
  const measurer = createMeasurer(run.font, run.weight, count === 'usual');
  const spaced = run.spacing ?? 0;
  const shown = spaced > 0 ? text.toUpperCase() : text;
  const each = [...shown].length === 0 ? 0 : measurer.width(shown, 1) / [...shown].length;
  if (count === 'least') {
    const room = Math.max(run.width, run.size);
    return certainLines(shown, room, run.size, measurer, spaced * run.size);
  }
  // Spacing adds the same to every character, which narrows the line to fill.
  const slack = count === 'usual' ? 1 : SLACK;
  const width = run.width / slack / (1 + (each > 0 ? spaced / each : 0));
  return wrapParagraph(shown, Math.max(width, run.size), run.size, measurer).length;
}

function textHeight(
  object: ResolvedObject,
  box: Box,
  size: number,
  heading: FontChoice,
  capped: boolean,
  count: Count = 'most',
): number {
  const text = object.text as NonNullable<ResolvedObject['text']>;
  const inner = object.frame.w - box.sides;
  const stacked =
    box.stacked !== undefined &&
    text.paragraphs.length > 1 &&
    text.paragraphs.every((p) => p.level === undefined)
      ? box.stacked
      : undefined;
  let height = box.extra;
  text.paragraphs.forEach((paragraph, i) => {
    const listed = paragraph.level !== undefined;
    const head = stacked !== undefined && i === 0;
    const own =
      stacked !== undefined && !head ? Math.max(stacked.min ?? 0, size * stacked.scale) : size;
    const margin = (paragraph.level ?? 0) * LIST_INDENT * size;
    const pad = listed ? box.indent * size : 0;
    const lines = lineCount(
      inlinePlainText(paragraph.text as unknown as JsonValue) ?? '',
      {
        font: head ? heading : text.font,
        weight: head || box.spacing !== undefined ? 700 : text.weight,
        size: own,
        width: lineRoom(inner, own, { margin, pad, capped }),
        ...(box.spacing === undefined ? {} : { spacing: box.spacing }),
      },
      count,
    );
    height += lines * own * text.lineHeight;
    if (listed) {
      if (box.item !== undefined) height += box.item.em * size + box.item.px;
      else if (i > 0) height += 0.4 * size;
    } else if (stacked !== undefined && i > 0) {
      height += stacked.gapEm * own + stacked.rule;
      height += (stacked.pad ?? 0) * (i === text.paragraphs.length - 1 ? 1 : 2);
      if (i === 1)
        height += stacked.headGap * size + (stacked.headGap > 0 ? COMPARISON.headRule : 0);
    }
  });
  // Under the last listed row there is no rule, and its padding holds no text,
  // so neither can be cut. Counted only where the question is what would be.
  if (count !== 'most' && box.item !== undefined && text.paragraphs.at(-1)?.level !== undefined) {
    height -= box.item.px + (box.item.em / 2) * size;
  }
  return height;
}

/** Row heights as the browser lays the table out at `size`. */
function tableRows(object: ResolvedObject, size: number, count: Count = 'most'): number[] {
  const source = object.source as { columns: string[]; rows: (string | number)[][] };
  const table = object.table as NonNullable<ResolvedObject['table']>;
  const before = afterFigures(numericColumns(source));
  const inner = object.frame.w / source.columns.length - 2 * CELL.x;
  return [source.columns, ...source.rows].map((row, r) => {
    const head = r === 0;
    const own = head ? Math.max(size * CELL.headScale, CELL.headMin) : size;
    const lines = Math.max(
      ...row.map((value, c) =>
        lineCount(
          String(value),
          {
            font: table.font,
            weight: head || c === 0 ? 700 : 400,
            size: own,
            width: inner - (before[c] as number),
            ...(head ? { spacing: CELL.headSpacingEm } : {}),
          },
          count,
        ),
      ),
    );
    // Padding above and below, and the rule under the row.
    const rule = head ? CELL.headRule : CELL.rule;
    // A system serif row is drawn a little taller than its line height adds up to.
    const extra = count !== 'least' && table.font.system === 'serif' ? SERIF_ROW_EXTRA : 0;
    return Math.ceil(lines * own * TABLE_TEXT.lineHeight + 2 * CELL.y + rule) + extra;
  });
}

export interface RowFit {
  object: ResolvedObject;
  /** Set when even the smallest size does not fit. */
  overflow?: { rule: 'deck/text-overflow' | 'deck/table-overflow'; needed: number };
  /** Set when the smallest size may not fit, though it is not certain. */
  tight?: number;
  /** Set on a tight one the reference face would not fit either: its height there. */
  likely?: number;
  /** This measure replaces the geometry's own word on whether the text fits. */
  judged?: boolean;
}

/** Layouts whose slots are cards in one row, by the slot names that make the row. */
const CARD_ROWS: Record<string, readonly string[]> = {
  comparison: ['left', 'right'],
  process: ['steps'],
  roadmap: ['phases'],
};
/** How much larger than its slot size short card text may be set. */
const GROWTH = 1.3;
/** Height a process card takes beyond its text; the other cards pad themselves. */
const AIR = 36;

/**
 * Cards in a row are as tall as their content, equal to each other, set larger
 * when there is room, and placed a third of the way down the space left over.
 * A card moved by hand keeps its frame.
 */
export function arrangeCards<T extends ResolvedObject>(
  layout: string,
  objects: readonly T[],
  heading: FontChoice,
): T[] {
  const slots = CARD_ROWS[layout] ?? [];
  const cards = objects.filter(
    (object) =>
      slots.includes(object.slot ?? '') &&
      object.text !== undefined &&
      !object.text.overflow &&
      (object.source as { frame?: unknown }).frame === undefined,
  );
  if (cards.length === 0) return [...objects];
  const sized = (size: number): number[] =>
    cards.map((card) => {
      const box = boxFor(layout, card.slot) as Box;
      return (
        textHeight(card, box, size, heading, card.text?.capped === true) +
        (layout === 'process' ? AIR : 0)
      );
    });
  const base = Math.min(...cards.map((card) => card.text?.fontSize ?? 0));
  const room = Math.min(...cards.map((card) => card.frame.h));
  let size = Math.round(base * GROWTH);
  while (size > base && Math.max(...sized(size)) > room * 0.8) size -= 1;
  const height = Math.ceil(Math.max(...sized(size)));
  // Too full to arrange: `fitRows` shrinks or reports each card on its own.
  if (height > room) return [...objects];
  return objects.map((object) => {
    if (!cards.includes(object)) return object;
    const { frame, text } = object;
    return {
      ...object,
      frame: { ...frame, y: Math.round(frame.y + (frame.h - height) / 3), h: height },
      text: { ...(text as NonNullable<ResolvedObject['text']>), fontSize: size },
    };
  });
}

/** The object at the largest size, no bigger than the geometry chose, that fits. */
export function fitRows(layout: string, object: ResolvedObject, heading: FontChoice): RowFit {
  const { text, table, frame } = object;
  if (table !== undefined) {
    // The geometry already reports a table that certainly does not fit.
    if (table.overflow) return { object };
    let size = table.fontSize;
    let rows = tableRows(object, size);
    const total = (): number => rows.reduce((sum, h) => sum + h, 0);
    while (total() > frame.h + 0.5 && size > TABLE_TEXT.minSize) {
      size = Math.max(TABLE_TEXT.minSize, size - 1);
      rows = tableRows(object, size);
    }
    let tight: number | undefined;
    let likely: number | undefined;
    if (total() > frame.h + 0.5) {
      const counted = (count: Count): number =>
        tableRows(object, size, count).reduce((sum, h) => sum + h, 0);
      // Refused only where the narrowest lines do not fit either.
      if (counted('least') > frame.h + 0.5) {
        return { object, overflow: { rule: 'deck/table-overflow', needed: total() } };
      }
      tight = total();
      const source = object.source as { columns: string[]; rows: (string | number)[][] };
      const said = [source.columns, ...source.rows].every((row) =>
        row.every((cell) => hasReference(table.font, String(cell))),
      );
      if (said && counted('usual') > frame.h + 0.5) likely = counted('usual');
      // A row height is the least a row takes. Lines added for safety would be
      // drawn as space and push the last row out, so a tight table gets none.
      rows = tableRows(object, size, said ? 'usual' : 'least');
    }
    // The geometry's row heights are written as the least each row takes. They
    // allow more padding than the stylesheet draws, so a table that fits here
    // can still be pushed out of its frame by them.
    const drawn = table.rowHeights.reduce((sum, h, i) => sum + Math.max(h, rows[i] ?? 0), 0);
    if (size === table.fontSize && tight === undefined && drawn <= frame.h + 0.5) {
      return { object };
    }
    return {
      object: { ...object, table: { ...table, fontSize: size, rowHeights: rows } },
      ...(tight === undefined ? {} : { tight }),
      ...(likely === undefined ? {} : { likely }),
    };
  }
  const box = boxFor(layout, object.slot);
  if (text === undefined || box === undefined || text.overflow) return { object };
  const slot = getLayout(layout)?.slots.find((entry) => entry.name === object.slot);
  const least = Math.min(text.fontSize, slot?.textStyle.minSize ?? text.fontSize);
  let size = text.fontSize;
  let capped = text.capped === true;
  let needed = textHeight(object, box, size, heading, capped);
  // The reading measure is given up before the text is set any smaller.
  if (needed > frame.h + 0.5 && capped) {
    capped = false;
    needed = textHeight(object, box, size, heading, capped);
  }
  while (needed > frame.h + 0.5 && size > least) {
    size = Math.max(least, size - 1);
    needed = textHeight(object, box, size, heading, capped);
  }
  let tight: number | undefined;
  let likely: number | undefined;
  if (needed > frame.h + 0.5) {
    // As for any text, the lower inset is room a last line is drawn into.
    const room = frame.h + TEXT_INSET.y + 0.5;
    if (textHeight(object, box, size, heading, false, 'least') > room) {
      return { object, overflow: { rule: 'deck/text-overflow', needed: Math.ceil(needed) } };
    }
    tight = Math.ceil(needed);
    const said = text.paragraphs.every((p) => {
      const words = inlinePlainText(p.text as unknown as JsonValue) ?? '';
      return hasReference(text.font, words) && hasReference(heading, words);
    });
    const usual = said ? textHeight(object, box, size, heading, capped, 'usual') : 0;
    if (usual > room) likely = Math.ceil(usual);
  }
  const freed = text.capped === true && !capped;
  if (size === text.fontSize && !freed && tight === undefined) return { object, judged: true };
  const { capped: _, ...rest } = text;
  const paragraphs = freed ? text.paragraphs.map(({ spare: __, ...p }) => p) : text.paragraphs;
  const kept = capped ? { capped } : {};
  return {
    object: { ...object, text: { ...rest, ...kept, paragraphs, fontSize: size } },
    ...(tight === undefined ? {} : { tight }),
    ...(likely === undefined ? {} : { likely }),
    judged: true,
  };
}
