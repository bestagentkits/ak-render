/**
 * Keep a folded 3D data table honest while its widget filters and selects.
 *
 * The compiler folds a long table past its first rows behind a native
 * `<details class="ak-3d-more">` (see `table-disclosure.ts`), which is right
 * with no script and in print. A live widget hides rows its filter drops
 * (`data-ak-*-out`) and keeps a selected row in view, so the static fold could
 * leave a filtered table nearly empty with a wrong count. Here, after every
 * filter or selection change, the fold moves to the rows past the first
 * `VISIBLE` rows that still match, and the summary counts the rows it really
 * hides. A table whose matching rows no longer need folding unfolds entirely.
 */

/** Matches the compiler: rows shown before the disclosure, and fold only above this many. */
const VISIBLE = 20;
const FOLD_ABOVE = VISIBLE + 5;
const MARK = 'data-ak-3d-more';

const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** A row a widget's filter has dropped. */
const out = (row) =>
  row.hidden || row.getAttributeNames().some((name) => /^data-ak-[a-z0-9-]+-out$/.test(name));

/** A row the fold keeps in view because the reader selected it. */
const chosen = (row) =>
  row.getAttribute('aria-selected') === 'true' || row.querySelector('[aria-pressed="true"]');

/** Re-mark one folded table and recount its summary. */
function refold(details) {
  const wrapper = details.previousElementSibling;
  if (!wrapper) return;
  const rows = [...wrapper.querySelectorAll('tbody > tr')];
  const matching = rows.filter((row) => !out(row));
  const fold = matching.length > FOLD_ABOVE;
  let hidden = 0;
  let seen = 0;
  for (const row of rows) {
    let mark = false;
    if (fold && !out(row)) {
      seen += 1;
      mark = seen > VISIBLE;
      if (mark && !chosen(row)) hidden += 1;
    }
    if (mark !== row.hasAttribute(MARK)) row.toggleAttribute(MARK, mark);
  }
  if (details.hidden !== (hidden === 0)) details.hidden = hidden === 0;
  const show = details.querySelector('.ak-3d-more-show');
  const text = `Show ${grouped(hidden)} more ${hidden === 1 ? 'row' : 'rows'}`;
  if (show && hidden > 0 && show.textContent !== text) show.textContent = text;
}

/**
 * Watch every folded table on the page. The fold's own mark is not watched, so
 * re-marking never feeds back into the observer. Returns a function that stops.
 */
export function watchTableFolds(root = document) {
  const folds = [...root.querySelectorAll('details.ak-3d-more')];
  const observers = [];
  for (const details of folds) {
    const wrapper = details.previousElementSibling;
    if (!wrapper) continue;
    refold(details);
    const observer = new MutationObserver((records) => {
      if (records.some((r) => r.attributeName !== MARK)) refold(details);
    });
    observer.observe(wrapper, { subtree: true, attributes: true });
    observers.push(observer);
  }
  return () => {
    for (const observer of observers) observer.disconnect();
  };
}
