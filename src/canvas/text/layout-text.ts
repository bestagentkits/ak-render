/**
 * Sets a styled text in a box: lines, positioned fragments, caret stops,
 * overflow and what could not be set faithfully. Pure and deterministic; it
 * reads no system font, clock or locale. Text is laid out left to right.
 */
import { isSafeHref, linkSpans } from '../../design/run-links.js';
import { graphemeBoundaries, snapOffset } from '../../graphemes.js';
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

  const baseline = top + above;
  const fragments: TextFragment[] = [];
  const stops: CaretStop[] = [];
  let at = x;
  let inkTop = baseline;
  let inkBottom = baseline;
  let open: { fragment: TextFragment; segment: Segment } | undefined;
  members.forEach((c, i) => {
    stops.push({ offset: c.start, x: round(at) });
    const advance = advances[i] as number;
    const shaped = i === hyphenAt ? '-' : c.gap ? '' : c.shaped;
    if (c.kind !== 'newline') {
      const own = c.kind === 'tab' || c.missing || c.gap === true;
      const href = linkOf(c.start);
      if (!open || own || open.segment !== c.segment || open.fragment.href !== href) {
        const fragment: TextFragment = {
          start: c.start,
          end: c.end,
          x: round(at),
          width: 0,
          shaped: '',
          style: c.segment.style,
          ...(c.missing ? { missing: true as const } : {}),
          ...(c.kind === 'tab' ? { tab: true as const } : {}),
          ...(c.gap ? { gap: true as const } : {}),
          ...(href === undefined ? {} : { href }),
        };
        fragments.push(fragment);
        open = { fragment, segment: c.segment };
      }
      open.fragment.end = c.end;
      open.fragment.width = round(open.fragment.width + advance);
      open.fragment.shaped += shaped;
      // The next fragment gets its own x after a tab, a gap, a missing glyph or a stretched space.
      if (own || stretched.has(i)) open = undefined;
    }
    if (shaped !== '') {
      const { face, style } = c.segment;
      const scale = style.fontSize / face.unitsPerEm;
      const ink = face.ink(style.fontWeight);
      const mark = MARK_HEIGHT * style.fontSize;
      inkTop = Math.min(inkTop, baseline - ink.top * scale - c.stacked.above * mark);
      inkBottom = Math.max(inkBottom, baseline + ink.bottom * scale + c.stacked.below * mark);
    }
    at += advance;
  });

  const first = members[0];
  const last = members.at(-1);
  const start = first?.start ?? empty.offset;
  const end = last?.end ?? empty.offset;
  const contentEnd = last?.kind === 'newline' ? last.start : end;
  if (last?.kind !== 'newline') stops.push({ offset: end, x: round(at) });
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
  const spans = breakLines(clusters, boxWidth);
  const place = (within: number | undefined): Placed[] => {
    let top = 0;
    return spans.map((span) => {
      const first = span.from === span.to ? undefined : clusters[span.from];
      const origin = first ? { segment: first.segment, offset: first.start } : emptyAt(span.from);
      const next = placeLine(clusters, span, top, origin, align, within, linkOf);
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
