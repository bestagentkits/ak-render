/**
 * The figures the 3D runtime writes in the page, in the document language.
 *
 * The bundle writes them the English way. A page with other marks ships it with
 * those few expressions rewritten; an English page ships it untouched.
 */

import { ENGLISH_MARKS, type NumberMarks } from '../../data/number-marks.js';

export function localizeThreeRuntime(code: string, marks: NumberMarks): string {
  if (marks === ENGLISH_MARKS) return code;
  const group = JSON.stringify(marks.group);
  const decimal = JSON.stringify(marks.decimal);
  const swap = `.replace(/[,.]/g,(c)=>c===","?${group}:${decimal})`;
  const point = `.replace(".",${decimal})`;
  return (
    code
      // The shader slider readout.
      .replace(/=>String\(Number\([\w$]+\.toFixed\(2\)\)\)/g, (shown) => `${shown}${point}`)
      // The "Show N more rows" count of a folded table.
      .replace(
        /(\.replace\(\/\\B\(\?=\(\\d\{3\}\)\+\(\?!\\d\)\)\/g,)","\)/g,
        (_, head) => `${head}${group})`,
      )
      // Point counts in the scatter and point-cloud status lines.
      .replaceAll('.toLocaleString("en-US")', () => `.toLocaleString("en-US")${swap}`)
      // The point-cloud section height.
      .replace(/\.toFixed\((\w+)\)\}(?=\$\{)/g, (_, digits) => `.toFixed(${digits})${point}}`)
      // The point-cloud tick decimals that height is rounded to.
      .replace(/\.split\("\."\)\[1\]/g, () => `.split(${decimal})[1]`)
      // A point's values in the point-cloud tooltip and selection.
      .replace(
        /\[\w+\[\w+\],\w+\[\w+\],\w+\[\w+\],\.\.\.\w+\?\[\w+\[\w+\]\]:\[\]\]/g,
        (values) => `${values}.map((n)=>String(n)${point})`,
      )
      // The coordinates in the globe's hover tag.
      .replace(/\.toFixed\(2\)\}(?=°)/g, () => `.toFixed(2)${point}}`)
  );
}
