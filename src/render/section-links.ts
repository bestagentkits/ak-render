/**
 * In-page links to sections, stories and cards. An author writes `#<block id>`;
 * the element that answers to it is a section under its `ak-sec-` prefix or an
 * entry's headline, and no spec should have to know either name.
 */

import type { IrDocument } from '../ir.js';
import { sectionAnchor } from './block-helpers.js';
import { pageIndex } from './page-index.js';

/** The `href` of an anchor element that points into the page. */
const FRAGMENT_LINK = /(<a\b[^<>]*?\shref="#)([^"<>]+)(?=")/gu;

/**
 * Every element id in compiled markup, read inside a tag only: page text that
 * shows HTML keeps its quotes, and must not pass for an element.
 */
export const ELEMENT_ID = /<[A-Za-z][^<>]*?\sid="([^"<>]*)"/gu;

/** The anchors of the sections a link on the compiled page points at, in the spec's order. */
export function linkedSections(ir: IrDocument, page: string): string[] {
  const linked = new Set(Array.from(page.matchAll(FRAGMENT_LINK), (match) => match[2] ?? ''));
  return ir.nodes
    .filter((node) => node.type === 'section')
    .map((node) => sectionAnchor(node.id))
    .filter((anchor) => linked.has(anchor));
}

/**
 * Give a card's heading the id links aim at. Only a linked card gets one, so a
 * page that links to none keeps its markup. The card's own heading is the first
 * one after its opening tag: only its icon comes before it.
 */
function anchorCard(html: string, id: string, anchor: string): string {
  // A node id is letters, digits and hyphens, so it needs no escaping here.
  const card = new RegExp(`<div [^<>]*data-ak-id="${id}"`, 'u').exec(html);
  if (card === null) return html;
  const heading = '<header class="ak-card-title"><h3';
  const at = html.indexOf(heading, card.index);
  if (at === -1) return html;
  const end = at + heading.length;
  return `${html.slice(0, end)} id="${anchor}"${html.slice(end)}`;
}

/**
 * A rewrite of rendered markup that points `#<block id>` links at their
 * targets. A name the page already carries as an element id, such as a
 * reference entry's `ref-1`, keeps its own target.
 */
export function sectionLinker(ir: IrDocument, page: string): (html: string) => string {
  const taken = new Set(Array.from(page.matchAll(ELEMENT_ID), (match) => match[1] ?? ''));
  const linked = new Set(Array.from(page.matchAll(FRAGMENT_LINK), (match) => match[2] ?? ''));
  const targets = new Map<string, string>();
  for (const node of ir.nodes)
    if (node.type === 'section') targets.set(node.id, sectionAnchor(node.id));
  /** Linked cards whose heading has no id yet. */
  const cards: { id: string; anchor: string }[] = [];
  for (const entry of pageIndex(ir).entries) {
    if (entry.type === 'card') {
      // Another element owns the heading's name, so the card cannot take it.
      if (taken.has(entry.anchor)) continue;
      if (linked.has(entry.anchor) || (linked.has(entry.id) && !taken.has(entry.id)))
        cards.push(entry);
    }
    targets.set(entry.id, entry.anchor);
  }
  for (const id of targets.keys()) if (taken.has(id) || !linked.has(id)) targets.delete(id);
  if (targets.size === 0 && cards.length === 0) return (html) => html;
  return (html) =>
    cards.reduce(
      (out, card) => anchorCard(out, card.id, card.anchor),
      html.replace(FRAGMENT_LINK, (whole, head: string, id: string) => {
        const target = targets.get(id);
        return target === undefined ? whole : `${head}${target}`;
      }),
    );
}
