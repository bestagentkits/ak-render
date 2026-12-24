/** What every link in AK may point at, shared so the validators cannot drift apart. */

export const DEFAULT_URL_SCHEMES = ['https', 'http', 'mailto'] as const;

/** C0 and C1 control characters, U+0000–U+001F and U+007F–U+009F. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
export const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/u;

/** A path, query or fragment: no scheme and not protocol-relative. */
export function isRelativeReference(value: string): boolean {
  if (value === '') return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return false;
  return !value.startsWith('//');
}
