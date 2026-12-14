/**
 * Keep live 3D widgets on the page's colour scheme.
 *
 * Every widget reads its tones, stage colours and exposure from theme tokens
 * once, when it mounts. When the scheme changes (the page's light/dark toggle
 * writes `data-theme` on <html>; with no stored choice the system's
 * `prefers-color-scheme` decides), each widget whose resolved tokens changed is
 * remounted, so it rebuilds from the new tokens in one pass. Before the
 * remount each widget's `capture()` records what the reader chose on it
 * (selection, filters, layers, steps, finishes, dials, a pause), page state or
 * not, and the new mount's `restore()` puts it back; a free orbit returns to
 * the widget's home framing.
 */

/** The tokens a widget derives its colours from; a change in any of them means a remount. */
const WATCHED = [
  '--ak-color-background',
  '--ak-color-surface',
  '--ak-color-text',
  '--ak-color-muted',
  '--ak-color-accent',
];

/** The resolved token values that coloured a widget, as one comparable string. */
export function themeSignature(el) {
  const style = getComputedStyle(el);
  return WATCHED.map((name) => style.getPropertyValue(name).trim()).join('|');
}

/**
 * Watch the scheme and call `resync()` when it may have changed. Returns a
 * function that stops watching.
 */
export function watchTheme(resync) {
  const root = document.documentElement;
  const observer = new MutationObserver(resync);
  observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener?.('change', resync);
  return () => {
    observer.disconnect();
    media?.removeEventListener?.('change', resync);
  };
}
