/**
 * Paper is light. With background graphics off a browser drops the dark ground
 * but keeps the light ink, so a page's dark tokens must apply on screen only.
 */

const SYSTEM_DARK = /@media (?=\(prefers-color-scheme: ?dark\)\{)/g;
/** A flat rule that the reader's theme toggle selects. */
const CHOSEN_DARK = /:root\[data-theme="dark"\][^{}]*\{[^{}]*\}/g;

export function screenOnlyDarkScheme(css: string): string {
  const screen = css
    .replace(SYSTEM_DARK, '@media screen and ')
    .replace(CHOSEN_DARK, (rule) => `@media screen{${rule}}`);
  return `${screen}\n@media print{:root,:root[data-theme]{color-scheme:light}}`;
}
