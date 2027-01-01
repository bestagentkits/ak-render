/**
 * Page outline ("On this page").
 *
 * A long artifact gets a table of contents built from its top-level titled
 * sections. It is derived from the IR alone, so it is deterministic, and it
 * only appears once there is enough structure to navigate: below the threshold
 * an outline is noise.
 */

import type { IrDocument } from '../ir.js';
import { chromeFor } from './chrome-strings.js';
import { escapeAttribute, escapeInlineText } from './escape.js';
import { pageIndex } from './page-index.js';

/** Fewest titled top-level sections that justify an outline. */
export const OUTLINE_MIN_SECTIONS = 3;

export interface OutlineEntry {
  anchor: string;
  title: string;
}

/** The page index's sections, as outline links. */
export function outlineEntries(ir: IrDocument): OutlineEntry[] {
  return pageIndex(ir).sections.map(({ anchor, title }) => ({ anchor, title }));
}

export function hasOutline(ir: IrDocument): boolean {
  return outlineEntries(ir).length >= OUTLINE_MIN_SECTIONS;
}

/** The outline navigation landmark, or an empty string when the page is too short. */
export function renderOutline(ir: IrDocument): string {
  const entries = outlineEntries(ir);
  if (entries.length < OUTLINE_MIN_SECTIONS) return '';
  const items = entries
    .map(
      (entry) =>
        `<li><a href="#${escapeAttribute(entry.anchor)}" data-ak-outline-link>${escapeInlineText(entry.title)}</a></li>`,
    )
    .join('');
  const title = chromeFor(ir.meta.locale)('On this page');
  return `<nav class="ak-toc" aria-label="${title}"><p class="ak-toc-title">${title}</p><ol>${items}</ol></nav>`;
}
