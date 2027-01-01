/**
 * Will a page widget fit its slide frame? A slide cannot scroll, so the answer
 * is decided at compile time from two estimates of the widget's height: an upper
 * one, under which "it fits" is never wrong, and a lower one, above which it
 * really does not fit. Between them the widget is drawn and reported as tight.
 * Both are checked against a real browser for every admitted type and theme. A
 * widget is drawn as large as its frame allows, never below the page's own size,
 * and a type without a static form that can be bounded is not admitted at all.
 */

import type { JsonValue } from '../../json.js';
import { fileTreeFolders } from '../../render/showcase-blocks.js';
import {
  advance,
  type Bound,
  displaySize,
  narrowest,
  proseWidth,
  referenceAdvance,
} from './face-widths.js';
import { certainHeight, type Measure } from './fit-certain.js';
import {
  accordionColumns,
  cardColumns,
  diffStacked,
  FIGURE,
  FIGURE_LEAST,
  GAP,
  gridColumns,
  kanbanColumns,
  kpiLayout,
  layoutRules,
  measuredNesting,
  peopleLayout,
  type Rule,
  splitWidths,
  statLayout,
  TOKENS,
} from './layout.js';
import { usualHeight } from './usual-scale.js';

type Block = Record<string, unknown>;

/** Largest first. 1 is the page's own size: 20 px text at 1920x1080 and up. */
export const ZOOM_STEPS = [1.5, 1.4, 1.3, 1.2, 1.1, 1] as const;
/** Widgets with little in them, which may be set larger and sit mid-frame. */
export const SPARSE_TYPES: ReadonlySet<string> = new Set([
  'alert',
  'badge',
  'callout',
  'icon',
  'kbd',
  'progress',
]);
/** Room an upscaled widget leaves unused, in slide units. */
const SPARE = 10;
const SPARSE_STEPS = [2, 1.75, ...ZOOM_STEPS] as const;

/** One line of the 16 px body text, tall enough for CJK and emoji fallbacks. */
const LINE = 27;
/** One line of code or terminal output at its 16 px minimum. */
const CODE_LINE = 28;
/** Reading measure the page keeps prose to, however wide the frame is. */
const PROSE = 490;
/** The narrowest reading measure of a theme, in px of body text. */
const MEASURE = 528;
/**
 * The tightest letter spacing the themes set on body text and card titles, in
 * thousandths of an em. A lower bound takes it off every character but the
 * full-width ones, where it would move a whole character onto the line above.
 */
const TRACKING = 12;
/** What kerning and pixel hinting may save on a line's listed advances. */
const KERNING = 0.95;
/** `textWidth` is for 15 px text; body text is 16 px and fonts differ. */
const MARGIN = 1.2;
/** The closer allowance of the estimates written from measured card parts. */
const NEAR = 1.1;

const str = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const arr = (value: unknown): Block[] => (Array.isArray(value) ? (value as Block[]) : []);
const obj = (value: unknown): Block =>
  value !== null && typeof value === 'object' ? (value as Block) : {};

/** The reference faces' own allowance: kerning aside, what 15 px metrics owe 16 px text. */
const USUAL = 1.02;
const USUAL_BODY = (USUAL * 16) / 15;

/** The estimate being taken, and whether it had to break a word to take it. */
let bound: Bound = 'high';
let split = false;
/** A character the reference faces say nothing about was measured. */
let unreferenced = false;

/** An advance width in px for text of 15 px in the theme's faces. */
export function textWidth(text: string, mono = false): number {
  let width = 0;
  for (const char of text) {
    if (bound === 'high') width += advance(char, mono, 'high');
    else if (bound === 'usual') {
      const wide = referenceAdvance(char, mono);
      if (wide === undefined && !/\s/u.test(char)) unreferenced = true;
      width += wide ?? 250;
    } else {
      const wide = narrowest(char, mono);
      width += wide >= 1000 ? wide : Math.max(0, wide - TRACKING) * KERNING;
    }
  }
  return (width * 15) / 1000;
}

/**
 * The width of a chart label: between the narrowest and the widest the faces can
 * draw it, so labels are not thinned for a fallback face in bold.
 */
export function labelWidth(text: string): number {
  let width = 0;
  for (const char of text) width += advance(char, false, 'low') + advance(char, false, 'high');
  return (width * 15) / 2000;
}

/** One paragraph wrapped word by word; a word wider than the line is broken. */
function wrapped(part: string, room: number, mono: boolean): number {
  let count = 1;
  let used = 0;
  for (const token of part.match(TOKENS) ?? []) {
    let width = textWidth(token, mono);
    if (token.trim() === '') {
      used += width;
      continue;
    }
    if (used + width > room) {
      if (used > 0) count += 1;
      used = 0;
      if (width > room && !mono) split = true;
      for (; width > room; width -= room) count += 1;
    }
    used += width;
  }
  return count;
}

/** Wrapped lines of `text` (newlines kept) in `width` px. */
export function lines(
  text: unknown,
  width: number,
  mono = false,
  margin = MARGIN,
  exact = false,
): number {
  const value = Array.isArray(text) ? text.map((run) => str(obj(run).text)).join('') : str(text);
  if (value === '') return 0;
  if (bound === 'low') {
    // However the browser breaks it: each line filled, less the space it ends at.
    const room = Math.max(width, 40);
    const space = textWidth(' ', mono);
    return value
      .split('\n')
      .reduce(
        (total, part) =>
          total + Math.max(1, Math.ceil((textWidth(part.trim(), mono) + space) / (room + space))),
        0,
      );
  }
  const spare = bound !== 'usual' ? margin : exact ? USUAL : USUAL_BODY;
  const room = Math.max(width, 40) / spare;
  return value.split('\n').reduce((total, part) => total + wrapped(part, room, mono), 0);
}

