/** One argument as the shell of this platform reads it back. */
export function quote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)) return value;
  // Windows programs read backslashes literally except ahead of a quote, so
  // those there, the closing one included, are doubled.
  return process.platform === 'win32'
    ? `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/\\+$/u, '$&$&')}"`
    : `'${value.replace(/'/gu, `'\\''`)}'`;
}
