/**
 * Sets a styled text in a box: lines, positioned fragments, caret stops,
 * overflow and what could not be set faithfully. Pure and deterministic; it
 * reads no system font, clock or locale. Lines that hold right-to-left letters
 * are ordered by the bidirectional algorithm.
 */
import { isSafeHref, linkSpans } from '../../design/run-links.js';
import { graphemeBoundaries, snapOffset } from '../../graphemes.js';
import { paragraphLevels, visualOrder } from './bidi.js';
import { RTL } from './characters.js';
import { type Cluster, shapeClusters } from './clusters.js';
import { createCollector } from './diagnostics.js';
import { breakLines, type LineSpan } from './line-breaking.js';
import { createStyles, type Segment } from './style.js';
import type {
  CaretStop,
  LayoutText,
  TextBlock,
  TextDiagnostic,
  TextFragment,
  TextLayout,
  TextLine,
} from './types.js';

/** Longest text that is set; the design format stores no longer string. */
export const MAX_LAYOUT_TEXT = 100_000;

/** Room one uncomposed mark may add to a stack, in ems. */
const MARK_HEIGHT = 0.3;

const round = (n: number): number => Math.round(n * 10_000) / 10_000;

/** Ascent and descent of the line box one style asks for, CSS half leading. */
function extent({ face, style }: Segment): { above: number; below: number } {
  const scale = style.fontSize / face.unitsPerEm;
  const ascent = face.ascender * scale;
  const descent = face.descender * scale;
  const half = (style.fontSize * style.lineHeight - ascent - descent) / 2;
  return { above: ascent + half, below: descent + half };
}

interface Placed {
  line: TextLine;
  inkTop: number;
  inkBottom: number;
}

