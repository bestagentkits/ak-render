/**
 * Resolved geometry: the single answer to "where is everything".
 *
 * `resolveDeck` turns a validated deck into absolute frames, paint order,
 * reading order, steps and text layout on the 1280 x 720 stage. The HTML and
 * PowerPoint adapters both consume this and never lay out on their own, so the
 * two cannot diverge. It is pure and browser-free.
 */

import { ENGLISH_MARKS, type NumberMarks, numberMarks } from '../data/number-marks.js';
import { type Diagnostic, DiagnosticBag } from '../diagnostics.js';
import { inlinePlainText } from '../inline-text.js';
import type { JsonValue } from '../json.js';
import { type ResolvedTheme, resolveTheme } from '../theme/load-theme.js';
import { brandTheme } from './design/brand.js';
import type { DeckLayout } from './design/design-schema.js';
import { isRightToLeft } from './direction.js';
import { CARD_REACH } from './html/box-metrics.js';
import { CARD_ROWS, cardRow } from './html/card-rows.js';
import { deckIds } from './identity.js';
import { holdsProse, LIST_INDENT, lineRoom, PROSE_EM, TEXT_INSET } from './insets.js';
import { BODY_STYLE, getLayout, type Layout, type Slot, type TextStyle } from './layouts.js';
import { afterFigures, numericColumns } from './numeric-columns.js';
import { type Box, type Frame, rotatedBounds, round2, STAGE } from './stage.js';
import {
  certainLines,
  createMeasurer,
  type FontChoice,
  fontFromStack,
  hasReference,
  wrapParagraph,
} from './text-metrics.js';
import {
  COLOR_ROLES,
  type ColorRole,
  type DeckDocument,
  type DeckObject,
  type ListItem,
  type LockKind,
  type RichText,
  type Slide,
} from './types.js';

export { holdsProse, LIST_INDENT, lineRoom, PROSE_EM, TEXT_INSET };

/** Gap between objects sharing a slot. */
export const SLOT_GAP = 16;
/** Body text's minimum, 24 px at 1920x1080; a place made for smaller text has its own. */
const BODY_MIN = 16;
/** Table cell text: preferred and smallest size. */
export const TABLE_TEXT = { size: 18, minSize: 16, lineHeight: 1.3, padding: 8 } as const;

export interface ResolvedParagraph {
  text: RichText;
  /** Present for a list item. */
  level?: number;
  /** Where the lines break at `fontSize`; informative, adapters may rewrap. */
  lines: string[];
  /** The width left empty so that a line stays readable; absent when none is. */
  spare?: number;
}

export interface ResolvedText {
  paragraphs: ResolvedParagraph[];
  font: FontChoice;
  fontSize: number;
  weight: 400 | 700;
  lineHeight: number;
  align: TextStyle['align'];
  valign: TextStyle['valign'];
  color: ColorRole;
  /** Body lines keep to the reading measure; absent where the frame's width is used. */
  capped?: boolean;
  /** At its smallest size the text may not fit, though it is not certain. */
  tight?: boolean;
  /** Height the text needs, insets included. */
  height: number;
  /** Set on tight text the reference face would not fit either: its height there. */
  usual?: number;
  overflow: boolean;
}

export interface ResolvedTable {
  /** Cell text size after fitting. */
  fontSize: number;
  columnWidths: number[];
  /** Header row first. */
  rowHeights: number[];
  font: FontChoice;
  overflow: boolean;
}

export interface ResolvedObject {
  id: string;
  type: DeckObject['type'];
  slot?: string;
  frame: Frame;
  step: number;
  hidden: boolean;
  locks: LockKind[];
  /** The source object, for type-specific content. */
  source: DeckObject;
  text?: ResolvedText;
  table?: ResolvedTable;
}

export interface ResolvedSlide {
  id: string;
  layout: string;
  hidden: boolean;
  background: ColorRole;
  notes?: string;
  duration?: number;
  /** Back to front. */
  objects: ResolvedObject[];
  /** Ids of the visible objects, in reading order. */
  readingOrder: string[];
  /** Number of clicks before the slide is complete. */
  stepCount: number;
}

export interface ResolvedDeck {
  size: typeof STAGE;
  theme: {
    name: string;
    /** Hex colour per role. */
    light: Record<ColorRole, string>;
    dark: Record<ColorRole, string>;
    heading: FontChoice;
    body: FontChoice;
  };
  slides: ResolvedSlide[];
  /** Overflow, shrink and font findings; all warnings. */
  diagnostics: Diagnostic[];
}

