/**
 * Will a page widget fit its slide frame? A slide cannot scroll, so the answer
 * is decided at compile time: an estimate of the widget's height at the page's
 * own type size, generous enough that "it fits" is never wrong, and checked
 * against a real browser for every admitted type. A widget is drawn as large as
 * its frame allows, never below the page's own size, and a type without a
 * static form that can be bounded is not admitted at all.
 */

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
const SPARSE_STEPS = [2, 1.75, ...ZOOM_STEPS] as const;

/** One line of the 16 px body text, tall enough for CJK and emoji fallbacks. */
const LINE = 27;
/** One line of code or terminal output at its 16 px minimum. */
const CODE_LINE = 28;
/** Reading measure the page keeps prose to, however wide the frame is. */
const PROSE = 490;
/** `textWidth` is for 15 px text; body text is 16 px and fonts differ. */
const MARGIN = 1.2;
/** The closer allowance of the estimates written from measured card parts. */
const NEAR = 1.1;

const str = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const arr = (value: unknown): Block[] => (Array.isArray(value) ? (value as Block[]) : []);
const obj = (value: unknown): Block =>
  value !== null && typeof value === 'object' ? (value as Block) : {};

/** A cautious advance width in px for body text of about 15 px. */
export function textWidth(text: string, mono = false): number {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x1f000) width += 20;
    else if (code >= 0x2e80) width += 16;
    else if (mono) width += 9;
    else if (/[MWmw@%]/u.test(char)) width += 12.5;
    else if (/[\p{Lu}\d]/u.test(char)) width += 9.6;
    else if (/[iljtfr.,:;'!| ]/u.test(char)) width += 4.6;
    else width += 7.6;
  }
  return width;
}

/** Where a line may break: at spaces, and between East Asian characters. */
const TOKENS =
  /\s+|[\u2e80-\u9fff\uac00-\ud7af\uf900-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\uffef]+/gu;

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
      for (; width > room; width -= room) count += 1;
    }
    used += width;
  }
  return count;
}

