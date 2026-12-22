/** No command may replace the file it is reading with its own output. */

import { fstatSync, statSync } from 'node:fs';

/**
 * Whether writing `out` would overwrite `input`: the same file under any
 * spelling, through a symlink or hard link, or redirected to standard input.
 */
export function overwritesInput(out: string, input: string): boolean {
  try {
    const target = statSync(out);
    const source = input === '-' ? fstatSync(0) : statSync(input);
    return source.isFile() && target.dev === source.dev && target.ino === source.ino;
  } catch {
    return false; // No output file yet, or no input to compare with.
  }
}

/** The message for the first output option that names the input, if any. */
export function inputOverwrite(
  input: string,
  outputs: Readonly<Record<string, string | undefined>>,
): string | undefined {
  for (const [flag, out] of Object.entries(outputs)) {
    if (out !== undefined && overwritesInput(out, input)) {
      return `${flag} ${out} is the input file; choose another path`;
    }
  }
  return undefined;
}