export function resolveDeckTheme(deck: DeckDocument, bag: DiagnosticBag): ResolvedTheme {
  const theme = resolveTheme(brandTheme(deck), bag) ?? resolveTheme(undefined, bag);
  if (theme === undefined) throw new Error('the default theme did not resolve');
  return theme;
}

function palette(tokens: Record<string, string>): Record<ColorRole, string> {
  return Object.fromEntries(
    COLOR_ROLES.map((role) => [
      role,
      tokens[role === 'muted' ? 'color-text-muted' : `color-${role}`] ?? '#000000',
    ]),
  ) as Record<ColorRole, string>;
}

/**
 * The slot of every object of a slide. Explicit slots are honoured; an object
 * without one takes the first empty slot that accepts its type, else shares the
 * last one. An object with a full frame and no slot is free.
 */
export function assignSlots(layout: Layout, objects: readonly DeckObject[]): (Slot | undefined)[] {
  const assigned: (Slot | undefined)[] = objects.map((object) =>
    object.slot === undefined ? undefined : layout.slots.find((s) => s.name === object.slot),
  );
  const used = new Set(assigned.filter((s, i) => s !== undefined && !objects[i]?.hidden));
  // Hidden objects are placed last so they never displace a visible one.
  for (const hiddenPass of [false, true]) {
    objects.forEach((object, i) => {
      if (object.slot !== undefined || Boolean(object.hidden) !== hiddenPass) return;
      if (hasFullFrame(object)) return;
      const accepting = layout.slots.filter((s) => s.accepts.includes(object.type));
      const slot = accepting.find((s) => !used.has(s)) ?? accepting.at(-1);
      assigned[i] = slot;
      if (slot !== undefined && !hiddenPass) used.add(slot);
    });
  }
  return assigned;
}

export function hasFullFrame(object: DeckObject): boolean {
  const f = object.frame;
  return f !== undefined && [f.x, f.y, f.w, f.h].every((v) => v !== undefined);
}

function cell(slot: Slot, index: number, count: number): Box {
  const { x, y, w, h } = slot.box;
  if (count <= 1) return { x, y, w, h };
  const across = slot.flow === 'row';
  const size = ((across ? w : h) - SLOT_GAP * (count - 1)) / count;
  const offset = index * (size + SLOT_GAP);
  return across
    ? { x: round2(x + offset), y, w: round2(size), h }
    : { x, y: round2(y + offset), w, h: round2(size) };
}

/** Frames of a slide's objects; `undefined` where neither slot nor frame places one. */
export function slideFrames(
  layout: Layout,
  objects: readonly DeckObject[],
): { slot: Slot | undefined; frame: Frame | undefined }[] {
  const slots = assignSlots(layout, objects);
  return objects.map((object, i) => {
    const slot = slots[i];
    let base: Box | undefined;
    if (slot !== undefined) {
      // Only visible objects share the space, so dropping hidden ones for an
      // audience copy moves nothing.
      const sharers = objects.filter((o, k) => slots[k] === slot && !o.hidden);
      const index = sharers.indexOf(object);
      base = index < 0 ? slot.box : cell(slot, index, sharers.length);
    }
    // A comparison column of words has a card reaching past its frame: the frame
    // is narrowed so that the card ends where the title does.
    if (base !== undefined && layout.name === 'comparison' && object.type === 'text') {
      const x = slot?.name === 'left' ? base.x + CARD_REACH : base.x;
      if (slot?.name === 'left' || slot?.name === 'right') {
        base = { ...base, x, w: base.w - CARD_REACH };
      }
    }
    if (base === undefined && !hasFullFrame(object)) return { slot, frame: undefined };
    const frame = { rotation: 0, ...base, ...object.frame } as Frame;
    return { slot, frame };
  });
}

/** A card of a row as it is drawn before anyone moves or resizes it. */
interface Card {
  box: Frame;
  text: NonNullable<ResolvedObject['text']>;
  /** The box its text is laid out in: the slot's, which the drawn card is cut from. */
  room: Frame;
  /** The size the row shares; absent where it is too full to arrange. */
  size?: number;
}