/** Wrapped lines of `text` (newlines kept) in `width` px. */
export function lines(text: unknown, width: number, mono = false, margin = MARGIN): number {
  const value = Array.isArray(text) ? text.map((run) => str(obj(run).text)).join('') : str(text);
  if (value === '') return 0;
  const room = Math.max(width, 40) / margin;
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
const prose = (width: number): number => Math.min(width, PROSE);
const columnsFor = (width: number, min: number, most: number): number =>
  Math.max(1, Math.min(most, Math.floor(width / min)));

/** Height of items laid out in equal columns, each row as tall as its tallest. */
function gridHeight(heights: readonly number[], columns: number, gap = 16): number {
  let total = 0;
  for (let i = 0; i < heights.length; i += columns) {
    total += Math.max(...heights.slice(i, i + columns)) + gap;
  }
  return total;
}

const titled = (block: Block, width: number): number =>
  str(block.title) === '' ? 0 : lines(block.title, width * 0.7) * 32 + 16;

const longestWord = (text: string): number =>
  Math.max(0, ...(text.match(TOKENS) ?? []).map((token) => textWidth(token.trim())));

/** A table with automatic column widths, approximated by the square root of each column's text. */
function tableHeight(head: readonly string[], rows: readonly string[][], width: number): number {
  const count = Math.max(head.length, 1);
  const natural = head.map((label, c) =>
    Math.sqrt(Math.max(textWidth(label) * 1.3, ...rows.map((row) => textWidth(str(row[c]))), 40)),
  );
  const whole = natural.reduce((a, b) => a + b, 0);
  const widths = natural.map((n) => (width * n) / whole - 28);
  // More columns than the words in them can be told apart in: never fits.
  if (width / count < 80) return Number.POSITIVE_INFINITY;
  // Nor when the longest words side by side are wider than the frame.
  const narrowest = sum(head, (label, c) =>
    Math.max(longestWord(label) * 1.1, ...rows.map((row) => longestWord(str(row[c])))),
  );
  if (narrowest * MARGIN + count * 28 > width) return Number.POSITIVE_INFINITY;
  const row = (cells: readonly string[]): number =>
    Math.max(1, ...cells.map((cell, c) => lines(cell, widths[c] ?? width))) * LINE + 20;
  return row(head) + 8 + sum(rows, row);
}

type Estimator = (block: Block, width: number) => number;

const callout =
  (base: number): Estimator =>
  (block, width) =>
    base + lines(block.title, prose(width - 80)) * 30 + lines(block.text, prose(width - 80)) * LINE;

function cards(
  items: readonly Block[],
  width: number,
  min: number,
  most: number,
  height: (item: Block, inner: number) => number,
): number {
  const columns = columnsFor(width, min, most);
  const inner = width / columns - 56;
  return gridHeight(
    items.map((item) => height(item, inner)),
    columns,
  );
}

const ESTIMATORS: Record<string, Estimator> = {
  heading: (b, w) => lines(b.text, w * 0.72) * 32 + 4,
  text: (b, w) => lines(b.text, prose(w)) * LINE + 4,
  'rich-text': (b, w) =>
    sum(str(b.text).split(/\n\s*\n/u), (part) => lines(part, prose(w)) * LINE + LINE),
  quote: (b, w) =>
    44 + lines(b.text, prose(w - 64) * 0.9) * 32 + lines(b.cite, prose(w) * 0.8) * LINE,
  code: (b, w) =>
    96 +
    lines(b.text, w - 64, true) * CODE_LINE +
    (str(b.title) === '' ? 0 : 16) +
    (str(b.language) === '' ? 0 : 8),
  badge: (b, w) => lines(b.text, w - 40) * LINE + 8,
  kbd: (b, w) => lines(arr(b.keys).join('    '), w - 40) * 28 + 6,
  icon: (b, w) => lines(b.label, w - 60) * LINE + 8,
  divider: () => 30,
  progress: (b, w) => lines(b.label, (w - 90) * 0.85) * LINE + 56,
  card: (b, w) =>
    80 +
    titled(b, w - 40) +
    lines(b.text, prose(w - 48)) * LINE +
    sum(arr(b.blocks), (child) => blockHeight(child, w - 48) + 16),
  alert: callout(68),
  callout: callout(112),
  stats: (b, w) =>
    titled(b, w) +
    cards(arr(b.items), w, 220, 4, (item, inner) =>
      // The value is set four times the size of body text.
      Math.max(154, 62 + lines(item.label, inner * 0.8) * 22 + lines(item.value, inner / 4) * 74),
    ),
  steps: (b, w) =>
    titled(b, w) +
    sum(
      arr(b.items),
      (item) =>
        26 + Math.max(1, lines(item.title, w - 90)) * LINE + lines(item.text, prose(w - 90)) * LINE,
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
  // Three columns at every slide width, as the stylesheet sets them.
  'card-grid': (b, w) => {
    const inner = (w - 32) / 3 - 50;
    // Narrower than a short word: the columns push each other out of the frame.
    if (inner < 56) return Number.POSITIVE_INFINITY;
    return (
      titled(b, w) +
      rowsHeight(
        arr(b.items).map(
          (item) =>
            50 +
            lines(item.title, inner * 0.92, false, NEAR) * 28 +
            (str(item.text) === '' ? 0 : 8 + body(item.text, inner)),
        ),
        3,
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
  comparison: (b, w) => {
    const column = w >= 640 ? w / 2 - 72 : w - 48;
    const side = (value: Block): number =>
      76 +
      lines(value.label, column) * 28 +
      sum(arr(value.items), (item) => 10 + lines(item, column - 24) * LINE);
    const left = side(obj(b.left));
    const right = side(obj(b.right));
    return titled(b, w) + (w >= 640 ? Math.max(left, right) : left + right);
  },
  // A table: the area and two badge columns keep their width, the note takes the rest.
  'risk-matrix': (b, w) => {
    // Four columns have no room in a narrower frame.
    if (w < 440) return Number.POSITIVE_INFINITY;
    // A narrower table shares the width out by content, so rows are bounded loosely.
    const wide = w >= 700;
    // The table says what it shows in a caption, under the block's own title.
    const caption = 53 + (str(b.title) === '' ? 0 : 16 + lines(b.title, w - 48) * 24);
    return (
      (wide ? 47 : 100) +
      (wide ? caption : titled(b, w)) +
      sum(arr(b.items), (item) =>
        wide
          ? Math.max(54, 27 + Math.max(body(item.area, 110), body(item.note, w - 540)))
          : 36 +
            Math.max(1, lines(item.area, w * 0.16), lines(item.note, Math.min(w - 380, PROSE))) *
              LINE,
      )
    );
  },
  checklist: (b, w) =>
    70 + titled(b, w) + sum(arr(b.items), (item) => 34 + lines(item.text, w - 100) * LINE),
  kpi: (b, w) =>
    titled(b, w) +
    cards(
      arr(b.items),
      w,
      260,
      4,
      (item, inner) =>
        166 +
        lines(item.label, inner) * LINE +
        lines(item.caption, inner) * LINE +
        (Array.isArray(item.series) ? 48 : 0),
    ),
  'key-value': (b, w) =>
    16 +
    titled(b, w) +
    sum(
      arr(b.items),
      (item) =>
        30 + Math.max(lines(item.key, w * 0.35 - 28), lines(item.value, w * 0.65 - 28), 1) * LINE,
    ),
  terminal: (b, w) =>
    90 +
    // A long title wraps in the bar above the lines.
    Math.max(0, lines(b.title, w - 160, true) - 1) * 24 +
    sum(arr(b.lines), (line) => lines(line.text, w - 100, true) * CODE_LINE + 2),
  'file-tree': (b, w) => {
    const items = arr(b.items);
    const folders = new Set<string>();
    for (const item of items) {
      const parts = str(item.path).split('/');
      for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
    }
    return (
      84 +
      titled(b, w) +
      folders.size * 36 +
      sum(
        items,
        (item) =>
          34 + Math.max(0, lines(item.note, w - 260) - 1) * LINE + (str(item.note) === '' ? 0 : 6),
      )
    );
  },
  'diff-summary': (b, w) =>
    96 + titled(b, w) + sum(arr(b.items), (item) => 34 + lines(item.path, w - 350, true) * LINE),
  kanban: (b, w) => {
    const columns = arr(b.columns);
    const cardList = arr(b.cards);
    if (cardList.length === 0 || columns.length === 0) return Number.POSITIVE_INFINITY;
    const inner = Math.max(200, w / columns.length - 60);
    const stacks = columns.map((column) =>
      sum(
        cardList.filter((card) => card.column === column.id),
        (card) =>
          74 +
          lines(card.title, inner) * LINE +
          lines(card.text, inner) * LINE +
          (card.owner === undefined && card.tags === undefined ? 0 : 36),
      ),
    );
    const narrow = w < columns.length * 220;
    return (
      96 + titled(b, w) + (narrow ? stacks.reduce((a, c) => a + c + 64, 0) : Math.max(...stacks))
    );
  },
  roadmap: (b, w) =>
    110 +
    titled(b, w) +
    arr(b.lanes).length * 48 +
    sum(arr(b.items), (item) => 42 + lines(item.title, w * 0.3) * LINE),
  pricing: (b, w) =>
    titled(b, w) +
    cards(
      arr(b.plans),
      w,
      320,
      4,
      (plan, inner) =>
        170 +
        lines(plan.name, inner) * LINE +
        lines(plan.summary, inner) * LINE +
        sum(arr(plan.features), (feature) => 10 + lines(feature, inner - 24) * LINE) +
        (plan.cta === undefined ? 0 : 56),
    ),
  'feature-matrix': (b, w) =>
    96 +
    titled(b, w) +
    sum(arr(b.rows), (row) => 26 + Math.max(1, lines(row.feature, w * 0.35)) * LINE),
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
  // As many columns of 14 rem as fit; empty ones keep their place.
  people: (b, w) => {
    const columns = Math.max(1, Math.floor((w + 16) / 240));
    const inner = (w - 16 * (columns - 1)) / columns - 42;
    return (
      titled(b, w) +
      rowsHeight(
        arr(b.items).map(
          (item) =>
            112 +
            lines(item.name, inner * 0.85, false, NEAR) * 23 +
            (str(item.role) === '' ? 0 : 6 + body(item.role, inner * 0.9)) +
            (str(item.bio) === '' ? 0 : 12 + body(item.bio, inner)) +
            (arr(item.links).length === 0 ? 0 : 8 + arr(item.links).length * 32),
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
        50 +
        Math.max(0, lines(suite.name, w - 220) - 1) * LINE +
        rowsHeight(
          arr(suite.cases).map(
            (test) =>
              49 +
              Math.max(0, lines(test.name, w - 200) - 1) * LINE +
              (str(test.message) === '' ? 0 : 26 + lines(test.message, w - 45, true) * LINE),
          ),
          1,
          6.4,
        ),
    );
    return titled(b, w) + summary + 16 + rowsHeight(suites, 1, 8);
  },
  'api-endpoint': (b, w) => {
    const params = arr(b.params);
    return (
      120 +
      lines(b.path, w - 160, true) * 24 +
      lines(b.summary, w) * LINE +
      (params.length === 0
        ? 0
        : 48 +
          tableHeight(
            ['Name', 'In', 'Type', 'Description'],
            params.map((p) => [str(p.name), str(p.in), str(p.type), str(p.description)]),
            w - 8,
          )) +
      (b.request === undefined ? 0 : 100 + lines(obj(b.request).code, w - 64, true) * 23) +
      sum(
        arr(b.responses),
        (r) =>
          56 +
          lines(r.description, w - 120) * LINE +
          (r.code === undefined ? 0 : 40 + lines(r.code, w - 64, true) * 23),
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
  accordion: (b, w) => titled(b, w) + disclosure(b, w, 84),
  tabs: (b, w) => 16 + titled(b, w) + disclosure(b, w, 46),
  carousel: (b, w) => 40 + disclosure(b, w, 96),
  stack: (b, w) => sum(arr(b.blocks), (child) => blockHeight(child, w) + 24),
  grid: (b, w) => {
    const children = arr(b.blocks);
    const wanted = typeof b.columns === 'number' ? b.columns : 3;
    const columns = Math.min(wanted, columnsFor(w, 240, 12));
    const inner = w / columns - 20;
    return gridHeight(
      children.map((child) => blockHeight(child, inner)),
      columns,
      24,
    );
  },
  split: (b, w) => {
    const children = arr(b.blocks);
    if (w < 700) return sum(children, (child) => blockHeight(child, w) + 24);
    // The narrower side of an uneven split is a third; assume it for both.
    const inner = (b.ratio === undefined || b.ratio === 'even' ? w / 2 : w / 3) - 24;
    return Math.max(0, ...children.map((child) => blockHeight(child, inner)));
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
  const nodes = [
    ...markup.matchAll(
      /<span class="ak-flow-(?:node|name)"[^>]*>(?:<span class="ak-flow-name">)?([^<]*)<\/span>(?:<code>([^<]*)<\/code>)?/gu,
    ),
  ];
  if (nodes.length > 0) {
    const labels = arr(obj(block.spec).connections).map((c) => textWidth(str(c.label)));
    let row = 0;
    // The extra lines of each row, where a name in it wraps.
    const extra = [0];
    for (const [i, node] of nodes.entries()) {
      // A step is its node and the arrow after it, as wide as the arrow's words.
      const name = Math.max(textWidth(node[1] ?? ''), textWidth(node[2] ?? '', true));
      // The arrow takes what is left of the row, and needs at least its words.
      const arrow = i === nodes.length - 1 ? 0 : Math.max(44, (labels[i] ?? 0) * 1.2 + 16);
      // W and M are far wider than the average letter the measure assumes.
      const wideLetters = (node[1]?.match(/[WM]/gu)?.length ?? 0) * 6;
      const natural = name * 1.1 + wideLetters + 38 + arrow;
      // In a narrow frame a node wider than the row is cut off rather than wrapped.
      if (natural > width - 32 && width < 480) return Number.POSITIVE_INFINITY;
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

export interface Fit {
  /** The size to draw at; the smallest one when nothing fits. */
  zoom: number;
  fits: boolean;
  /** Estimated height in slide units at the smallest size. */
  needed: number;
}

/** Estimated height in slide units of `block` drawn at `zoom` in a frame `width` wide. */
export function estimateHeight(block: Block, markup: string, width: number, zoom: number): number {
  return Math.ceil((blockHeight(block, width / zoom, markup) + 4) * zoom);
}

export function fitBlock(block: Block, markup: string, frame: { w: number; h: number }): Fit {
  let needed = Number.POSITIVE_INFINITY;
  for (const zoom of SPARSE_TYPES.has(str(block.type)) ? SPARSE_STEPS : ZOOM_STEPS) {
    needed = estimateHeight(block, markup, frame.w, zoom);
    if (needed <= frame.h) return { zoom, fits: true, needed };
  }
  return { zoom: 1, fits: false, needed };
}
