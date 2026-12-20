/**
 * The compiled page as saved. The editor previews locked and unchanged
 * inspector blocks from a copy of `#ak-main-content` taken when it boots,
 * before a reader filters a table, switches a tab or changes a bound control,
 * so that viewer state never shows up as (or in) the saved configuration.
 */

export function pageSnapshot(main) {
  const saved = main.cloneNode(true);
  return (id) => {
    if (!id) return null;
    const source = saved.querySelector(`[data-ak-id="${CSS.escape(id)}"]`);
    if (source === null) return null;
    const preview = (source.closest('.ak-code') ?? source).cloneNode(true);
    preview.removeAttribute('id');
    for (const element of preview.querySelectorAll('[id]')) element.removeAttribute('id');
    return preview;
  };
}