/**
 * The cards of a slide's row, by object index. The row is measured from the
 * slot boxes alone, so moving, resizing or locking one card changes no other.
 */
function cardsOf(
  layout: Layout,
  objects: readonly DeckObject[],
  fonts: DeckFonts,
): Map<number, Card> {
  const out = new Map<number, Card>();
  const names = CARD_ROWS[layout.name];
  if (names === undefined) return out;
  const slots = assignSlots(layout, objects);
  const home = slideFrames(
    layout,
    objects.map((object, i) => {
      const name = slots[i]?.name;
      if (name === undefined) return object;
      const { frame: _, ...rest } = object;
      return { ...rest, slot: name } as DeckObject;
    }),
  );
  const missing = new Set<string>();
  const index: number[] = [];
  const cards: ResolvedObject[] = [];
  objects.forEach((object, i) => {
    const slot = slots[i];
    const paragraphs = paragraphsOf(object);
    if (object.hidden || paragraphs === undefined || !names.includes(slot?.name ?? '')) return;
    const frame = home[i]?.frame as Frame;
    const style = styleFor(object, slot);
    const font = style.font === 'heading' ? fonts.heading : fonts.body;
    const text = layoutText(paragraphs, frame, style, font, missing);
    index.push(i);
    cards.push({ slot: slot?.name, frame, text, source: object, hidden: false } as ResolvedObject);
  });
  levelSiblings(
    cards,
    index.map((i) => slots[i]),
    fonts,
    missing,
  );
  const row = cardRow(
    layout.name,
    cards.filter((card) => !card.text?.overflow),
    fonts.heading,
  );
  cards.forEach((card, k) => {
    const { frame } = card;
    const text = card.text as Card['text'];
    const arranged = row !== undefined && !text.overflow;
    out.set(index[k] as number, {
      room: frame,
      // A third of the way down the space the row leaves over.
      box: arranged
        ? { ...frame, y: Math.round(frame.y + (frame.h - row.height) / 3), h: row.height }
        : frame,
      text: arranged ? { ...text, fontSize: row.size } : text,
      ...(arranged ? { size: row.size } : {}),
    });
  });
  return out;
}

export interface DeckFonts {
  heading: FontChoice;
  body: FontChoice;
  /** The deck's own layouts, which travel with whatever places its objects. */
  layouts?: readonly DeckLayout[];
}

function themeFonts(theme: ResolvedTheme): DeckFonts {
  return {
    heading: fontFromStack(theme.light['font-heading'] ?? ''),
    body: fontFromStack(theme.light['font-body'] ?? ''),
  };
}

/** The faces a deck is measured with. */
export const deckFonts = (deck: DeckDocument): DeckFonts => ({
  ...themeFonts(resolveDeckTheme(deck, new DiagnosticBag())),
  ...(deck.layouts === undefined ? {} : { layouts: deck.layouts }),
});

/**
 * Where every object of a slide is drawn: `slideFrames`, with the cards of a
 * row cut to their content. A frame written by hand lies over the drawn card.
 * Editing handles, operations and locks use this, as the adapters do.
 */
export function drawnFrames(
  layout: Layout,
  objects: readonly DeckObject[],
  fonts: DeckFonts,
): { slot: Slot | undefined; frame: Frame | undefined; card: boolean }[] {
  const cards = cardsOf(layout, objects, fonts);
  return slideFrames(layout, objects).map((placed, i) => {
    const card = cards.get(i);
    if (card === undefined) return { ...placed, card: false };
    return { slot: placed.slot, frame: { ...card.box, ...objects[i]?.frame }, card: true };
  });
}

interface Paragraph {
  text: RichText;
  level?: number;
}

function paragraphsOf(object: DeckObject): Paragraph[] | undefined {
  if (object.type === 'text' && object.items !== undefined) {
    return object.items.map((item) => {
      const entry: ListItem =
        typeof item === 'string' || Array.isArray(item) ? { text: item } : item;
      return { text: entry.text, level: entry.level ?? 0 };
    });
  }
  if ((object.type !== 'text' && object.type !== 'shape') || object.text === undefined) {
    return undefined;
  }
  if (typeof object.text !== 'string') return [{ text: object.text }];
  return object.text.split('\n').map((text) => ({ text }));
}

