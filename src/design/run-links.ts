/**
 * A text run carries styling and may carry a link. The two are locked, compared
 * and reset separately, so these split a run list into them and join it again.
 */
import { graphemeBoundaries, snapOffset } from '../graphemes.js';
import { canonicalStringify, type JsonValue } from '../json.js';
import { CONTROL_CHARACTER, DEFAULT_URL_SCHEMES, isRelativeReference } from '../spec/url-policy.js';
import { DESIGN_LIMITS } from './limits.js';
import type { TextRun } from './types.js';

/**
 * The link policy of Page Spec marks, and stricter where a browser reads a
 * string differently from how it looks: no surrounding space and no backslash.
 */
export function isSafeHref(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > DESIGN_LIMITS.hrefLength) return false;
  if (value !== value.trim() || value.includes('\\') || CONTROL_CHARACTER.test(value)) return false;
  if (isRelativeReference(value)) return true;
  try {
    const scheme = new URL(value).protocol.slice(0, -1);
    return (DEFAULT_URL_SCHEMES as readonly string[]).includes(scheme);
  } catch {
    return false;
  }
}

export interface LinkSpan {
  start: number;
  end: number;
  href: string;
}

/** Everything about a run but where it is: neighbours that agree on it are one. */
const kind = ({ start: _start, end: _end, ...rest }: object & { start: number; end: number }) =>
  canonicalStringify(rest as unknown as JsonValue);

function coalesce<T extends { start: number; end: number }>(spans: readonly T[]): T[] {
  const out: T[] = [];
  for (const span of spans) {
    const last = out.at(-1);
    if (last && last.end === span.start && kind(last) === kind(span)) last.end = span.end;
    else out.push({ ...span });
  }
  return out;
}

/**
 * Runs as they show: a character has the style and link of its first code unit,
 * so an edge inside one moves to its end. A lock compares these.
 */
export function wholeRuns(text: string, runs: readonly TextRun[]): TextRun[] {
  if (runs.length === 0) return [];
  const bounds = graphemeBoundaries(text);
  const edge = (at: number) => snapOffset(bounds, at, true);
  return runs
    .map((run) => ({ ...run, start: edge(run.start), end: edge(run.end) }))
    .filter((run) => run.start < run.end);
}

/** Which text links where, however the runs are split. */
export function linkSpans(runs: readonly TextRun[] = []): LinkSpan[] {
  return coalesce(
    runs.flatMap(({ start, end, href }) => (href === undefined ? [] : [{ start, end, href }])),
  );
}

/** The styling alone; undefined when there is none. */
export function styleRuns(runs: readonly TextRun[] = []): TextRun[] | undefined {
  const styled = runs
    .map(({ href: _href, ...run }) => run)
    // A run that only carried a link says nothing about style.
    .filter((run) => Object.keys(run).length > 3 || Object.keys(run.textStyle).length > 0);
  return styled.length > 0 ? coalesce(styled) : undefined;
}

/** Runs with the styling of one list and the links of another, cut to `length`. */
export function joinRuns(
  styles: readonly TextRun[] = [],
  links: readonly LinkSpan[],
  length: number,
): TextRun[] {
  const points = [...styles, ...links].flatMap(({ start, end }) => [start, end]);
  const sorted = [...new Set(points.map((point) => Math.min(point, length)))].sort((a, b) => a - b);
  const runs: TextRun[] = [];
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const start = sorted[i] as number;
    const end = sorted[i + 1] as number;
    const covers = (span: { start: number; end: number }) => span.start <= start && end <= span.end;
    const style = styles.find(covers);
    const link = links.find(covers);
    if (style || link)
      runs.push({
        ...(style ?? { textStyle: {} }),
        start,
        end,
        ...(link && { href: link.href }),
      });
  }
  return coalesce(runs);
}
