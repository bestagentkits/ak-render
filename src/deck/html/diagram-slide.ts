/**
 * A page diagram without a drawing lists its ids and says why it is a list.
 * An audience needs neither: a slide names each component by its label.
 */

const NOTE =
  '<p class="ak-caption">Rendered as a structured fallback because no diagram adapter is configured.</p>';
const NODE = /<span class="ak-flow-name">([^<]*)<\/span><code>([^<]*)<\/code>/gu;

export function slideDiagram(markup: string): string {
  if (!markup.includes('data-ak-diagram-fallback')) return markup;
  const names = new Map([...markup.matchAll(NODE)].map((m) => [m[2] ?? '', m[1] ?? '']));
  const named = (id: string): string => names.get(id) ?? id;
  return markup
    .replace(NOTE, '')
    .replace(NODE, '<span class="ak-flow-name">$1</span>')
    .replace(
      /(<li>|<\/span><span class="ak-sr">to<\/span>)<code>([^<]*)<\/code>/gu,
      (_all, before: string, id: string) =>
        `${before}<span class="ak-flow-name">${named(id)}</span>`,
    )
    .replace(
      /(<span class="ak-sr">then to )([^<]*)(<\/span>)/gu,
      (_all, open: string, id: string, close: string) => `${open}${named(id)}${close}`,
    );
}
