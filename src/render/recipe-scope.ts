/**
 * The shared vocabulary of recipe stylesheets: every rule is scoped by the
 * `data-r-<surface>` attribute the document writes on `<html>`, which lifts it
 * over the base and feature rules it restyles without `!important`.
 */

import type { RuntimeFeature } from '../registry/roster.js';
import type { ThemeRecipeSurface } from '../theme/recipes.js';

export interface RecipeSheet {
  /** Emit only when the page uses this feature; absent means always. */
  feature?: RuntimeFeature;
  css: string;
}

/** The scope every rule of one recipe hangs from. */
export const at = (surface: ThemeRecipeSurface, value: string): string =>
  `html[data-r-${surface}="${value}"]`;

/** `calc()` over the spacing unit, matching the base sheet's rhythm. */
export const unit = (factor: number): string => `calc(var(--ak-space-unit) * ${factor})`;

/** Split a selector list on its top-level commas, leaving `:is(a,b)` whole. */
function selectorList(selectors: string): string[] {
  const list: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selectors.length; index += 1) {
    const char = selectors[index];
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    else if (char === ',' && depth === 0) {
      list.push(selectors.slice(start, index).trim());
      start = index + 1;
    }
  }
  list.push(selectors.slice(start).trim());
  return list;
}

/** Prefix each selector of a rule with the recipe scope. */
export function scoped(scope: string, selectors: string, body: string): string {
  const list = selectorList(selectors)
    .map((selector) => `${scope} ${selector}`)
    .join(',');
  return `${list}{${body}}`;
}
