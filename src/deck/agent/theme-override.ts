/**
 * A deck under another theme than it names, as `--theme` asks for a page. A
 * deck uses the built-in presets only, so another name is refused.
 */

import { isPlainObject } from '../../json.js';
import { parseSpec } from '../../spec/parse.js';
import { themePresetNames } from '../../theme/load-theme.js';

export type ThemedDeck = { ok: true; spec: unknown } | { ok: false; message: string };

export function deckWithTheme(spec: unknown, theme: unknown): ThemedDeck {
  if (theme === undefined) return { ok: true, spec };
  if (typeof theme !== 'string' || !themePresetNames().includes(theme)) {
    return {
      ok: false,
      message: `unknown theme ${JSON.stringify(theme)}; a deck uses the built-in presets, list them with \`ak-render themes --no-theme-discovery\` (MCP: themes)`,
    };
  }
  const deck = parseSpec(spec);
  return { ok: true, spec: isPlainObject(deck) ? { ...deck, theme } : deck };
}