function layoutText(
  paragraphs: Paragraph[],
  frame: Frame,
  style: TextStyle,
  font: FontChoice,
  missing: Set<string>,
): ResolvedText {
  const measurer = createMeasurer(font, style.weight);
  const prose = style.font === 'body' && holdsProse(frame.h, style.size, style.lineHeight);
  const attempt = (size: number, capped: boolean, face = measurer): ResolvedText => {
    let tall = 0;
    let gaps = 0;
    let tooWide = false;
    const resolved = paragraphs.map((paragraph, index): ResolvedParagraph => {
      const margin = (paragraph.level ?? 0) * LIST_INDENT * size;
      const pad = paragraph.level === undefined ? 0 : LIST_INDENT * size;
      const detail = index > 0 && paragraph.level === undefined ? style.detail : undefined;
      const own = detail?.size(size) ?? size;
      const inner = frame.w - 2 * TEXT_INSET.x;
      const width = Math.max(lineRoom(inner, own, { margin, pad, capped }), size);
      const lines = wrapParagraph(
        inlinePlainText(paragraph.text as unknown as JsonValue) ?? '',
        width,
        own,
        face,
      );
      tall += lines.length * own * (detail?.lineHeight ?? style.lineHeight);
      // Wrapping splits long words, so only a frame narrower than a glyph overflows.
      const available = inner - margin - pad;
      tooWide ||= lines.some((line) => face.width(line, own) > available + 0.5);
      if (index > 0 && paragraph.level !== undefined) gaps += size * 0.4;
      const spare = round2(available - width);
      return { ...paragraph, lines, ...(spare > 0 ? { spare } : {}) };
    });
    const height = round2(tall + gaps + 2 * TEXT_INSET.y);
    return {
      paragraphs: resolved,
      font,
      fontSize: size,
      weight: style.weight,
      lineHeight: style.lineHeight,
      align: style.align,
      valign: style.valign,
      color: style.color,
      ...(capped ? { capped } : {}),
      height,
      overflow: tooWide || height > frame.h + 0.5,
    };
  };
  // The measure is given up before the text is set smaller than its place asks.
  let result = attempt(style.size, prose);
  if (result.overflow && prose) result = attempt(style.size, false);
  while (result.overflow && result.fontSize > style.minSize) {
    result = attempt(Math.max(style.minSize, result.fontSize - 2), false);
  }
  // Refused only where even the tightest breaking does not fit; otherwise said.
  if (result.overflow) {
    const size = result.fontSize;
    let tall = 0;
    let wide = false;
    result.paragraphs.forEach((paragraph, index) => {
      const margin = (paragraph.level ?? 0) * LIST_INDENT * size;
      const pad = paragraph.level === undefined ? 0 : LIST_INDENT * size;
      const detail = index > 0 && paragraph.level === undefined ? style.detail : undefined;
      const own = detail?.size(size) ?? size;
      const room = lineRoom(frame.w - 2 * TEXT_INSET.x, own, { margin, pad });
      wide ||= room < own;
      const text = inlinePlainText(paragraphs[index]?.text as unknown as JsonValue) ?? '';
      tall +=
        certainLines(text, Math.max(room, own), own, measurer) *
        own *
        (detail?.lineHeight ?? style.lineHeight);
      if (index > 0 && paragraph.level !== undefined) tall += size * 0.4;
    });
    // The lower inset is room a last line is drawn into without being cut.
    if (!wide && tall + TEXT_INSET.y <= frame.h + 0.5) {
      result = { ...result, overflow: false, tight: true };
      const said = paragraphs.every((p) =>
        hasReference(font, inlinePlainText(p.text as unknown as JsonValue) ?? ''),
      );
      if (said) {
        const face = createMeasurer(font, style.weight, true);
        const usual = attempt(size, result.capped ?? false, face).height;
        // The same room for a last line as the certain count is given.
        if (usual > frame.h + TEXT_INSET.y + 0.5) result = { ...result, usual };
      }
    }
  }
  for (const char of measurer.missing) missing.add(char);
  return result;
}

/** Slots whose start-aligned words make the slide's left column. */
const COLUMN_SLOTS = new Set(['title', 'kicker', 'subtitle', 'body', 'caption', 'footer']);

/**
 * Whether the text starts at its frame's edge, in line with the accent bar, a
 * chart's title and the footer, not inset from it. The inset moves to the far
 * side, so the room for a line stays the same. Right-to-left text keeps it.
 */
