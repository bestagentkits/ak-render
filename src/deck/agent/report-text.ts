/**
 * The text of an HTML block as a browser shows it: character references are
 * decoded and every other character stays. No Markdown is read in it.
 */

import { decodeNamedCharacterReference } from 'decode-named-character-reference';
import { decodeNumericCharacterReference } from 'micromark-util-decode-numeric-character-reference';

const REFERENCE = /&(?:#[xX]([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([A-Za-z][A-Za-z0-9]{0,31}));/gu;

export const decodeText = (text: string): string =>
  text.replace(REFERENCE, (all, hex?: string, decimal?: string, name?: string) => {
    if (hex !== undefined) return decodeNumericCharacterReference(hex, 16);
    if (decimal !== undefined) return decodeNumericCharacterReference(decimal, 10);
    const found = decodeNamedCharacterReference(name as string);
    return found === false ? all : found;
  });

/** What a browser shows as one space; a no-break space is not among them. */
export const HTML_SPACE = /[ \t\r\n\f]+/gu;
