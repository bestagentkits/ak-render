/**
 * Slide drawings. A slide is shown as the compiled deck draws it, in a frame of
 * stage size that is scaled to fit, so a narrow window never reflows it and the
 * canvas and thumbnails are what the audience gets. The frames run no script.
 */

import { el } from './dom.js';

export const STAGE = { width: 1280, height: 720 };

/** One slide alone, filling the frame. */
const ALONE =
  'html,body{margin:0;padding:0;overflow:hidden;background:none}' +
  '.ak-doc{display:block!important;padding:0!important}' +
  '.ak-doc .ak-slide{width:1280px;margin:0}' +
  '.ak-doc .ak-frame{width:1280px;border-radius:0;box-shadow:none}';

export function createFrames(nonce) {
  /** The drawing of `slideId` out of a preview, as a document for `srcdoc`. */
  function slideDocument(preview, slideId, lang, hide = []) {
    const concealed = hide.map((id) => `#ak-o-${id.replace(/[^a-z0-9-]/giu, '-')}`);
    const rules = concealed.length > 0 ? `${concealed.join(',')}{visibility:hidden}` : '';
    return [
      `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8">`,
      `<style nonce="${nonce}">${preview.css}\n${ALONE}${rules}</style></head><body>`,
      `<main class="ak-doc">${preview.sections[slideId] ?? ''}</main>${preview.sprite}</body></html>`,
    ].join('');
  }

  function frame() {
    const node = el('iframe', 'ak-de-frame');
    node.setAttribute('sandbox', 'allow-same-origin');
    node.setAttribute('aria-hidden', 'true');
    node.tabIndex = -1;
    node.width = String(STAGE.width);
    node.height = String(STAGE.height);
    return node;
  }

  /** Draw `markup` only when it changed: a redraw repaints and reloads fonts. */
  function show(node, markup) {
    if (node.akMarkup === markup) return;
    node.akMarkup = markup;
    node.srcdoc = markup;
  }

  return { slideDocument, frame, show };
}
