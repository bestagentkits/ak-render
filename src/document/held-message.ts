/** What to say of a path only a deleted document's history still holds. */

import { quote, shellNote } from '../shell-quote.js';

/**
 * With `root`, the commands run from any folder; without it, where no local
 * path may be named, they run in the documents folder. No command carries the
 * person's consent: `restore` asks for it.
 */
export function heldMessage(path: string, revision: string | undefined, root?: string): string {
  const at = root === undefined ? '' : ` --root ${quote(root)}`;
  const file = quote(path);
  const history = `\`ak-render docs history ${file}${at}\``;
  const note = shellNote(`ak-render ${file}${at}`);
  const restore =
    revision === undefined
      ? ''
      : `, then \`ak-render docs restore ${file} ${revision}${at}\`, which asks the person before it writes`;
  return `${path} is not there, but the history of the deleted file still holds the name. Choose another file name, or bring that file back${root === undefined ? ' with these, in the documents folder' : ''}${note}: ${history}${restore}`;
}
