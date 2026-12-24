/**
 * One argument of a printed command. A POSIX shell has one safe form. Windows
 * has none that both PowerShell and cmd read alike, so a word either would
 * expand is written for PowerShell and the command is labelled as its.
 */

/**
 * What PowerShell (`$`, backtick, curly quotes) or cmd (`%`) does not read
 * literally between double quotes.
 */
const NOT_IN_BOTH = '$`%\\u201c\\u201d\\u201e';
const POWERSHELL_ONLY = new RegExp(`[${NOT_IN_BOTH}]`, 'u');
/** A word written the PowerShell way; prose apostrophes follow a letter. */
const POWERSHELL_WORD = new RegExp(`(?:^|\\s)'(?:[^']|'')*[${NOT_IN_BOTH}](?:[^']|'')*'`, 'u');

export function quote(value: string): string {
  if (process.platform !== 'win32') {
    if (/^[\w@%+=:,./-]+$/u.test(value)) return value;
    return `'${value.replaceAll("'", `'\\''`)}'`;
  }
  // PowerShell reads a comma as a list and a leading @ as a splat.
  // A closing backslash is quoted, as below.
  if (/^[\w+=:./\\-][\w@+=:./\\-]*(?<!\\)$/u.test(value)) return value;
  // It takes curly single quotes for single quotes, so those are doubled too.
  // Windows programs read backslashes literally except ahead of a quote, so
  // those there, the closing one included, are doubled.
  if (POWERSHELL_ONLY.test(value))
    return `'${value.replace(/['\u2018-\u201b]/gu, '$&$&').replace(/\\+$/u, '$&$&')}'`;
  return `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/\\+$/u, '$&$&')}"`;
}

const powershellOnly = (command: string) =>
  process.platform === 'win32' && POWERSHELL_WORD.test(command);

/** To put beside a printed command; empty when any shell reads it as meant. */
export const shellNote = (command: string): string =>
  powershellOnly(command) ? ' (PowerShell only)' : '';

/** The same, beside a command in a JSON answer. */
export const shellField = (command: string): { shell?: 'powershell' } =>
  powershellOnly(command) ? { shell: 'powershell' } : {};
