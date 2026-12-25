/**
 * The height a text object takes as the stylesheet draws it, and the one size
 * and height the cards of a row share. The numbers come from `box-metrics.ts`,
 * which `styles.ts` also writes from.
 */

import { inlinePlainText } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import type { ResolvedObject } from '../geometry.js';
import { LIST_INDENT, lineRoom, TEXT_INSET } from '../insets.js';
import { certainLines, createMeasurer, type FontChoice, wrapParagraph } from '../text-metrics.js';
import {
  AGENDA,
  ATTRIBUTION,
  CARD,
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

export function boxFor(layout: string, slot: string | undefined): Box | undefined {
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
export interface Run {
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
export type Count = 'most' | 'usual' | 'least';

export function lineCount(text: string, run: Run, count: Count): number {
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

export function textHeight(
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

/** Layouts whose slots are cards in one row, by the slot names that make the row. */
export const CARD_ROWS: Record<string, readonly string[]> = {
  comparison: ['left', 'right'],
  process: ['steps'],
  roadmap: ['phases'],
};
/** How much larger than its slot size short card text may be set. */
const GROWTH = 1.3;
/** Height a process card takes beyond its text; the other cards pad themselves. */
const AIR = 36;

/**
 * Cards in a row are as tall as their content, equal to each other and set
 * larger when there is room. `undefined` where they are too full to arrange:
 * each is then fitted or reported on its own.
 */
export function cardRow(
  layout: string,
  cards: readonly ResolvedObject[],
  heading: FontChoice,
): { size: number; height: number } | undefined {
  if (cards.length === 0) return undefined;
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
  return height > room ? undefined : { size, height };
}
