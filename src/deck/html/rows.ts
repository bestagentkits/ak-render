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
import { type ResolvedObject, TABLE_TEXT } from '../geometry.js';
import { TEXT_INSET } from '../insets.js';
import { getLayout } from '../layouts.js';
import { afterFigures, numericColumns } from '../numeric-columns.js';
import { type FontChoice, hasReference } from '../text-metrics.js';
import { CELL } from './box-metrics.js';
import { boxFor, type Count, lineCount, textHeight } from './card-rows.js';

/** What Chromium adds to a table row set in a system serif stack. */
const SERIF_ROW_EXTRA = 3;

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
      // A tight table gets no lines added for safety to its header's height,
      // which would be drawn as space and push the last row out.
      rows = tableRows(object, size, said ? 'usual' : 'least');
    }
    // The geometry allows more padding than the stylesheet draws, so its row
    // heights can pass the frame where the rows counted here do not.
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