export function startsAtEdge(object: {
  slot?: string | undefined;
  text?: ResolvedText | undefined;
}): boolean {
  const { slot, text } = object;
  if (text === undefined || slot === undefined || !COLUMN_SLOTS.has(slot)) return false;
  return text.align === 'left' && !text.paragraphs.some((p) => isRightToLeft(p.lines.join(' ')));
}

function layoutTable(
  object: Extract<DeckObject, { type: 'table' }>,
  frame: Frame,
  font: FontChoice,
  missing: Set<string>,
): ResolvedTable {
  const columns = object.columns.length;
  const width = round2(frame.w / columns);
  const rows: (string | number)[][] = [object.columns, ...object.rows];
  const before = afterFigures(numericColumns(object));
  const inner = before.map((extra) => width - 2 * TABLE_TEXT.padding - extra);
  const attempt = (size: number) => {
    let tooWide = false;
    const rowHeights = rows.map((row, r) => {
      const measurer = createMeasurer(font, r === 0 ? 700 : 400);
      const lines = Math.max(
        ...row.map((value, c) => {
          const room = inner[c] as number;
          const wrapped = wrapParagraph(String(value), room, size, measurer);
          tooWide ||= wrapped.some((line) => measurer.width(line, size) > room + 0.5);
          return wrapped.length;
        }),
      );
      for (const char of measurer.missing) missing.add(char);
      return round2(lines * size * TABLE_TEXT.lineHeight + 2 * TABLE_TEXT.padding);
    });
    const total = rowHeights.reduce((sum, h) => sum + h, 0);
    return { rowHeights, total, overflow: tooWide || total > frame.h + 0.5 };
  };
  let size: number = TABLE_TEXT.size;
  let result = attempt(size);
  while (result.overflow && size > TABLE_TEXT.minSize) {
    size -= 2;
    result = attempt(size);
  }
  // Refused only where even the narrowest lines do not fit; a table that may
  // fit is drawn, and the stage's own cell metrics decide whether to say so.
  const certainly = (): boolean => {
    const total = rows.reduce((sum, row, r) => {
      const measurer = createMeasurer(font, r === 0 ? 700 : 400);
      const lines = Math.max(
        ...row.map((value, c) =>
          certainLines(String(value), Math.max(inner[c] as number, size), size, measurer),
        ),
      );
      return sum + lines * size * TABLE_TEXT.lineHeight + 2 * TABLE_TEXT.padding;
    }, 0);
    return Math.min(...inner) < size || total > frame.h + 0.5;
  };
  return {
    fontSize: size,
    columnWidths: object.columns.map(() => width),
    rowHeights: result.rowHeights,
    font,
    overflow: result.overflow && certainly(),
  };
}

/** The same words for text and tables, wherever the verdict is reached. */
export const likelyCutText = (what: 'text' | 'table', usual: number, height: number): string =>
  `the ${what} will likely be cut off by about ${Math.max(1, Math.ceil(usual - height))} of its ${Math.round(height)} units of height with the fonts of common systems; shorten it, enlarge the frame or split the slide`;

/** What a finding about content that does not fit adds where its box is the author's. */
export const handPlacedNote = (id: string, source: DeckObject): string =>
  source.frame === undefined
    ? ''
    : `. "${id}" has a hand-placed frame: enlarge it, or remove it to return to the layout`;

const CUT_RULES = new Set(['deck/text-overflow', 'deck/text-likely-cut', 'deck/table-overflow']);

/** The text style an object starts from, before fitting. */
function styleFor(object: DeckObject, slot: Slot | undefined): TextStyle {
  let style = slot?.textStyle ?? BODY_STYLE;
  if (object.type === 'shape') {
    // A line has no fill to write on: its label lies on the slide.
    const linear = object.shape === 'line' || object.shape === 'arrow';
    const filled = !linear && (object.fill === undefined || object.fill === 'accent');
    style = {
      ...BODY_STYLE,
      size: 20,
      minSize: 14,
      align: 'center',
      valign: 'middle',
      color: filled ? 'accent-contrast' : 'text',
    };
  }
  if (object.type !== 'text' && object.type !== 'shape') return style;
  return {
    ...style,
    ...(object.fontSize === undefined
      ? {}
      : { size: object.fontSize, minSize: Math.min(style.minSize, object.fontSize) }),
    ...(object.align === undefined ? {} : { align: object.align }),
    ...(object.color === undefined ? {} : { color: object.color }),
  };
}

