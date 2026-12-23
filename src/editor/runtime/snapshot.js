/**
 * The compiled page as saved. The editor previews locked and unchanged
 * inspector blocks from a copy of `#ak-main-content` taken when it boots,
 * before a reader filters a table, switches a tab or changes a bound control,
 * so that viewer state never shows up as (or in) the saved configuration.
 */

/** Attributes whose value is a list of ids. */
const ID_LISTS = new Set([
  'aria-activedescendant',
  'aria-controls',
  'aria-describedby',
  'aria-details',
  'aria-errormessage',
  'aria-flowto',
  'aria-labelledby',
  'aria-owns',
  'for',
  'headers',
  'list',
]);
const URL_REFERENCE = /url\(\s*(["']?)#([^"')\s]+)\1\s*\)/gu;

let copies = 0;

/**
 * Give every element of a copy an id of its own and point the copy's
 * references at it. A shared or removed id would leave `url(#gradient)`, a
 * mask, a filter or `<use>` resolving to the hidden page, which paints nothing.
 * A reference to an id outside the copy stays as written.
 */
function ownIds(copy) {
  copies += 1;
  const elements = [copy, ...copy.querySelectorAll('*')];
  const renamed = new Map();
  for (const element of elements) {
    const id = element.getAttribute('id');
    if (id === null) continue;
    renamed.set(id, `${id}-preview-${copies}`);
    element.setAttribute('id', renamed.get(id));
  }
  if (renamed.size === 0) return;
  const urls = (text) =>
    text.replace(URL_REFERENCE, (whole, quote, id) =>
      renamed.has(id) ? `url(${quote}#${renamed.get(id)}${quote})` : whole,
    );
  for (const element of elements) {
    if (element.localName === 'style') {
      const text = urls(element.textContent);
      if (text !== element.textContent) element.textContent = text;
    }
    // By name: walking `attributes` would create a node for every one of them.
    for (const name of element.getAttributeNames()) {
      const value = element.getAttribute(name);
      let next = value;
      if (ID_LISTS.has(name)) {
        next = value
          .split(/\s+/u)
          .map((id) => renamed.get(id) ?? id)
          .join(' ');
      } else if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
        next = `#${renamed.get(value.slice(1)) ?? value.slice(1)}`;
      } else if (value.includes('url(')) next = urls(value);
      if (next !== value) element.setAttribute(name, next);
    }
  }
}

/**
 * A 3D scene that was already running when the page was copied hides its
 * drawing behind a canvas, and a canvas does not copy. Show the drawing and
 * drop what the running scene added to the stage (canvas, pins, buttons).
 */
function asWritten(copy) {
  for (const scene of [copy, ...copy.querySelectorAll('[data-ak-3d-state]')]) {
    if (scene.hasAttribute('data-ak-3d-state')) scene.setAttribute('data-ak-3d-state', 'static');
  }
  for (const added of copy.querySelectorAll('.ak-3d-stage > :not(.ak-3d-poster)')) added.remove();
}

export function pageSnapshot(main) {
  const saved = main.cloneNode(true);
  return (id) => {
    if (!id) return null;
    const source = saved.querySelector(`[data-ak-id="${CSS.escape(id)}"]`);
    if (source === null) return null;
    const preview = (source.closest('.ak-code') ?? source).cloneNode(true);
    preview.removeAttribute('id');
    asWritten(preview);
    ownIds(preview);
    return preview;
  };
}