/** Lines of body text at their height; East Asian and emoji faces stand taller. */
const body = (text: unknown, width: number, margin = NEAR): number =>
  lines(text, width, false, margin) *
  (/[\u2e80-\uffff]|\p{Extended_Pictographic}/u.test(str(text)) ? LINE : 24);

/** Rows of `columns` items, with `gap` between rows only. */
const rowsHeight = (heights: readonly number[], columns: number, gap = 16): number =>
  heights.length === 0 ? 0 : gridHeight(heights, columns, gap) - gap;

const sum = <T>(list: readonly T[], of: (item: T, index: number) => number): number =>
  list.reduce((total, item, i) => total + of(item, i), 0);
/**
 * A paragraph capped at the reading measure. The upper estimate keeps the
 * narrower cap given; the lower one must not be narrower than a slide draws.
 */
const capped = (width: number, cap: number): number =>
  Math.min(width, bound === 'low' ? Math.max(cap, proseWidth()) : cap);
const prose = (width: number): number => capped(width, PROSE);
/** Height of items laid out in equal columns, each row as tall as its tallest. */
function gridHeight(heights: readonly number[], columns: number, gap = 16): number {
  let total = 0;
  for (let i = 0; i < heights.length; i += columns) {
    total += Math.max(...heights.slice(i, i + columns)) + gap;
  }
  return total;
}

/**
 * The lines a code block's title takes after its first. It shares the head with
 * the language badge, so a long title wraps even in a wide frame.
 */
function codeTitleExtra(block: Block, width: number): number {
  if (str(block.title) === '') return 0;
  // The badge: 10.6 px spaced capitals in a pill, "text" when none is named.
  const badge = (str(block.language) || 'text').length * 8.5 + 22;
  // Head padding and border, the dot before the title and the gap to the badge.
  const room = width - 50 - 16 - 8 - badge;
  // A title may break inside a word: an address has nowhere else to.
  const was = split;
  const count = lines(block.title, (room * 15) / 13.5, false, NEAR);
  split = was;
  return Math.max(0, count - 1) * 21;
}

const titled = (block: Block, width: number): number =>
  str(block.title) === '' ? 0 : lines(block.title, width * 0.7) * 32 + 16;

const longestWord = (text: string): number =>
  Math.max(0, ...(text.match(TOKENS) ?? []).map((token) => textWidth(token.trim())));

/** An allowance on an upper bound; the other two take the width as measured. */
const slack = (factor: number): number =>
  bound === 'high' ? factor : bound === 'usual' ? USUAL_BODY : 1;

/** A table with automatic column widths, approximated by the square root of each column's text. */
function tableHeight(head: readonly string[], rows: readonly string[][], width: number): number {
  const count = Math.max(head.length, 1);
  const natural = head.map((label, c) =>
    Math.sqrt(Math.max(textWidth(label) * 1.3, ...rows.map((row) => textWidth(str(row[c]))), 40)),
  );
  const whole = natural.reduce((a, b) => a + b, 0);
  const widths = natural.map((n) => (width * n) / whole - 28);
  // More columns than the words in them can be told apart in. Up to four give up
  // the page's minimum width and may still be drawn whole with short words, so
  // only the longest words below can refuse those.
  if (width / count < 80 && (bound === 'high' || count > 4)) return Number.POSITIVE_INFINITY;
  // Nor when the longest words side by side are wider than the frame.
  const narrowest = sum(head, (label, c) =>
    Math.max(longestWord(label) * 1.1, ...rows.map((row) => longestWord(str(row[c])))),
  );
  if (narrowest * slack(MARGIN) + count * 28 > width) return Number.POSITIVE_INFINITY;
  const row = (cells: readonly string[]): number =>
    Math.max(1, ...cells.map((cell, c) => lines(cell, widths[c] ?? width))) * LINE + 20;
  return row(head) + 8 + sum(rows, row);
}

/** Lines of text set at `size` px; `spare` is the upper bound's allowance for the face. */
const sized = (
  text: unknown,
  width: number,
  size: number,
  { mono = false, spare = NEAR }: { mono?: boolean; spare?: number } = {},
): number => lines(text, (width * 15) / size, mono, spare, true);

/** The title line of a block whose slide metrics set it at 22 over 28. */
const heading = (block: Block, width: number, after: number): number =>
  str(block.title) === '' ? 0 : sized(block.title, width, 22, { spare: 1.2 }) * 28 + after;

/** A stat value never breaks away from its unit: does the widest fit its cell? */
function statFits(block: Block, inner: number): boolean {
  // Refused only when even the narrow faces cannot hold it on one line.
  const em = Math.max(
    0,
    ...arr(block.items).map((item) => {
      const text = str(item.value);
      let width = 0;
      for (const char of text) {
        if (bound !== 'usual') width += advance(char, false, bound) / 1000;
        else {
          const wide = referenceAdvance(char, false);
          if (wide === undefined && !/\s/u.test(char)) unreferenced = true;
          width += (wide ?? 250) / 1000;
        }
      }
      const spare = /[\u2e80-\uffef]/u.test(text) ? 1.17 : 1.1;
      return width * (bound === 'low' ? 0.95 : bound === 'usual' ? USUAL : spare);
    }),
  );
  return em * FIGURE.least <= inner;
}

type Estimator = (block: Block, width: number) => number;

const callout =
  (base: number): Estimator =>
  (block, width) =>
    base + lines(block.title, prose(width - 80)) * 30 + lines(block.text, prose(width - 80)) * LINE;