function placeLine(
  clusters: readonly Cluster[],
  span: LineSpan,
  top: number,
  empty: { segment: Segment; offset: number },
  align: NonNullable<TextBlock['align']>,
  boxWidth: number | undefined,
  linkOf: (offset: number) => string | undefined,
  bidi: Bidi | undefined,
): Placed {
  const members = clusters.slice(span.from, span.to);
  const styled = members.length ? members.map((c) => c.segment) : [empty.segment];
  let above = -Infinity;
  let below = -Infinity;
  for (const segment of new Set(styled)) {
    const e = extent(segment);
    above = Math.max(above, e.above);
    below = Math.max(below, e.below);
  }

  let solidEnd = members.length;
  while (solidEnd > 0) {
    const kind = (members[solidEnd - 1] as Cluster).kind;
    if (kind !== 'space' && kind !== 'tab' && kind !== 'newline') break;
    solidEnd -= 1;
  }
  const hyphenAt = span.hyphen ? members.length - 1 : -1;
  const hyphenOf = (c: Cluster): number => {
    const { face, style } = c.segment;
    const units = face.advance(0x2d, style.fontWeight) ?? face.unitsPerEm / 3;
    return (units * style.fontSize) / face.unitsPerEm + style.letterSpacing;
  };
  const advances = members.map((c, i) => (i === hyphenAt ? hyphenOf(c) : c.advance));
  let width = 0;
  for (let i = 0; i < solidEnd; i += 1) width += advances[i] as number;

  const stretched = new Set<number>();
  if (align === 'justify' && span.breakKind === 'wrap' && boxWidth !== undefined) {
    for (let i = 0; i < solidEnd; i += 1)
      if ((members[i] as Cluster).source === ' ') stretched.add(i);
    const extra = stretched.size ? (boxWidth - width) / stretched.size : 0;
    if (extra > 0) {
      for (const i of stretched) advances[i] = (advances[i] as number) + extra;
      width = boxWidth;
    } else stretched.clear();
  }
  const room = (boxWidth ?? width) - width;
  const x = align === 'center' ? room / 2 : align === 'right' ? room : 0;
  const base = bidi?.bases[span.from] ?? 0;
  // The spaces that end a right-to-left line hang past its left edge.
  const hanging = base ? advances.slice(solidEnd).reduce((sum, a) => sum + a, 0) : 0;

  // Without right-to-left letters the order is the text's own.
  const levels = members.map((_, i) => bidi?.levels[span.from + i] ?? 0);
  if (bidi) {
    // Spaces that end a line, and tabs with what precedes them, follow the paragraph.
    let trailing = true;
    for (let i = members.length - 1; i >= 0; i -= 1) {
      const { kind } = members[i] as Cluster;
      if (kind === 'tab' || kind === 'newline') trailing = true;
      else if (kind !== 'space' && kind !== 'hidden') trailing = false;
      if (trailing) levels[i] = base;
    }
  }
  const order = bidi ? visualOrder(levels) : members.map((_, i) => i);

  const baseline = top + above;
  const fragments: TextFragment[] = [];
  const stops: CaretStop[] = [];
  let at = x - hanging;
  let inkTop = baseline;
  let inkBottom = baseline;
  let open: { fragment: TextFragment; segment: Segment; level: number } | undefined;
  order.forEach((i) => {
    const c = members[i] as Cluster;
    const level = levels[i] as number;
    const rtl = level % 2 === 1;
    const advance = advances[i] as number;
    // A right-to-left letter is passed on its way leftward: the caret before it is on its right.
    stops[i] = {
      offset: c.start,
      x: round(rtl ? at + advance : at),
      ...(bidi ? { end: round(rtl ? at : at + advance) } : {}),
    };
    const shaped = i === hyphenAt ? '-' : c.gap ? '' : c.shaped;
    if (c.kind !== 'newline') {
      // Right-to-left letters no face has stay together, for one font to shape.
      const own =
        c.kind === 'tab' || c.gap === true || (c.missing && !rtl) || (rtl && stretched.has(i));
      const href = linkOf(c.start);
      if (
        !open ||
        own ||
        open.segment !== c.segment ||
        open.level !== level ||
        open.fragment.missing !== (c.missing || undefined) ||
        open.fragment.href !== href
      ) {
        const fragment: TextFragment = {
          start: c.start,
          end: c.end,
          x: round(at),
          width: 0,
          shaped: '',
          style: c.segment.style,
          ...(rtl ? { rtl: true as const } : {}),
          ...(c.missing ? { missing: true as const } : {}),
          ...(c.kind === 'tab' ? { tab: true as const } : {}),
          ...(c.gap ? { gap: true as const } : {}),
          ...(href === undefined ? {} : { href }),
        };
        fragments.push(fragment);
        open = { fragment, segment: c.segment, level };
      }
      const { fragment } = open;
      fragment.start = Math.min(fragment.start, c.start);
      fragment.end = Math.max(fragment.end, c.end);
      fragment.width = round(fragment.width + advance);
      // A string is drawn in the order it is stored, whichever way it is passed.
      fragment.shaped = rtl ? shaped + fragment.shaped : fragment.shaped + shaped;
      // The next fragment gets its own x after a tab, a gap, a missing glyph or a stretched space.
      if (own || stretched.has(i)) open = undefined;
    }
    if (shaped !== '') {
      const { face, style } = c.segment;
      const scale = style.fontSize / face.unitsPerEm;
      const ink = face.ink(style.fontWeight);
      const mark = MARK_HEIGHT * style.fontSize;
      const rise = ink.top * scale + c.stacked.above * mark;
      const fall = ink.bottom * scale + c.stacked.below * mark;
      inkTop = Math.min(inkTop, baseline - rise);
      inkBottom = Math.max(inkBottom, baseline + fall);
      // Keep the run's own reach. Its baseline may still move with vertical alignment.
      const run = fragments.at(-1);
      if (run && c.kind !== 'newline') {
        run.ink ??= { above: 0, below: 0 };
        run.ink.above = Math.max(run.ink.above, rise);
        run.ink.below = Math.max(run.ink.below, fall);
      }
    }
    at += advance;
  });

  const first = members[0];
  const last = members.at(-1);
  const start = first?.start ?? empty.offset;
  const end = last?.end ?? empty.offset;
  const contentEnd = last?.kind === 'newline' ? last.start : end;
  if (last?.kind !== 'newline') {
    // After the last letter in the text, wherever on the line it ended up.
    const after = bidi ? stops.at(-1)?.end : undefined;
    stops.push({ offset: end, x: after ?? round(at) });
  }
  return {
    inkTop,
    inkBottom,
    line: {
      start,
      end,
      contentEnd,
      x: round(x),
      top: round(top),
      height: round(above + below),
      baseline: round(baseline),
      width: round(width),
      fragments,
      stops,
      breakKind: span.breakKind,
    },
  };
}

interface Bidi {
  /** Of each cluster: its embedding level and its paragraph's. */
  levels: number[];
  bases: number[];
}

function bidiOf(clusters: readonly Cluster[]): Bidi {
  const out: Bidi = { levels: [], bases: [] };
  let from = 0;
  clusters.forEach((cluster, i) => {
    if (cluster.kind !== 'newline' && i + 1 < clusters.length) return;
    const paragraph = clusters.slice(from, i + 1);
    const { base, levels } = paragraphLevels(paragraph.map((c) => c.source));
    out.levels.push(...levels);
    out.bases.push(...paragraph.map(() => base));
    from = i + 1;
  });
  return out;
}

