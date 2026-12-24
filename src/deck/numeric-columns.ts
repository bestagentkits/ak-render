/**
 * Which table columns hold figures, and so are right aligned. The web deck and
 * the PowerPoint export both ask here.
 */

const NUMERIC = /^[-+−]?[$€£]?\d[\d.,]*\s?(?:%|[A-Za-z]{1,3})?$/u;

/** A cell with no figure in it says nothing about what its column holds. */
const NO_VALUE = /^(?:n\/?a|[-–—−])?$/iu;

/** A column with a header and no figure in any cell is not a column of figures. */
export function numericColumns(table: {
  columns: readonly unknown[];
  rows: readonly (readonly unknown[])[];
}): boolean[] {
  return table.columns.map((_, c) => {
    const values = table.rows
      .map((row) => String(row[c] ?? '').trim())
      .filter((value) => !NO_VALUE.test(value));
    return values.length > 0 && values.every((value) => NUMERIC.test(value));
  });
}

/**
 * Stage units added before the words of a column that starts after a column of
 * figures: those end against the shared edge, and the two would read as one.
 */
export const AFTER_FIGURES = 16;

/** Which columns take that room, for the stylesheet, PowerPoint and the fit checks. */
export function afterFigures(numeric: readonly boolean[]): number[] {
  return numeric.map((own, c) => (!own && numeric[c - 1] === true ? AFTER_FIGURES : 0));
}