/** The notes an author puts on a card: status flags, then why and caveat under their labels. */
function notesHeight(entry: Block, width: number): number {
  const flags = Array.isArray(entry.status) ? entry.status.map(str).join(' ') : '';
  // Flags are capitals set wide in their own boxes, so they wrap well before body text.
  const flagRows = lines(flags.toUpperCase(), width * 0.6, true);
  const note = (text: unknown, room: number): number => {
    const count = lines(text, room);
    // A gap, the rule or box around it, and the label on its own line.
    return count === 0 ? 0 : 48 + count * LINE;
  };
  return (
    (flagRows === 0 ? 0 : 8 + flagRows * 28) +
    note(entry.why, width) +
    note(entry.caveat, width - 28)
  );
}

const ESTIMATORS: Record<string, Estimator> = {
  heading: (b, w) => lines(b.text, w * 0.72) * 32 + 4,
  text: (b, w) => lines(b.text, prose(w)) * LINE + 4,
  // Paragraphs keep to the theme's reading measure and have no space between them.
  // Some themes leave a space between paragraphs.
  'rich-text': (b, w) => {
    const parts = str(b.text).split(/\n\s*\n/u);
    return 8 + 12 * (parts.length - 1) + sum(parts, (part) => body(part, capped(w, MEASURE)));
  },
  quote: (b, w) =>
    44 + lines(b.text, prose(w - 64) * 0.9) * 32 + lines(b.cite, prose(w) * 0.8) * LINE,
  code: (b, w) =>
    96 +
    // Numbered lines wrap under their own text, clear of the numbers.
    lines(b.text, w - (str(b.text).includes('\n') ? 122 : 64), true) * CODE_LINE +
    (str(b.title) === '' ? 0 : 16) +
    codeTitleExtra(b, w) +
    (str(b.language) === '' ? 0 : 8),
  badge: (b, w) => lines(b.text, w - 40) * LINE + 8,
  kbd: (b, w) => lines(arr(b.keys).join('    '), w - 40) * 28 + 6,
  icon: (b, w) => lines(b.label, w - 60) * LINE + 8,
  // The label sits beside the rule, which keeps a part of the width.
  divider: (b, w) => 8 + Math.max(1, lines(b.label, w - 80)) * LINE,
  progress: (b, w) => lines(b.label, (w - 90) * 0.85) * LINE + 56,
  card: (b, w) =>
    80 +
    titled(b, w - 40) +
    lines(b.text, prose(w - 48)) * LINE +
    notesHeight(b, w - 48) +
    sum(arr(b.blocks), (child) => blockHeight(child, w - 48) + 16),
  alert: callout(68),
  callout: callout(112),
  stats: (b, w) => {
    const { columns, inner, size } = statLayout(b, w);
    const fits = statFits(b, inner);
    // A value never breaks away from its unit, so one too wide never fits.
    if (!fits) return Number.POSITIVE_INFINITY;
    // A label's word too long for its cell is broken, which is never silent.
    const room = (inner - 16) / 1.3;
    if (
      arr(b.items).some((item) =>
        str(item.label)
          .toUpperCase()
          .split(/\s+/u)
          .some((word) => (textWidth(word, true) * 14) / 15 > room),
      )
    ) {
      split = true;
    }
    const cards = arr(b.items).map(
      (item) =>
        30 +
        size * 1.1 +
        // Capitals set wide, beside a dot.
        sized(str(item.label).toUpperCase(), (inner - 16) / (bound === 'low' ? 1.1 : 1.15), 14, {
          mono: true,
        }) *
          18,
    );
    return heading(b, w, 10) + rowsHeight(cards, columns, 0) + 2;
  },
  people: (b, w) => {
    const { columns, inner } = peopleLayout(b, w);
    const beside = inner - 50;
    const cards = arr(b.items).map((item) => {
      const role = str(item.role);
      const name = sized(item.name, beside, 16, { spare: 1.2 }) * 22;
      const links = arr(item.links).length;
      return (
        26 +
        Math.max(40, name + (role === '' ? 0 : 2 + sized(role, beside, 16) * 22)) +
        (str(item.bio) === '' ? 0 : 6 + sized(item.bio, inner, 16) * 22) +
        (links === 0 ? 0 : 6 + (bound === 'low' ? 1 : links) * 24)
      );
    });
    return heading(b, w, 10) + rowsHeight(cards, columns, 12);
  },
  steps: (b, w) =>
    titled(b, w) +
    6 +
    sum(
      arr(b.items),
      (item) =>
        18 + Math.max(1, lines(item.title, w - 90)) * LINE + lines(item.text, prose(w - 90)) * LINE,
    ),
  timeline: (b, w) =>
    titled(b, w) +
    sum(
      arr(b.items),
      (item) =>
        26 +
        lines(item.when, w - 90) * LINE +
        lines(item.title, w - 90) * LINE +
        lines(item.text, prose(w - 90)) * LINE,
    ),
  list: (b, w) => titled(b, w) + sum(arr(b.items), (item) => 34 + lines(item.text, w - 140) * LINE),
  'card-grid': (b, w) => {
    const columns = cardColumns(b, w, 1.05);
    const inner = (w - 16 * (columns - 1)) / columns - 50;
    return (
      titled(b, w) +
      rowsHeight(
        arr(b.items).map(
          (item) =>
            50 +
            lines(item.title, inner * 0.92, false, NEAR) * 28 +
            (str(item.text) === '' ? 0 : 8 + body(item.text, inner)) +
            notesHeight(item, inner),
        ),
        columns,
      )
    );
  },
  table: (b, w) =>
    24 +
    titled(b, w) +
    tableHeight(arr(b.columns).map(str), arr(b.rows) as unknown as string[][], w - 8),
  'data-table': (b, w) => {
    const columns = arr(b.columns);
    const data = arr(b.data);
    if (data.length === 0 && arr(b.rows).length === 0) return Number.POSITIVE_INFINITY;
    return (
      56 +
      titled(b, w) +
      tableHeight(
        columns.map((c) => str(c.label) || str(c.key)),
        data.map((row) => columns.map((c) => str(row[str(c.key)]))),
        w - 8,
      )
    );
  },
  // Both sides stay side by side at every slide width.
  comparison: (b, w) => {
    const column = (w - 16) / 2 - 48;
    const side = (value: Block): number =>
      76 +
      lines(value.label, column - 24) * 28 +
      sum(arr(value.items), (item) => 12 + lines(item, column - 24) * LINE);
    return titled(b, w) + Math.max(side(obj(b.left)), side(obj(b.right)));
  },
  // A table: the area and two badge columns keep their width, the note takes the rest.
  'risk-matrix': (b, w) => {
    // Four columns have no room in a narrower frame.
    if (w < 440 && bound === 'high') return Number.POSITIVE_INFINITY;
    // A narrower table shares the width out by content, so rows are bounded loosely.
    const wide = w >= 700;
    // The table says what it shows in a caption, under the block's own title.
    const caption = 53 + (str(b.title) === '' ? 0 : 16 + lines(b.title, w - 48) * 24);
    return (
      (wide ? 47 : 100) +
      (wide ? caption : titled(b, w)) +
      sum(arr(b.items), (item) =>
        wide
          ? Math.max(54, 27 + Math.max(body(item.area, 140), body(item.note, w - 470)))
          : 36 + Math.max(1, lines(item.area, w * 0.16), lines(item.note, prose(w - 380))) * LINE,
      )
    );
  },
  checklist: (b, w) =>
    70 + titled(b, w) + sum(arr(b.items), (item) => 34 + lines(item.text, w - 100) * LINE),
  kpi: (b, w) => {
    const { columns, inner } = kpiLayout(b, w);
    // A figure that does not fit its cell on one line cannot be drawn.
    const figure = Math.max(0, ...arr(b.items).map((item) => textWidth(str(item.value))));
    if ((figure * FIGURE_LEAST) / 15 > inner) return Number.POSITIVE_INFINITY;
    return (
      titled(b, w) +
      gridHeight(
        arr(b.items).map(
          (item) =>
            166 +
            lines(item.label, inner) * LINE +
            lines(item.caption, inner) * LINE +
            (Array.isArray(item.series) ? 48 : 0),
        ),
        columns,
      )
    );
  },
  'key-value': (b, w) => {
    // A key is set in spaced mono capitals, about 8 units a character.
    const longest = Math.max(
      0,
      ...arr(b.items).flatMap((item) =>
        str(item.key)
          .split(/\s+/u)
          .map((word) => word.length),
      ),
    );
    if (longest * 8.2 > w * 0.35 - 48) split = true;
    return (
      16 +
      titled(b, w) +
      sum(
        arr(b.items),
        (item) =>
          30 + Math.max(lines(item.key, w * 0.35 - 28), lines(item.value, w * 0.65 - 28), 1) * LINE,
      )
    );
  },
  terminal: (b, w) => {
    // A title's word wider than its bar is broken, which is never silent.
    if (
      str(b.title)
        .split(/\s+/u)
        .some((word) => textWidth(word, true) > w - 160)
    ) {
      split = true;
    }
    return (
      90 +
      // A long title wraps in the bar above the lines.
      Math.max(0, lines(b.title, w - 160, true) - 1) * 24 +
      sum(arr(b.lines), (line) => lines(line.text, w - 100, true) * CODE_LINE + 2)
    );
  },
  'file-tree': (b, w) => {
    const items = arr(b.items);
    const folders = fileTreeFolders(items as Record<string, JsonValue>[]);
    const row = (item: Block): number => {
      const parts = str(item.path).split('/').filter(Boolean);
      const name = parts.at(-1) ?? '';
      // Each folder above a file indents its row.
      const room = w - 80 - 14 * Math.max(0, parts.length - 2);
      const status = str(item.status);
      const badge = status === '' ? 0 : textWidth(status) * slack(NEAR) + 36;
      const taken = textWidth(name) * slack(MARGIN) + badge;
      const note = str(item.note);
      return (
        34 +
        (lines(name, room) - 1) * LINE +
        // The status takes a row of its own where it does not fit beside.
        (badge > 0 && taken > room ? 30 : 0) +
        // A note sits beside the name only with the gaps between them, and
        // otherwise takes lines of its own.
        (note === ''
          ? 0
          : taken + textWidth(note) * slack(MARGIN) + 32 <= room
            ? 6
            : 6 + lines(note, Math.max(room, w - 260)) * LINE)
      );
    };
    return (
      100 +
      // The counts above the tree wrap in a narrow column.
      (w < 420 ? 36 : 0) +
      (w < 240 ? 30 : 0) +
      titled(b, w) +
      sum(folders, (name) => 36 + Math.max(0, lines(name, w - 80) - 1) * LINE) +
      sum(items, row)
    );
  },
  'diff-summary': (b, w) =>
    diffStacked(w)
      ? // Each file is its path on lines of its own and the counts under it.
        4 +
        // With no title of its own the table's caption heads the list.
        (str(b.title) === '' ? 56 : titled(b, w)) +
        sum(
          arr(b.items),
          // In a very narrow column the counts wrap under the status.
          (item) => 49 + Math.max(1, lines(item.path, w - 28, true)) * 24 + (w < 260 ? 28 : 0),
        )
      : 96 +
        titled(b, w) +
        sum(arr(b.items), (item) => 34 + lines(item.path, w - 350, true) * LINE),
  kanban: (b, w) => {
    const columns = arr(b.columns);
    const cardList = arr(b.cards);
    if (cardList.length === 0 || columns.length === 0) return Number.POSITIVE_INFINITY;
    const across = kanbanColumns(b, w);
    const inner = (w - 12 * (across - 1)) / across - 44;
    const stacks = columns.map((column) => {
      const cards = cardList
        .filter((card) => card.column === column.id)
        .map((card) => {
          // The owner and tags share a row of chips under the words.
          const chips = [card.owner, ...(Array.isArray(card.tags) ? card.tags : [])]
            .map(str)
            .filter((chip) => chip !== '');
          return (
            28 +
            lines(card.title, inner) * LINE +
            (str(card.text) === '' ? 0 : 6 + lines(card.text, inner) * LINE) +
            (chips.length === 0 ? 0 : 6 + lines(chips.join('    '), inner - 8 * chips.length) * 26)
          );
        });
      return (
        56 +
        Math.max(0, lines(column.title, inner - 24) - 1) * LINE +
        // An empty column says so in a box the height of a card.
        (cards.length === 0 ? 52 : sum(cards, (height) => height) + 8 * (cards.length - 1))
      );
    });
    return 14 + titled(b, w) + rowsHeight(stacks, across, 12);
  },
  roadmap: (b, w) =>
    110 +
    titled(b, w) +
    arr(b.lanes).length * 48 +
    sum(arr(b.items), (item) => 42 + lines(item.title, w * 0.3) * LINE),
  // As many columns of 15 rem as fit; each plan is a padded card.
  pricing: (b, w) => {
    const plans = arr(b.plans);
    const columns = Math.max(1, Math.min(plans.length, Math.floor((w + 16) / 256)));
    const inner = (w - 16 * (columns - 1)) / columns - 50;
    return (
      12 +
      titled(b, w) +
      rowsHeight(
        plans.map(
          (plan) =>
            96 +
            lines(plan.name, inner) * LINE +
            (str(plan.summary) === '' ? 0 : 12 + body(plan.summary, inner)) +
            (arr(plan.features).length === 0 ? 0 : 26) +
            sum(arr(plan.features), (feature) => 10 + body(feature, inner - 26)) +
            (plan.cta === undefined ? 0 : 56),
        ),
        columns,
      )
    );
  },
  'feature-matrix': (b, w) => {
    // Every column keeps its longest word, and a plan room for its mark: past
    // that the table scrolls sideways.
    const names = ['Feature', ...arr(b.rows).map((row) => str(row.feature))];
    const columns = (b.plans as unknown[] | undefined) ?? [];
    const narrowest =
      Math.max(...names.map(longestWord)) * 1.1 +
      32 +
      sum(columns.map(str), (plan) => Math.max(longestWord(plan) * 1.1, 39) + 32);
    if (bound === 'high' && narrowest > w) return Number.POSITIVE_INFINITY;
    return (
      96 +
      titled(b, w) +
      sum(arr(b.rows), (row) => 26 + Math.max(1, lines(row.feature, w * 0.35)) * LINE)
    );
  },
  testimonial: (b, w) => {
    const items = arr(b.items);
    // As many columns of 17 rem as fit, and no more than there are quotes.
    const columns = Math.max(1, Math.min(items.length, Math.floor((w + 16) / 288)));
    const inner = (w - 16 * (columns - 1)) / columns - 50;
    // A single quote is set large and alone.
    const single = items.length === 1;
    return (
      titled(b, w) +
      rowsHeight(
        items.map(
          (item) =>
            (single ? 130 : 102) +
            (single
              ? lines(item.quote, Math.min(inner, 520) * 0.62, false, NEAR) * 34
              : lines(item.quote, inner, false, NEAR) * 26) +
            Math.max(
              single ? 52 : 44,
              (lines(item.name, inner - 56, false, NEAR) +
                lines(item.role, inner - 56, false, NEAR)) *
                24,
            ),
        ),
        columns,
      )
    );
  },
  references: (b, w) =>
    24 +
    titled(b, w) +
    sum(
      arr(b.items),
      (item) =>
        42 +
        lines([item.title, item.authors, item.source, item.year].map(str).join(' '), w - 90) *
          LINE +
        // A stated kind is a label that can push the source line onto one more.
        (item.kind === undefined ? 0 : LINE) +
        lines(item.note, w - 90) * LINE,
    ),
  'metric-breakdown': (b, w) => {
    if (arr(b.parts).length === 0) return Number.POSITIVE_INFINITY;
    return 140 + titled(b, w) + sum(arr(b.parts), (part) => 26 + lines(part.label, w * 0.5) * LINE);
  },
  // A summary card with the counts, then each suite with a row for each case.
  'test-results': (b, w) => {
    const countColumns = Math.max(1, Math.min(4, Math.floor((w - 28) / 108)));
    const summary = 151 + (Math.ceil(4 / countColumns) - 1) * 59;
    const suites = arr(b.suites).map(
      (suite) =>
        // The list of cases keeps the padding it has on a page.
        58 +
        Math.max(0, lines(suite.name, w - 220) - 1) * LINE +
        rowsHeight(
          arr(suite.cases).map(
            (test) =>
              49 +
              Math.max(0, lines(test.name, w - 232) - 1) * LINE +
              (str(test.message) === '' ? 0 : 26 + lines(test.message, w - 77, true) * LINE),
          ),
          1,
          6.4,
        ),
    );
    return titled(b, w) + summary + 16 + rowsHeight(suites, 1, 8);
  },
  'api-endpoint': (b, w) => {
    const params = arr(b.params);
    const responses = arr(b.responses);
    return (
      // The head and the card's own padding, then each part under its heading.
      84 +
      Math.max(0, lines(b.path, w - 160, true) - 1) * 30 +
      (str(b.summary) === '' ? 0 : 16 + lines(b.summary, w - 50) * LINE) +
      (params.length === 0
        ? 0
        : 48 +
          tableHeight(
            ['Name', 'In', 'Type', 'Description'],
            params.map((p) => [
              p.required === true ? `${str(p.name)} required` : str(p.name),
              str(p.in),
              str(p.type),
              str(p.description),
            ]),
            w - 50,
          )) +
      (b.request === undefined ? 0 : 100 + lines(obj(b.request).code, w - 64, true) * 23) +
      (responses.length === 0 ? 0 : 40) +
      sum(
        responses,
        (r) =>
          13 +
          Math.max(1, lines(r.description, w - 130)) * LINE +
          (r.code === undefined ? 0 : 40 + lines(r.code, w - 80, true) * 23),
      )
    );
  },
  'schema-viewer': (b, w) => {
    const fields = arr(b.fields);
    const parents = new Set(fields.map((f) => str(f.path).split('.').slice(0, -1).join('.')));
    return (
      80 +
      titled(b, w) +
      parents.size * 44 +
      sum(fields, (f) => 48 + lines(f.description, w - 120) * LINE)
    );
  },
  accordion: (b, w) => {
    const columns = accordionColumns(b, w);
    const inner = (w - 8 * (columns - 1)) / columns - 30;
    const sections = arr(b.items).map(
      (item) =>
        2 +
        Math.max(36, 12 + sized(item.title, inner - 30, 15, { spare: 1.2 }) * 22) +
        (str(item.text) === '' ? 0 : 10 + sized(item.text, inner, 16, { spare: 1.2 }) * 23) +
        sum(arr(item.blocks), (child) => blockHeight(child, inner) + 16),
    );
    return heading(b, w, 8) + rowsHeight(sections, columns, 8);
  },
  tabs: (b, w) => 16 + titled(b, w) + disclosure(b, w, 42),
  carousel: (b, w) => 40 + disclosure(b, w, 96),
  stack: (b, w) => sum(arr(b.blocks), (child) => blockHeight(child, w) + 24),
  grid: (b, w) => {
    const columns = gridColumns(b, w);
    const inner = (w - GAP * (columns - 1)) / columns;
    return (
      GAP +
      rowsHeight(
        arr(b.blocks).map((child) => blockHeight(child, inner)),
        columns,
        GAP,
      )
    );
  },
  split: (b, w) => {
    const sides = splitWidths(b, w);
    return (
      GAP +
      rowsHeight(
        arr(b.blocks).map((child, i) => blockHeight(child, sides[i % 2] as number)),
        2,
        GAP,
      )
    );
  },
};

