/**
 * Whether spec text names a key at its top level, read without parsing: for
 * files too large to parse in a listing.
 */

const atLineStart = (key: string) => new RegExp(`^["']?${key}["']?\\s*:`, 'mu');

/** For JSON: a key of the outermost object, never one in a string or deeper. */
function inJson(text: string, key: string): boolean {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
      if (depth === 1 && end - index - 1 === key.length && text.startsWith(key, index + 1)) {
        let after = end + 1;
        while (/\s/u.test(text[after] ?? '')) after += 1;
        if (text[after] === ':') return true;
      }
      index = end;
    }
  }
  return false;
}

export function namesAtTop(text: string, key: 'version' | 'blocks'): boolean {
  return text.trimStart().startsWith('{') ? inJson(text, key) : atLineStart(key).test(text);
}
