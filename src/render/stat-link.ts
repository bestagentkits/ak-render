/**
 * A figure that links somewhere, such as the story it comes from. The link is
 * the figure itself, stretched over its cell, and is named by the figure and
 * what it measures. A page with no linked figure carries none of this.
 */

import { escapeAttribute, escapeText, escapeUrl } from './escape.js';

/** Opens a linked figure; its presence turns on the `stat-link` sheet. */
export const STAT_LINK_MARKUP = 'class="ak-stat-link"';

export function linkedFigure(value: string, label: string, href: string): string {
  return `<a ${STAT_LINK_MARKUP} href="${escapeAttribute(escapeUrl(href))}" rel="noreferrer noopener" aria-label="${escapeAttribute(`${value}: ${label}`)}">${escapeText(value)}</a>`;
}

export const STAT_LINK_CSS = [
  `.ak-stats > .ak-stat{position:relative}`,
  `.ak-stat-link{display:inline-flex;align-items:center;min-width:44px;min-height:44px;color:inherit;text-decoration-line:underline;text-decoration-color:var(--ak-color-accent);text-decoration-thickness:2px;text-underline-offset:.16em;overflow-wrap:anywhere}`,
  // The whole cell answers the pointer, and shows the focus the link has.
  `.ak-stat-link::after{content:"";position:absolute;inset:0}`,
  `.ak-stat-link:hover{color:var(--ak-color-accent)}`,
].join('\n');