function resolveSlide(
  slide: Slide,
  index: number,
  slideId: string,
  objectIds: readonly string[],
  fonts: DeckFonts,
  bag: DiagnosticBag,
  marks: NumberMarks,
): ResolvedSlide {
  const layout = getLayout(slide.layout, fonts.layouts);
  if (layout === undefined) throw new Error(`unknown layout "${slide.layout}": validate first`);
  const objects = slide.objects ?? [];
  const placed = slideFrames(layout, objects);
  const cards = cardsOf(layout, objects, fonts);
  const missing = new Set<string>();
  const resolved = objects.map((object, j): ResolvedObject => {
    const { slot, frame: slotted } = placed[j] as (typeof placed)[number];
    const card = cards.get(j);
    const frame = card === undefined ? slotted : { ...card.box, ...object.frame };
    // A card the size it was drawn at is only moved or turned: its text is the row's.
    const kept = card !== undefined && frame?.w === card.box.w && frame.h === card.box.h;
    if (frame === undefined) throw new Error(`object ${j} has no position: validate first`);
    const id = objectIds[j] as string;
    const path = `slides[${index}].objects[${j}]`;
    const out: ResolvedObject = {
      id,
      type: object.type,
      ...(slot === undefined ? {} : { slot: slot.name }),
      frame,
      step: object.step ?? 0,
      hidden: object.hidden ?? false,
      locks: object.locks ?? [],
      source: object.type === 'chart' && marks !== ENGLISH_MARKS ? { ...object, marks } : object,
    };
    const report = (rule: string, message: string, details: Record<string, unknown> = {}) =>
      bag.add({
        code: 'SPEC_BOUNDS_ERROR',
        severity: 'warning',
        path,
        nodeId: id,
        message: CUT_RULES.has(rule) ? `${message}${handPlacedNote(id, object)}` : message,
        details: { rule, slide: slideId, ...details },
      });
    const paragraphs = paragraphsOf(object);
    if (paragraphs !== undefined) {
      const own = styleFor(object, slot);
      const size = kept ? undefined : card?.size;
      const style =
        size === undefined ? own : { ...own, size, minSize: Math.min(own.minSize, size) };
      const font = style.font === 'heading' ? fonts.heading : fonts.body;
      // What fits and what is reported is judged in the box the text was laid out in.
      const room = kept ? card.room : frame;
      out.text = layoutText(paragraphs, room, style, font, missing);
      // An author's size is honoured, but not silently under what the place allows.
      const place = styleFor({ ...object, fontSize: undefined } as unknown as DeckObject, slot);
      const least = Math.min(place.minSize, BODY_MIN);
      if (out.text.fontSize < least && 'fontSize' in object && object.fontSize !== undefined) {
        report(
          'deck/font-size-below-minimum',
          `object "${id}" is drawn at size ${out.text.fontSize}, under the minimum of ${least} for its place; raise its fontSize to at least ${least} or remove it`,
          { size: out.text.fontSize, minimum: least },
        );
      }
      if (out.text.overflow) {
        const tall = out.text.height > room.h + 0.5;
        report(
          'deck/text-overflow',
          tall
            ? `text needs ${out.text.height} units of height but has ${room.h} at the smallest size ${out.text.fontSize}; shorten it, enlarge the frame or split the slide`
            : `text is wider than its frame of ${room.w} units at the smallest size ${out.text.fontSize}; widen the frame`,
          tall ? { needed: out.text.height, available: room.h } : { availableWidth: room.w },
        );
      } else if (out.text.usual !== undefined) {
        report('deck/text-likely-cut', likelyCutText('text', out.text.usual, room.h), {
          needed: out.text.usual,
          available: room.h,
        });
      } else if (out.text.tight) {
        report(
          'deck/text-tight',
          `text may need ${out.text.height} units of height and has ${room.h} at the smallest size ${out.text.fontSize}; look at the slide, and shorten it or split the slide if a line is cut`,
          { needed: out.text.height, available: room.h },
        );
      } else if (out.text.fontSize < style.size) {
        report(
          'deck/text-shrunk',
          `text was fitted from size ${style.size} to ${out.text.fontSize}; shorten it to keep the layout size`,
          { from: style.size, to: out.text.fontSize },
        );
      }
      if (kept) out.text = card.text;
    }
    if (object.type === 'table') {
      out.table = layoutTable(object, frame, fonts.body, missing);
      if (out.table.overflow) {
        report(
          'deck/table-overflow',
          `table cells do not fit the frame at the smallest size of ${TABLE_TEXT.minSize} units (24 px at 1920x1080); split the rows over two slides, or widen or enlarge the frame`,
        );
      }
    }
    return out;
  });
  levelSiblings(
    resolved.filter((_, j) => !cards.has(j)),
    placed.flatMap((p, j) => (cards.has(j) ? [] : [p.slot])),
    fonts,
    missing,
  );
  reportOverlaps(resolved, index, slideId, bag);
  if (missing.size > 0) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: `slides[${index}]`,
      nodeId: slideId,
      message: `the theme font has no glyph for ${[...missing].slice(0, 12).join(' ')}; another font will draw it and widths are estimated`,
      details: { rule: 'deck/missing-glyph', slide: slideId, characters: [...missing] },
    });
  }
  return {
    id: slideId,
    layout: layout.name,
    hidden: slide.hidden ?? false,
    background: slide.background ?? 'background',
    ...(slide.notes === undefined ? {} : { notes: slide.notes }),
    ...(slide.duration === undefined ? {} : { duration: slide.duration }),
    objects: resolved,
    readingOrder: readingOrder(slide, layout, resolved),
    stepCount: Math.max(0, ...resolved.filter((o) => !o.hidden).map((o) => o.step)),
  };
}

