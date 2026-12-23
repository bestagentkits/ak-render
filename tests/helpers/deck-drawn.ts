/**
 * What a browser shows of the one widget on a slide: the first thing cut off or
 * broken inside a word, and the height its content takes.
 */

import type { BrowserContext } from '@playwright/test';

export interface Drawn {
  /** What the slide does not show whole; absent when all of it is there. */
  problem?: string;
  /** Height of the widget's own content, in slide units. */
  height: number;
  /** The widget's markup as the slide holds it. */
  markup: string;
}

export async function drawnFit(context: BrowserContext, html: string): Promise<Drawn> {
  const page = await context.newPage();
  await page.emulateMedia({ media: 'print' });
  await page.setContent(html);
  const drawn = await page.evaluate(async (): Promise<Drawn> => {
    await document.fonts.ready;
    const frame = document.querySelector('.ak-obj-block') as HTMLElement;
    if (getComputedStyle(frame).position !== 'absolute') {
      return { problem: 'no stylesheet', height: 0, markup: '' };
    }
    const widget = frame.querySelector('.ak-widget') as HTMLElement;
    const box = frame.getBoundingClientRect();
    const hidden = (element: Element): boolean => {
      for (let at: Element | null = element; at !== null && at !== widget; at = at.parentElement) {
        const style = getComputedStyle(at);
        // Text kept for screen readers only is not part of the drawing.
        if (style.clipPath !== 'none' || style.display === 'none') return true;
      }
      return false;
    };
    const past = (rect: DOMRect): string | undefined =>
      rect.width > 1 && (rect.bottom - box.bottom > 3 || rect.right - box.right > 3)
        ? `${Math.round(rect.right - box.right)}x${Math.round(rect.bottom - box.bottom)}`
        : undefined;
    const find = (): string | undefined => {
      for (const element of widget.querySelectorAll('*')) {
        if (element.closest('svg') !== null && element.tagName !== 'svg') continue;
        if (hidden(element)) continue;
        const name = `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}`;
        const out = past(element.getBoundingClientRect());
        if (out) return `${name} ${out}`;
        const style = getComputedStyle(element);
        if (
          element.tagName !== 'svg' &&
          `${style.overflowX} ${style.overflowY}` !== 'visible visible' &&
          (element.scrollWidth > element.clientWidth + 1 ||
            element.scrollHeight > element.clientHeight + 1)
        ) {
          return `${name} scrolls`;
        }
        const code = element.closest('pre, code') !== null;
        for (const node of element.childNodes) {
          const text = node.textContent ?? '';
          if (node.nodeType !== Node.TEXT_NODE || !text.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            const beyond = past(rect);
            if (beyond) return `text in ${name} ${beyond}`;
          }
          if (code) continue;
          // A Latin word or a number with its unit stays on one line.
          for (const word of text.matchAll(/[\p{Script=Latin}\p{M}\d.,%$€]{2,}/gu)) {
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.bottom / 8)));
            const rects = [...range.getClientRects()];
            const first = rects[0];
            if (first && tops.size > 1 && rects.some((r) => r.top >= first.bottom - 2)) {
              return `"${word[0]}" is broken in ${name}`;
            }
          }
        }
      }
      return undefined;
    };
    const found = find();
    widget.style.setProperty('height', 'max-content', 'important');
    const height = Math.ceil(widget.getBoundingClientRect().height);
    const markup = widget.innerHTML;
    // A flex column squeezes its parts into each other before anything sticks out.
    const problem =
      found ?? (height > box.height + 3 ? `needs ${height} of ${box.height}` : undefined);
    return { height, markup, ...(problem === undefined ? {} : { problem }) };
  });
  await page.close();
  return drawn;
}

/**
 * Every place a slide's text leaves the box it belongs to: a paragraph below
 * its object's frame, or words past the sides of their frame or card.
 */
export async function slideSpills(context: BrowserContext, html: string): Promise<string[]> {
  const page = await context.newPage();
  await page.emulateMedia({ media: 'print' });
  await page.setContent(html);
  const found = await page.evaluate(async (): Promise<string[]> => {
    await document.fonts.ready;
    const spills: string[] = [];
    for (const frame of document.querySelectorAll<HTMLElement>('.ak-obj')) {
      if (getComputedStyle(frame).position !== 'absolute') return ['no stylesheet'];
      const box = frame.getBoundingClientRect();
      const widget = frame.querySelector<HTMLElement>('.ak-widget');
      if (widget) {
        widget.style.setProperty('height', 'max-content', 'important');
        const tall = Math.round(widget.getBoundingClientRect().height - box.height);
        widget.style.removeProperty('height');
        if (tall > 3) spills.push(`${frame.id} widget ${tall} taller`);
      }
      for (const element of frame.querySelectorAll<HTMLElement>('p,li,h2,h3,summary,td,th')) {
        if (element.closest('.ak-sr')) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 1) continue;
        const name = `${frame.id} "${element.textContent?.slice(0, 30)}"`;
        const below = Math.round(rect.bottom - box.bottom);
        if (below > 3) spills.push(`${name} ${below} below`);
        // A list item's own box stands for its card; a paragraph is held by its frame.
        const range = document.createRange();
        range.selectNodeContents(element);
        const held = element.getBoundingClientRect();
        for (const line of range.getClientRects()) {
          const past = Math.round(
            Math.max(line.right - Math.min(box.right, held.right), box.left - line.left),
          );
          if (past > 3) {
            spills.push(`${name} ${past} sideways`);
            break;
          }
        }
        if (element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0) {
          spills.push(`${name} wider than its box by ${element.scrollWidth - element.clientWidth}`);
        }
      }
    }
    return spills;
  });
  await page.close();
  return found;
}
