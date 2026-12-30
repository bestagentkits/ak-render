/**
 * How a language groups digits and marks decimals.
 *
 * A fixed table, never `Intl` or the host locale, so a document writes its
 * numbers the same way on every machine. English and every language not listed
 * keep a comma for thousands and a point for decimals.
 */

export interface NumberMarks {
  group: string;
  decimal: string;
  /** Set for a language that also writes dates, dong and yes/no its own way. */
  language?: 'vi';
}

export const ENGLISH_MARKS: NumberMarks = { group: ',', decimal: '.' };

const POINT_COMMA: NumberMarks = { group: '.', decimal: ',' };
/** A no-break space, so a figure never wraps inside itself. */
const SPACE_COMMA: NumberMarks = { group: '\u00a0', decimal: ',' };
const APOSTROPHE_POINT: NumberMarks = { group: '\u2019', decimal: '.' };

const VIETNAMESE: NumberMarks = { ...POINT_COMMA, language: 'vi' };

const byLanguage = (marks: NumberMarks, languages: string): [string, NumberMarks][] =>
  languages.split(' ').map((language) => [language, marks]);

const LANGUAGES: ReadonlyMap<string, NumberMarks> = new Map([
  ...byLanguage(POINT_COMMA, 'az bs ca da de el es eu gl hr id is it mk nl pt ro sl sr tr'),
  ...byLanguage(VIETNAMESE, 'vi'),
  ...byLanguage(SPACE_COMMA, 'be bg cs et fi fr hu kk lt lv nb nn no pl ru sk sv uk'),
]);

/** Where a country writes its language's numbers differently. */
const REGIONS: ReadonlyMap<string, NumberMarks> = new Map([
  // Latin American Spanish, as CLDR has it; regions not listed write `1.480,5`.
  ...byLanguage(
    ENGLISH_MARKS,
    'es-419 es-br es-bz es-cu es-do es-gt es-hn es-mx es-ni es-pa es-pe es-pr es-sv es-us',
  ),
  ...byLanguage(SPACE_COMMA, 'es-cr'),
  ...byLanguage(APOSTROPHE_POINT, 'de-ch de-li it-ch'),
  ...byLanguage(SPACE_COMMA, 'de-at pt-pt'),
]);

/** The marks for a BCP 47 language tag such as `vi` or `de-CH`. */
export function numberMarks(lang: string | undefined): NumberMarks {
  const [language = '', ...rest] = (lang ?? '').toLowerCase().split(/[-_]/u);
  // A region is two letters, or three digits such as `419` for Latin America.
  const region = rest.find((part) => /^(?:[a-z]{2}|\d{3})$/u.test(part));
  return (
    (region === undefined ? undefined : REGIONS.get(`${language}-${region}`)) ??
    LANGUAGES.get(language) ??
    ENGLISH_MARKS
  );
}

/**
 * Write a number spelled the English way with other marks. Takes the figure
 * alone: a unit or any other word would have its punctuation changed too.
 */
export function withMarks(figure: string, marks: NumberMarks = ENGLISH_MARKS): string {
  return figure.replace(/[,.]/gu, (mark) => (mark === ',' ? marks.group : marks.decimal));
}

/**
 * The same text with its figures spelled the English way, for reading a number
 * an author wrote in the document language.
 */
export function toEnglishMarks(text: string, marks: NumberMarks): string {
  // A person types a plain space where the compiler writes a no-break one.
  // Nor does a person reach for the curly apostrophe: accept the straight one.
  const group =
    marks.group === '\u00a0'
      ? '[ \\u00a0\\u202f]'
      : marks.group === '\u2019'
        ? "[\\u2019']"
        : `[${marks.group}]`;
  // A leading zero starts a decimal, so `0.125` is never one hundred and twenty-five.
  // A later group such as the `000` of `10 000 000` is not a leading zero.
  // Only a three-digit run can be a later group. In "T4 0 125" the
  // digit before the first space belongs to the category, not the zero.
  const leadingZero = `(?<![\\d.,])(?<!\\d${group}(?=0\\d{2}${group}))0\\d*`;
  return text
    .replace(new RegExp(`(?<=\\d)(?<!${leadingZero})${group}(?=\\d{3}(?!\\d))`, 'gu'), '\u0000')
    .replace(new RegExp(`(?<=\\d)[${marks.decimal}](?=\\d)`, 'gu'), '.')
    .replaceAll('\u0000', ',');
}