/**
 * Figures, cards and steps that share a repeated slot are read as one row, so
 * all take the smallest size any of them was fitted to. A size the author chose
 * stays. A figure resized by hand is still one of its row: where its words are
 * fitted smaller, those of its untouched siblings follow, though no box moves.
 * Cards are measured from their slot boxes and are not affected.
 */
function levelSiblings(
  objects: readonly ResolvedObject[],
  slots: readonly (Slot | undefined)[],
  fonts: { heading: FontChoice; body: FontChoice },
  missing: Set<string>,
): void {
  const rows = new Map<string, { object: ResolvedObject; style: TextStyle }[]>();
  for (const [i, object] of objects.entries()) {
    const { source, slot: name, text } = object;
    if (text === undefined || name === undefined || object.hidden) continue;
    if ('fontSize' in source && source.fontSize !== undefined) continue;
    const style = styleFor(source, slots[i]);
    const key = `${name}|${style.size}`;
    rows.set(key, [...(rows.get(key) ?? []), { object, style }]);
  }
  for (const row of rows.values()) {
    const size = Math.min(...row.map(({ object }) => object.text?.fontSize ?? 0));
    for (const { object, style } of row) {
      const paragraphs = paragraphsOf(object.source);
      if (paragraphs === undefined || object.text?.fontSize === size) continue;
      const font = style.font === 'heading' ? fonts.heading : fonts.body;
      const level = { ...style, size, minSize: size };
      object.text = layoutText(paragraphs, object.frame, level, font, missing);
    }
  }
}

const isConnector = (object: DeckObject): boolean =>
  object.type === 'shape' && (object.shape === 'line' || object.shape === 'arrow');

/**
 * Visible objects that cover each other. A shape or picture that wholly
 * contains what is painted over it is a backdrop, and a line or arrow is meant
 * to touch what it connects; neither is a collision. A connector whose drawn
 * segment runs through a text frame is one.
 */
