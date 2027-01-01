/**
 * A deck to its presenter file: a console for the person speaking, with the
 * published deck inside it, unchanged, to preview and to show in a second
 * window. The file is private: it holds speaker notes and timing targets. The
 * audience window is made from the published bytes alone, so it cannot carry
 * them. Pure and deterministic, like `compileDeck`.
 */

import { DiagnosticBag } from '../../diagnostics.js';
import { stableHash } from '../../hash.js';
import { localizeChromeRuntime } from '../../render/chrome-runtime.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { escapeAttribute, escapeText, serializeJsonForScript } from '../../render/escape.js';
import { VERSION } from '../../version.js';
import { resolveDeckTheme } from '../geometry.js';
import { type CompileDeckOptions, type CompileDeckResult, compileDeck } from '../html/compile.js';
import { withDeckIds } from '../identity.js';
import { validateDeck } from '../validate.js';
import { AUDIENCE_BRIDGE } from './presenter-bridge.js';
import { presenterMarkup } from './presenter-markup.js';
import { presenterRuntime } from './presenter-runtime.js';
import { presenterCss } from './presenter-styles.js';

/** What the presenter knows about a slide beyond what the audience sees. */
export interface PresenterSlide {
  id: string;
  notes?: string;
  /** Planned seconds. */
  duration?: number;
  section?: string;
}

export function compilePresenterDeck(
  input: unknown,
  options: CompileDeckOptions = {},
): CompileDeckResult {
  return compileConsole(input, options);
}

/** Internal console for the CLI bridge. No deck field can enable a connection. */
export function compileConsole(
  input: unknown,
  options: CompileDeckOptions,
  phone?: { css: string; markup: string; runtime: string },
): CompileDeckResult {
  const { editable: _editable, parts: _parts, ...rest } = options;
  const audience = compileDeck(input, rest);
  // It compiled, so it validates.
  const deck = withDeckIds(validateDeck(input, { ...rest, strict: false }).deck as never);
  // Visible slides only, field by field: nothing else of the source travels.
  const slides: PresenterSlide[] = deck.slides
    .filter((slide) => slide.hidden !== true)
    .map(({ id, notes, duration, section }) => ({
      id: id as string,
      ...(notes === undefined ? {} : { notes }),
      ...(duration === undefined ? {} : { duration }),
      ...(section === undefined ? {} : { section }),
    }));
  const theme = resolveDeckTheme(deck, new DiagnosticBag());
  const css = presenterCss(theme.dark['color-accent'] ?? '#7c9cff') + (phone?.css ?? '');
  const chrome = chromeFor(deck.meta.lang);
  const runtime = localizeChromeRuntime(presenterRuntime(phone?.runtime), deck.meta.lang);
  const styleNonce = `ak${stableHash(css).slice(0, 16)}`;
  const scriptNonce = `ak${stableHash(runtime).slice(0, 16)}`;
  // The previews and the audience window inherit this policy, so it must also
  // admit the published deck's own style and script.
  const deckStyle = /<style nonce="([a-z0-9]+)">/u.exec(audience.html)?.[1] ?? '';
  // The deck's one script is longer in a deck with motion, so it is read back.
  const deckScript =
    [...audience.html.matchAll(/<script nonce="([a-z0-9]+)">/gu)].at(-1)?.[1] ?? '';
  const end = audience.html.lastIndexOf('</script>');
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    phone ? "connect-src 'self'" : "connect-src 'none'",
    'font-src data:',
    'img-src data:',
    'media-src data:',
    `style-src 'nonce-${styleNonce}' 'nonce-${deckStyle}'`,
    `script-src 'nonce-${scriptNonce}' 'nonce-${deckScript}'`,
  ].join('; ');
  const data = {
    id: stableHash(audience.html).slice(0, 16),
    title: deck.meta.title,
    slides,
  };
  const inert = (id: string, value: unknown): string =>
    `<script type="application/json" id="${id}">${serializeJsonForScript(value as never)}</script>`;
  const html = [
    '<!DOCTYPE html>',
    `<html lang="${escapeAttribute(deck.meta.lang ?? 'en')}">`,
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="color-scheme" content="dark" />',
    '<meta name="robots" content="noindex" />',
    `<meta name="generator" content="@bestagentkits/render ${escapeAttribute(VERSION)}" />`,
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}" />`,
    `<title>${chrome('Presenter: {title}', { title: escapeText(deck.meta.title) })}</title>`,
    `<style nonce="${styleNonce}">${css}</style>`,
    '</head>',
    '<body>',
    presenterMarkup(chrome) + (phone?.markup ?? ''),
    inert('ak-presenter-notes', data),
    inert('ak-presenter-deck', {
      preview: audience.html,
      // The same bytes, with the listener inside the deck's own script.
      audience: audience.html.slice(0, end) + AUDIENCE_BRIDGE + audience.html.slice(end),
    }),
    `<script nonce="${scriptNonce}">${runtime}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return { ...audience, html, hash: stableHash(html), bytes: Buffer.byteLength(html, 'utf8') };
}