/** Titled sections that all show at once on a slide. */
function disclosure(block: Block, width: number, base: number): number {
  return sum(
    arr(block.items),
    (item) =>
      base +
      lines(item.title, width - 90) * LINE -
      LINE +
      lines(item.text, prose(width - 64)) * LINE +
      sum(arr(item.blocks), (child) => blockHeight(child, width - 48) + 16),
  );
}

/** The 3D lists that stay on a slide; long data tables stay for screen readers only. */
const LEGEND =
  /<(ul|ol) class="(?:ak-3d-objects|ak-net-legend|ak-sc-groups)[^"]*"[^>]*>([\s\S]*?)<\/\1>/gu;
const STAGE_MIN = 200;

function plainText(markup: string): string {
  return markup
    .replace(/<span class="ak-3d-note">[\s\S]*?<\/span>/gu, '')
    .replace(/<svg[\s\S]*?<\/svg>/gu, '')
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&[a-z#0-9]+;/giu, 'x')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** A 3D figure on a slide: title, the drawing, its caption and a one-line-per-item key. */
function threeHeight(markup: string, width: number): number {
  const title = /<h2[^>]*>([\s\S]*?)<\/h2>/u.exec(markup)?.[1] ?? '';
  const caption = /<figcaption[^>]*>([\s\S]*?)<\/figcaption>/u.exec(markup)?.[1] ?? '';
  let legend = 0;
  for (const match of markup.matchAll(LEGEND)) {
    let row = 0;
    let rows = 1;
    for (const item of (match[2] ?? '').split('</li>')) {
      const text = plainText(item);
      if (text === '') continue;
      const wide = textWidth(text) + 56;
      if (row + wide > width && row > 0) {
        rows += 1;
        row = 0;
      }
      row += wide;
    }
    legend += rows * 34 + 12;
  }
  return (
    lines(plainText(title), width * 0.7) * 32 +
    STAGE_MIN +
    lines(plainText(caption), width) * LINE +
    legend +
    (/class="ak-(?:sc-ramp|pc-legend)/u.test(markup) ? 36 : 0) +
    52
  );
}

/**
 * A diagram is either a drawing that scales with its width, legible only while
 * it is not shrunk far, or the structured fallback: a wrapping chain of nodes.
 */
function diagramHeight(block: Block, markup: string, width: number): number {
  const head = titled(block, width) + lines(block.caption, width) * LINE;
  if (/class="ak-flow-(?:links|nodes|groups)/u.test(markup)) return listed(block, markup, width);
  const nodes = [...markup.matchAll(/<span class="ak-flow-name">([^<]*)<\/span>/gu)];
  if (nodes.length > 0) {
    const labels = arr(obj(block.spec).connections).map((c) => textWidth(str(c.label)));
    let row = 0;
    // The extra lines of each row, where a name in it wraps.
    const extra = [0];
    for (const [i, node] of nodes.entries()) {
      // A step is its node and the arrow after it, as wide as the arrow's words.
      const name = textWidth(node[1] ?? '');
      // The arrow takes what is left of the row, and needs at least its words.
      const arrow = i === nodes.length - 1 ? 0 : Math.max(44, (labels[i] ?? 0) * 1.2 + 16);
      // A name stays on one line: wider than its row, it runs out to the side.
      if (bound === 'high' && name + 38 > width - 48) return Number.POSITIVE_INFINITY;
      // W and M are far wider than the average letter the measure assumes.
      const wideLetters = (node[1]?.match(/[WM]/gu)?.length ?? 0) * 6;
      const natural = name * 1.1 + wideLetters + 38 + arrow;
      // Surely too wide only when the name alone is: the arrow can give way.
      const widest = bound === 'high' ? natural : name + 38;
      // In a narrow frame a node wider than the row is cut off rather than wrapped.
      if (widest > width - 32 && width < 480) return Number.POSITIVE_INFINITY;
      const wide = Math.min(width, natural);
      if (row + wide > width - 48 && row > 0) {
        extra.push(0);
        row = 0;
      }
      row += wide;
      const wraps = (lines(node[1] ?? '', width - 86 - arrow, false, NEAR) - 1) * 24;
      extra[extra.length - 1] = Math.max(extra.at(-1) ?? 0, wraps);
    }
    const heading = /class="ak-diagram-title">([^<]*)</u.exec(markup)?.[1];
    const note = /class="ak-caption">([^<]*)</u.exec(markup)?.[1];
    return (
      titled(block, width) +
      50 +
      (heading === undefined ? 0 : 16 + body(heading, width - 50)) +
      sum(extra, (more) => 87 + more) +
      16 +
      (note === undefined ? 0 : 16 + body(note, width - 50))
    );
  }
  const box = /<svg[^>]*\sviewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/u.exec(
    markup.replace(/<svg class="ak-icon[\s\S]*?<\/svg>/gu, ''),
  );
  if (box === null) return Number.POSITIVE_INFINITY;
  const scale = width / Number(box[1]);
  return scale < 0.7 ? Number.POSITIVE_INFINITY : head + Number(box[2]) * scale + 80;
}

/** The list form of a diagram: chips of components, then a row for each connection. */
function listed(block: Block, markup: string, width: number): number {
  const room = width - 50;
  const chips = (part: string): number => {
    let row = 0;
    let height = 0;
    let tallest = 0;
    for (const [, name = ''] of part.matchAll(/<span class="ak-flow-name">([^<]*)<\/span>/gu)) {
      const wide = Math.min(room, Math.max(150, textWidth(name) * 1.2 + 40));
      const tall = 36 + lines(name, wide - 36) * 22;
      if (row + wide > room && row > 0) {
        height += tallest + 12;
        row = 0;
        tallest = 0;
      }
      row += wide + 12;
      tallest = Math.max(tallest, tall);
    }
    return height + tallest;
  };
  const links = /<(?:ol|ul) class="ak-flow-links[^"]*">([\s\S]*?)<\/(?:ol|ul)>/u.exec(markup)?.[1];
  const nodes = links === undefined ? markup : markup.replace(links, '');
  const groups = nodes.split('<div class="ak-flow-group"').slice(1);
  const drawn =
    groups.length === 0
      ? chips(nodes)
      : sum(groups, (group) => {
          const label = /class="ak-flow-group-label">([^<]*)</u.exec(group)?.[1] ?? '';
          return 28 + (label === '' ? 0 : lines(label, room - 30) * 20 + 8) + chips(group) + 12;
        });
  const rows = (links ?? '').split('</li>').filter((row) => plainText(row) !== '');
  const note = /class="ak-caption">([^<]*)</u.exec(markup)?.[1];
  const heading = /class="ak-diagram-title">([^<]*)</u.exec(markup)?.[1];
  return (
    titled(block, width) +
    50 +
    (heading === undefined ? 0 : 16 + body(heading, room)) +
    drawn +
    (rows.length === 0 ? 0 : 16) +
    sum(rows, (row) => 22 + lines(plainText(row), room - 60) * 24) +
    (note === undefined ? 0 : 16 + body(note, room))
  );
}

const THREE = /-3d$/u;

/** Every type a slide can hold. */
export const ADMITTED_TYPES: readonly string[] = [
  ...Object.keys(ESTIMATORS),
  'diagram-panel',
  'scene-3d',
  'globe-3d',
  'network-3d',
  'scatter-3d',
  'bars-3d',
  'particles-3d',
  'shader-3d',
  'text-3d',
  'product-3d',
  'morph-3d',
  'timeline-3d',
  'terrain-3d',
  'model-3d',
  'point-cloud-3d',
];

const WHY_NOT: Record<string, string> = {
  chart: 'use a deck chart object',
  image: 'use a deck image object',
  calendar: 'a month grid is taller than a slide; show the dates as a table object',
  dialog: 'its content shows only when opened; put the content on the slide',
};

/** Why `type` cannot go on a slide, or `undefined` when it can. */
export function refusal(type: string): string | undefined {
  if (ADMITTED_TYPES.includes(type)) return undefined;
  // A block object draws its frame; inside a container nothing sizes it.
  if (type === 'canvas-frame')
    return 'a "canvas-frame" block goes on a slide as its own block object, not inside another block';
  const hint =
    WHY_NOT[type] ?? 'use deck text, table, chart or image objects, or keep it on a web page';
  return `a "${type}" block has no static form that fits a slide; ${hint}`;
}

/** Height at the page's own size; `markup` is the compiled widget, for drawings. */
function blockHeight(block: Block, width: number, markup = ''): number {
  const type = str(block.type);
  if (THREE.test(type)) return threeHeight(markup, width);
  if (type === 'diagram-panel') return diagramHeight(block, markup, width);
  const estimate = ESTIMATORS[type];
  return estimate === undefined ? Number.POSITIVE_INFINITY : estimate(block, width);
}

/** Types refused inside a container as well as on their own. */
export function refusedTypes(block: Block): string[] {
  const type = str(block.type);
  const inside = [...arr(block.blocks), ...arr(block.items).flatMap((item) => arr(item.blocks))];
  return [
    ...(ADMITTED_TYPES.includes(type) ? [] : [type]),
    ...inside.flatMap((child) => refusedTypes(child)),
  ];
}

/** How far past a frame a browser can draw before anything is seen to be cut. */
const DRAWN_PLAY = 2;

export interface Fit {
  /** The size to draw at; the smallest one when nothing is sure to fit. */
  zoom: number;
  fits: boolean;
  /** Drawn, but the upper bound does not promise that all of it shows. */
  tight: boolean;
  /** The blocks are combined in a way no browser check covers. */
  unmeasured?: boolean;
  /** The lower and upper estimates of the height in slide units at the smallest size. */
  least: number;
  needed: number;
  /**
   * The height in the reference faces, where they can say: over the frame it is
   * likely to be cut. Never a reason to refuse, nor to stay silent.
   */
  usual?: number;
}

function measure(
  block: Block,
  markup: string,
  width: number,
  zoom: number,
  side: Bound,
): { height: number; split: boolean; unreferenced: boolean } {
  bound = side;
  split = false;
  unreferenced = false;
  const height = blockHeight(block, width / zoom, markup);
  const result = { height: Math.ceil((height + 4) * zoom), split, unreferenced };
  bound = 'high';
  return result;
}

/** Estimated height in slide units of `block` drawn at `zoom` in a frame `width` wide. */
export function estimateHeight(block: Block, markup: string, width: number, zoom: number): number {
  return measure(block, markup, width, zoom, 'high').height;
}

/** What the content certainly takes, in the theme's narrowest advances. */
function certain(block: Block, markup: string, width: number): number {
  const measure: Measure = {
    lines: (text, room, size = 16, mono = false) => {
      bound = 'low';
      const count = lines(text, (room * 15) / size, mono);
      bound = 'high';
      return count;
    },
    width: (text, size) => {
      bound = 'low';
      const wide = (textWidth(text) * size) / 15;
      bound = 'high';
      return wide;
    },
    word: (text, size) => {
      bound = 'low';
      const wide = (longestWord(text) * size) / 15;
      bound = 'high';
      return wide;
    },
    measure: proseWidth(),
    display: displaySize(),
  };
  return certainHeight(block, width, measure, markup);
}

export function fitBlock(block: Block, markup: string, frame: { w: number; h: number }): Fit {
  const type = str(block.type);
  let needed = Number.POSITIVE_INFINITY;
  for (const zoom of SPARSE_TYPES.has(type) ? SPARSE_STEPS : ZOOM_STEPS) {
    const upper = measure(block, markup, frame.w, zoom, 'high');
    needed = upper.height;
    // Set larger than asked only with room to spare: rounding at a zoom adds up.
    // The certain count can pass the estimate (a table's squeezed columns).
    if (
      needed <= frame.h - (zoom > 1 ? SPARE : 0) &&
      !upper.split &&
      certain(block, markup, frame.w / zoom) * zoom <= frame.h
    ) {
      return { zoom, fits: true, tight: false, least: 0, needed };
    }
  }
  // Nothing has checked the estimates for this combination: say so, refuse nothing.
  if (!measuredNesting(block)) {
    return { zoom: 1, fits: true, tight: true, unmeasured: true, least: 0, needed };
  }
  // Refused only on what is certainly drawn, counted apart from the estimate
  // above: or on a word, value or column the narrowest glyphs cannot narrow.
  const impossible = !Number.isFinite(measure(block, markup, frame.w, 1, 'low').height);
  const least = impossible ? Number.POSITIVE_INFINITY : Math.floor(certain(block, markup, frame.w));
  const fits = least <= frame.h + DRAWN_PLAY;
  const reference = measure(block, markup, frame.w, 1, 'usual');
  const most = Math.max(needed, least);
  const usual = reference.unreferenced
    ? undefined
    : usualHeight(type, reference.height, least, most);
  return {
    zoom: 1,
    fits,
    tight: fits,
    least,
    needed: most,
    ...(usual === undefined ? {} : { usual }),
  };
}

/** The layout the estimate measured, as rules for the fixed stage. */
export function columnRules(block: Block, width: number, fit: Fit): Rule[] {
  return layoutRules(block, width / fit.zoom);
}

export function fitFinding(
  type: string,
  frame: { w: number; h: number },
  fit: Fit,
): { severity: 'error' | 'warning'; rule: string; message: string } | undefined {
  if (fit.fits && !fit.tight) return undefined;
  const high = Math.round(frame.h);
  const split =
    'To split: copy the slide and divide its items between the two, or shorten the text';
  if (fit.tight && (fit.usual ?? 0) > frame.h) {
    const over = (fit.usual as number) - frame.h;
    const how = Number.isFinite(over)
      ? `by about ${Math.ceil(over)} of its ${high} units of height`
      : `or scroll sideways in its ${Math.round(frame.w)} units of width`;
    return {
      severity: 'warning',
      rule: 'deck/block-likely-cut',
      message: `the "${type}" block will likely be cut off ${how} with the fonts of common systems. ${split}`,
    };
  }
  if (fit.tight) {
    // The upper estimate is loose, so no amount cut off is claimed from it.
    const over = Math.ceil(fit.needed - frame.h);
    if (fit.unmeasured) {
      return {
        severity: 'warning',
        rule: 'deck/block-tight',
        message: `the "${type}" block combines blocks in a way whose height is not measured, so part of it may be cut off below its frame of ${high} units of height. Look at the slide. ${split}`,
      };
    }
    const cut = !Number.isFinite(over)
      ? 'part of it may be cut or scroll sideways, or a long word may break'
      : over > 0
        ? 'part of it may be cut off below the frame'
        : 'a long word may break';
    return {
      severity: 'warning',
      rule: 'deck/block-tight',
      message: `the "${type}" block may be tight in its frame of ${high} units of height: ${cut}. Look at the slide. ${split}`,
    };
  }
  const why = Number.isFinite(fit.least)
    ? `it needs at least ${fit.least} of ${high} units of height. ${split}`
    : `it is too wide for ${Math.round(frame.w)} units of width: a column, word or value cannot be made narrower. Use fewer columns, a full-width slot, or shorter headings and values`;
  return {
    severity: 'error',
    rule: 'deck/block-overflow',
    message: `the "${type}" block does not fit its frame at a readable size: ${why}`,
  };
}