function reportOverlaps(
  objects: readonly ResolvedObject[],
  index: number,
  slideId: string,
  bag: DiagnosticBag,
): void {
  /* The layout never reflows around a frame written by hand. */
  const manual = new Set(
    objects.filter((o) => !o.hidden && o.source.frame !== undefined).map((o) => o.id),
  );
  const boxes = objects
    .filter((o) => !o.hidden && !isConnector(o.source))
    .map((o) => ({ id: o.id, type: o.type, box: rotatedBounds(o.frame) }));
  const pairs: [string, string][] = [];
  boxes.forEach((below, i) => {
    for (const above of boxes.slice(i + 1)) {
      const a = below.box;
      const b = above.box;
      const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (across <= 0.5 || down <= 0.5) continue;
      const contains = a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
      if (contains && (below.type === 'shape' || below.type === 'image')) continue;
      pairs.push([below.id, above.id]);
    }
  });
  const texts = objects.filter((o) => !o.hidden && o.type === 'text');
  for (const line of objects) {
    if (line.hidden || !isConnector(line.source)) continue;
    for (const text of texts) {
      if (crosses(line.frame, text.frame)) pairs.push([text.id, line.id]);
    }
  }
  const [first] = pairs;
  if (first === undefined) return;
  bag.add({
    code: 'SPEC_BOUNDS_ERROR',
    severity: 'warning',
    path: `slides[${index}]`,
    nodeId: slideId,
    message: `objects "${first[0]}" and "${first[1]}" overlap (${pairs.length} pair${pairs.length === 1 ? '' : 's'} on this slide); ${
      first.some((id) => manual.has(id))
        ? 'auto layout does not move around a hand-placed frame: move or resize it, or remove its frame'
        : 'move or resize one'
    }`,
    details: {
      rule: 'deck/overlap',
      slide: slideId,
      pairs: pairs.slice(0, 10),
      manual: [...new Set(pairs.slice(0, 10).flat())].filter((id) => manual.has(id)),
    },
  });
}

/**
 * Whether the segment a connector draws (the middle of its frame, turned with
 * it) enters the inside of `target`. Running along or ending on an edge is not
 * crossing.
 */
function crosses(line: Frame, target: Frame): boolean {
  const turn = (x: number, y: number, degrees: number): [number, number] => {
    const angle = (degrees * Math.PI) / 180;
    return [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
  };
  const [dx, dy] = turn(line.w / 2, 0, line.rotation);
  const cx = line.x + line.w / 2 - (target.x + target.w / 2);
  const cy = line.y + line.h / 2 - (target.y + target.h / 2);
  // Both ends in the target's own unturned coordinates, from its centre.
  const from = turn(cx - dx, cy - dy, -target.rotation);
  const to = turn(cx + dx, cy + dy, -target.rotation);
  let enter = 0;
  let leave = 1;
  for (const [axis, size] of [target.w, target.h].entries()) {
    const half = size / 2 - 0.5;
    const start = from[axis] as number;
    const delta = (to[axis] as number) - start;
    if (Math.abs(delta) < 1e-9) {
      if (Math.abs(start) >= half) return false;
      continue;
    }
    const a = (-half - start) / delta;
    const b = (half - start) / delta;
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  return leave - enter > 1e-9;
}

/** Authored order first, then slot order, then free objects, each in list order. */
function readingOrder(slide: Slide, layout: Layout, objects: ResolvedObject[]): string[] {
  const visible = objects.filter((o) => !o.hidden);
  const rank = (o: ResolvedObject): number => {
    const at = layout.slots.findIndex((s) => s.name === o.slot);
    return at < 0 ? layout.slots.length : at;
  };
  const natural = [...visible].sort((a, b) => rank(a) - rank(b)).map((o) => o.id);
  const authored = (slide.readingOrder ?? []).filter((id) => natural.includes(id));
  return [...authored, ...natural.filter((id) => !authored.includes(id))];
}

/** Resolve a validated deck. Throws on a deck `validateDeck` would refuse. */
export function resolveDeck(deck: DeckDocument): ResolvedDeck {
  const bag = new DiagnosticBag();
  const theme = resolveDeckTheme(deck, bag);
  const fonts = themeFonts(theme);
  for (const [token, font] of [
    ['font-heading', fonts.heading],
    ['font-body', fonts.body],
  ] as const) {
    if (font.measured) continue;
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: `theme.tokens.${token}`,
      message: `no metrics for "${font.family}"; line breaks are estimated`,
      details: { rule: 'deck/font-not-measured', family: font.family },
    });
  }
  const ids = deckIds(deck);
  const marks = numberMarks(deck.meta.lang);
  const slides = deck.slides.map((slide, i) =>
    resolveSlide(
      slide,
      i,
      ids.slides[i] as string,
      ids.objects[i] as string[],
      deck.layouts === undefined ? fonts : { ...fonts, layouts: deck.layouts },
      bag,
      marks,
    ),
  );
  return {
    size: STAGE,
    theme: {
      name: theme.name,
      light: palette(theme.light),
      dark: palette(theme.dark),
      ...fonts,
    },
    slides,
    diagnostics: bag.list(),
  };
}
