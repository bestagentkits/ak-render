/**
 * In-page links to sections. An author writes `#<section id>`; the section's
 * element carries the `ak-sec-` prefix, which no spec should have to know.
 */

import type { IrDocument } from '../ir.js';
import { sectionAnchor } from './block-helpers.js';

/** The `href` of an anchor element that points into the page. */
const FRAGMENT_LINK = /(<a\b[^<>]*?\shref="#)([^"<>]+)(?=")/gu;

/**
 * Every element id in compiled markup, read inside a tag only: page text that
 * shows HTML keeps its quotes, and must not pass for an element.
 */
export const ELEMENT_ID = /<[A-Za-z][^<>]*?\sid="([^"<>]*)"/gu;

/**
 * A rewrite of rendered markup that points `#<section id>` links at their
 * sections. A name the page already carries as an element id, such as a
 * reference entry's `ref-1`, keeps its own target.
 */
export function sectionLinker(ir: IrDocument, page: string): (html: string) => string {
  const sections = new Set(ir.nodes.filter((node) => node.type === 'section').map((n) => n.id));
  for (const match of page.matchAll(ELEMENT_ID)) sections.delete(match[1] ?? '');
  if (sections.size === 0) return (html) => html;
  return (html) =>
    html.replace(FRAGMENT_LINK, (whole, head: string, id: string) =>
      sections.has(id) ? `${head}${sectionAnchor(id)}` : whole,
    );
}
