/**
 * A page diagram without a drawing lists its ids and says why it is a list.
 * An audience needs neither: a slide names each component by its label.
 */

import type { Chrome } from '../../render/chrome-strings.js';

const NODE = /<span class="ak-flow-name">([^<]*)<\/span><code>([^<]*)<\/code>/gu;

/** `chrome` is the deck's: the fallback wrote these words in that language. */
export function slideDiagram(markup: string, chrome: Chrome): string {
  if (!markup.includes('data-ak-diagram-fallback')) return markup;
  const names = new Map([...markup.matchAll(NODE)].map((m) => [m[2] ?? '', m[1] ?? '']));
  const named = (id: string): string => names.get(id) ?? id;
  // The three are fixed chrome words, with nothing a pattern reads as syntax.
  const note = chrome(
    'Rendered as a structured fallback because no diagram adapter is configured.',
  );
  const to = chrome('to');
  const thenTo = chrome('then to {label}', { label: '' });
  return markup
    .replace(`<p class="ak-caption">${note}</p>`, '')
    .replace(NODE, '<span class="ak-flow-name">$1</span>')
    .replace(
      new RegExp(`(<li>|</span><span class="ak-sr">${to}</span>)<code>([^<]*)</code>`, 'gu'),
      (_all, before: string, id: string) =>
        `${before}<span class="ak-flow-name">${named(id)}</span>`,
    )
    .replace(
      new RegExp(`(<span class="ak-sr">${thenTo})([^<]*)(</span>)`, 'gu'),
      (_all, open: string, id: string, close: string) => `${open}${named(id)}${close}`,
    );
}