function shiftDown(line: TextLine, by: number): TextLine {
  return { ...line, top: round(line.top + by), baseline: round(line.baseline + by) };
}

/** The link at an offset, from a design's runs. Unsafe targets are reported and left out. */
function linkLookup(runs: TextBlock['runs'], report: ReturnType<typeof createCollector>) {
  const spans = linkSpans(runs ?? []).filter((span) => {
    const safe = isSafeHref(span.href);
    if (!safe)
      report.add('unsafe-link', 'a link target is not safe to follow', span.start, span.end);
    return safe;
  });
  return (offset: number): string | undefined => {
    let low = 0;
    let high = spans.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((spans[mid]?.end ?? 0) <= offset) low = mid + 1;
      else high = mid;
    }
    const span = spans[low];
    return span && span.start <= offset ? span.href : undefined;
  };
}

export const layoutText: LayoutText = (block, box, fonts): TextLayout => {
  const report = createCollector();
  let text = block.text;
  if (text.length > MAX_LAYOUT_TEXT) {
    const cut = snapOffset(
      graphemeBoundaries(text.slice(0, MAX_LAYOUT_TEXT + 16)),
      MAX_LAYOUT_TEXT,
    );
    report.add(
      'text-too-long',
      `only the first ${MAX_LAYOUT_TEXT} characters are set`,
      cut,
      text.length,
    );
    text = text.slice(0, cut);
  }
  const runs = block.runs ?? [];
  const styles = createStyles({ ...block, text }, fonts, report);
  const starts = new Set(runs.flatMap((r) => [r.start, r.end]));
  const clusters = shapeClusters(text, styles, report, starts);
  const boxWidth = box.width !== undefined && Number.isFinite(box.width) ? box.width : undefined;
  const boxHeight = Number.isFinite(box.height) ? box.height : undefined;
  const align = block.align ?? 'left';

  // A caret on an empty line takes the style that typing there would use.
  const emptyAt = (index: number) => {
    const previous = clusters[index - 1];
    return {
      segment: previous?.segment ?? styles.at(text.length),
      offset: previous?.end ?? 0,
    };
  };
  const linkOf = linkLookup(runs, report);
  const bidi = RTL.test(text) ? bidiOf(clusters) : undefined;
  const spans = breakLines(clusters, boxWidth);
  const place = (within: number | undefined): Placed[] => {
    let top = 0;
    return spans.map((span) => {
      const first = span.from === span.to ? undefined : clusters[span.from];
      const origin = first ? { segment: first.segment, offset: first.start } : emptyAt(span.from);
      const next = placeLine(clusters, span, top, origin, align, within, linkOf, bidi);
      top += next.line.height;
      return next;
    });
  };
  let placed = place(boxWidth);
  const width = placed.reduce((max, p) => Math.max(max, p.line.width), 0);
  // Without a box the lines align within the widest one, which a hugging box is as wide as.
  if (boxWidth === undefined && placed.length > 1 && (align === 'center' || align === 'right'))
    placed = place(width);

  const height = round(placed.reduce((sum, p) => sum + p.line.height, 0));
  const slack = boxHeight === undefined ? 0 : boxHeight - height;
  const shift =
    block.verticalAlign === 'middle' ? slack / 2 : block.verticalAlign === 'bottom' ? slack : 0;
  const lines = placed.map((p) => (shift ? shiftDown(p.line, shift) : p.line));
  const overflow = {
    x: boxWidth !== undefined && width > boxWidth + 0.001,
    y: boxHeight !== undefined && height > boxHeight + 0.001,
  };
  if (overflow.x || overflow.y)
    report.add('overflow', 'the text does not fit its box', 0, text.length);
  const diagnostics: TextDiagnostic[] = report.list();
  const missing: TextLayout['missing'] = [];
  for (const c of clusters) {
    if (!c.missing) continue;
    const previous = missing.at(-1);
    if (previous && previous.end === c.start) {
      previous.end = c.end;
      previous.text += c.source;
    } else missing.push({ start: c.start, end: c.end, text: c.source });
  }
  return {
    lines,
    width,
    height,
    ink: {
      top: round(placed.reduce((min, p) => Math.min(min, p.inkTop), 0) + shift),
      bottom: round(placed.reduce((max, p) => Math.max(max, p.inkBottom), 0) + shift),
    },
    overflow,
    missing,
    substitutions: styles.substitutions,
    diagnostics,
  };
};
