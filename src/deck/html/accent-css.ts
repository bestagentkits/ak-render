/** The accent of each inverted slide background in use, in both schemes. */

import { accentOn, INVERTED } from '../accent-ink.js';
import { fromTokens } from '../series-colors.js';
import type { ColorRole } from '../types.js';

export function accentCss(
  theme: { light: Record<string, string>; dark: Record<string, string> },
  slides: readonly ColorRole[],
): string {
  const used = INVERTED.filter((role) => slides.includes(role));
  if (used.length === 0) return '';
  const rules = (tokens: Record<string, string>, root: string): string => {
    const colors = fromTokens(tokens);
    return used
      .map((role) => {
        const ink = accentOn(colors, role);
        // What is written on an accent fill takes the colour behind a text slide.
        const on = role === 'text' ? `;--ak-color-accent-contrast:${colors.text}` : '';
        return `${root} .ak-bg-${role} .ak-stage{--ak-color-accent:${ink};--ak-deck-accent-text:${ink}${on}}`;
      })
      .join('');
  };
  return [
    rules(theme.light, ':root'),
    `@media (prefers-color-scheme:dark){${rules(theme.dark, ':root:not([data-theme="light"])')}}`,
    rules(theme.dark, ':root[data-theme="dark"]'),
  ].join('');
}
