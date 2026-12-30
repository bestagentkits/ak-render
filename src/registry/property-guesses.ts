/**
 * The names authors reach for when a field is called something else, such as
 * `time` on a timeline entry (`when`) or `checked` on a checklist one (`done`).
 *
 * A typo is one letter from the right name; these are not, so the near-name
 * ranking never finds them. Only the names listed here are offered, and only
 * when the object can take the field they stand for.
 */

export const PROPERTY_ALIASES: Readonly<Record<string, readonly string[]>> = {
  time: ['when'],
  date: ['when'],
  description: ['text'],
  body: ['text'],
  content: ['text', 'blocks'],
  title: ['label'],
  name: ['label', 'title'],
  heading: ['title'],
  label: ['title', 'text'],
  checked: ['done'],
  done: ['checked'],
  children: ['blocks'],
};

/** The fields `key` commonly stands for; empty for a name nobody is known to guess. */
export function aliasesOf(key: string): readonly string[] {
  return Object.hasOwn(PROPERTY_ALIASES, key) ? (PROPERTY_ALIASES[key] ?? []) : [];
}

/**
 * The note for a key with no value that follows a string: YAML reads
 * `{ text: Yes, two months free. }` as `text: Yes` and a second key, so the
 * value has to be quoted. Undefined when the object does not look like that.
 */
export function splitValueNote(
  key: string,
  record: Readonly<Record<string, unknown>>,
  quote: (value: string) => string,
): string | undefined {
  if (record[key] !== null) return undefined;
  const keys = Object.keys(record);
  const at = keys.indexOf(key);
  let start = at - 1;
  while (start >= 0 && record[keys[start] as string] === null) start -= 1;
  const field = keys[start];
  if (field === undefined || typeof record[field] !== 'string') return undefined;
  let end = at + 1;
  while (end < keys.length && record[keys[end] as string] === null) end += 1;
  const whole = [record[field] as string, ...keys.slice(start + 1, end)].join(', ');
  return `; a comma inside { } starts a new key, so quote the whole value: ${field}: ${quote(whole)}`;
}
