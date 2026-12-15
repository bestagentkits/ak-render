/**
 * In-page measurement for the editorial rubric's measured rules.
 *
 * `measureEditorial` is serialized by the browser driver and runs inside the
 * audited page, so it is self-contained: no imports, no references to module
 * scope. It only reads layout and computed style.
 */

export interface EditorialProbeOptions {
  /** Compare the h1 with the largest other heading. */
  headings: boolean;
  /** Characters per line of body paragraphs. */
  measure: boolean;
  /** Leading of wrapped text and stranded last lines of headlines. */
  lines: boolean;
  /** List the attribution elements that are rendered. */
  citations: boolean;
  maxElements: number;
}

export interface EditorialProbeLocation {
  nodeId?: string;
  selector: string;
}

export interface EditorialProbeResult {
  h1?: EditorialProbeLocation & { size: number };
  /** The largest rendered heading other than the h1. */
  strongest?: EditorialProbeLocation & { size: number };
  /** Per block: the paragraph with the widest or narrowest measure. */
  measure: (EditorialProbeLocation & { chars: number; lines: number })[];
  /** Wrapped text whose line-height is tight for its role. */
  tight: (EditorialProbeLocation & { ratio: number; heading: boolean })[];
  /** Headlines whose last line is a short remnant of the widest line. */
  stranded: (EditorialProbeLocation & { last: number; widest: number })[];
  /** Rendered attribution elements, keyed so screen, print and no-JS can be compared. */
  citations: (EditorialProbeLocation & { key: string })[];
}

export function measureEditorial(options: EditorialProbeOptions): EditorialProbeResult {
  const result: EditorialProbeResult = { measure: [], tight: [], stranded: [], citations: [] };
  const locate = (element: Element): EditorialProbeLocation => {
    const nodeId = element.closest('[data-ak-id]')?.getAttribute('data-ak-id') ?? undefined;
    const tag = element.tagName.toLowerCase();
    const className =
      typeof element.className === 'string' ? element.className.trim().split(/\s+/u)[0] : '';
    const text = (element.textContent ?? '').replace(/\s+/gu, ' ').trim().slice(0, 40);
    const selector = `${tag}${className === '' || className === undefined ? '' : `.${className}`}${text === '' ? '' : ` "${text}"`}`;
    return nodeId === undefined ? { selector } : { nodeId, selector };
  };
  const rendered = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return false;
    if (box.right + window.scrollX <= 0 || box.bottom + window.scrollY <= 0) return false;
    if (typeof element.checkVisibility === 'function' && !element.checkVisibility()) return false;
    const style = getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none';
  };
  const hiddenFromReaders = (element: Element): boolean =>
    element.closest('.ak-sr,[aria-hidden="true"],[hidden],nav,svg') !== null;
  /** The text lines an element wraps to: left, right and top of each. */
  const lineBoxes = (element: Element): { left: number; right: number }[] => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines: { top: number; bottom: number; left: number; right: number }[] = [];
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width === 0 || rect.height === 0) continue;
      const middle = rect.top + rect.height / 2;
      const line = lines.find((item) => middle >= item.top && middle <= item.bottom);
      if (line === undefined) {
        lines.push({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
      } else {
        line.left = Math.min(line.left, rect.left);
        line.right = Math.max(line.right, rect.right);
      }
    }
    range.detach();
    return lines.sort((a, b) => a.top - b.top);
  };
  const textLength = (element: Element): number =>
    [...(element.textContent ?? '').replace(/\s+/gu, ' ').trim()].length;

  if (options.headings) {
    for (const heading of Array.from(document.querySelectorAll('h1,h2,h3,h4'))) {
      if (hiddenFromReaders(heading) || !rendered(heading)) continue;
      const size = Number.parseFloat(getComputedStyle(heading).fontSize);
      if (Number.isNaN(size)) continue;
      const entry = { ...locate(heading), size: Math.round(size * 10) / 10 };
      if (heading.tagName === 'H1') {
        if (result.h1 === undefined) result.h1 = entry;
      } else if (result.strongest === undefined || size > result.strongest.size) {
        result.strongest = entry;
      }
    }
  }

  if (options.measure) {
    const byBlock = new Map<string, EditorialProbeLocation & { chars: number; lines: number }>();
    const paragraphs = Array.from(document.querySelectorAll('main p')).slice(
      0,
      options.maxElements,
    );
    for (const paragraph of paragraphs) {
      if (hiddenFromReaders(paragraph) || !rendered(paragraph)) continue;
      if (paragraph.closest('table,figure,li,blockquote,pre,[role="tabpanel"]') !== null) continue;
      const length = textLength(paragraph);
      if (length < 160) continue;
      const lines = lineBoxes(paragraph).length;
      if (lines < 3) continue;
      const chars = Math.round(length / lines);
      const entry = { ...locate(paragraph), chars, lines };
      const key = entry.nodeId ?? entry.selector;
      const current = byBlock.get(key);
      // Keep the paragraph furthest from a comfortable 65 characters.
      if (current === undefined || Math.abs(chars - 65) > Math.abs(current.chars - 65)) {
        byBlock.set(key, entry);
      }
    }
    result.measure = [...byBlock.values()];
  }

  if (options.lines) {
    const candidates = Array.from(document.querySelectorAll('main h1,main h2,main h3,main p'));
    for (const element of candidates.slice(0, options.maxElements)) {
      if (hiddenFromReaders(element) || !rendered(element)) continue;
      const style = getComputedStyle(element);
      const size = Number.parseFloat(style.fontSize);
      const leading = Number.parseFloat(style.lineHeight);
      const heading = /^H[1-3]$/u.test(element.tagName);
      // Leading matters for running text; a short label or figure is not prose.
      if (!heading && textLength(element) < 80) continue;
      const lines = lineBoxes(element);
      if (lines.length < 2) continue;
      if (!Number.isNaN(size) && !Number.isNaN(leading) && size > 0) {
        const ratio = Math.round((leading / size) * 100) / 100;
        if (ratio < (heading ? 0.9 : 1.3)) {
          result.tight.push({ ...locate(element), ratio, heading });
        }
      }
      if (!heading) continue;
      const widths = lines.map((line) => line.right - line.left);
      const widest = Math.max(...widths);
      const last = widths[widths.length - 1] ?? widest;
      if (widest > 0 && last < widest * 0.2) {
        result.stranded.push({
          ...locate(element),
          last: Math.round(last),
          widest: Math.round(widest),
        });
      }
    }
  }

  if (options.citations) {
    const counts = new Map<string, number>();
    const sources = document.querySelectorAll(
      '.ak-story-meta,.ak-story-credit,.ak-ref,.ak-digest-item,cite',
    );
    for (const element of Array.from(sources).slice(0, options.maxElements)) {
      if (element.closest('.ak-sr,[aria-hidden="true"]') !== null) continue;
      const location = locate(element);
      const base = `${location.nodeId ?? ''}|${location.selector}`;
      const seen = counts.get(base) ?? 0;
      counts.set(base, seen + 1);
      if (!rendered(element)) continue;
      result.citations.push({ ...location, key: `${base}|${seen}` });
    }
  }

  return result;
}
