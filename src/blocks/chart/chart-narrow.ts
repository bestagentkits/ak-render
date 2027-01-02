/**
 * A chart in a column of a layout. Its labels scale down with its box, and such
 * a column can be far narrower than the usual narrow drawing was made for, so a
 * chart there also carries the slim drawing and the sheet that picks it.
 */

import type { IrNode } from '../../ir.js';
import type { FeatureModule } from '../../registry/block-module.js';

/** On the wrapper of a chart that stands in a column of a layout. */
export const NARROW_ATTRIBUTE = 'data-ak-narrow';

/** The slots of a layout whose blocks stand in a column beside other content. */
const COLUMN_SLOTS: Readonly<Record<string, readonly string[]>> = {
  'rail-layout': ['rail'],
  'main-aside': ['aside'],
  'sidebar-layout': ['sidebar'],
  'editorial-layout': ['rail', 'secondary', 'aside'],
};

/** Blocks that set their children side by side. */
const COLUMN_BLOCKS: readonly string[] = ['grid', 'grid-item', 'bento'];

export function inNarrowColumn(
  node: IrNode,
  context: { byId: (id: string) => IrNode | undefined },
): boolean {
  let child = node;
  while (child.parentId !== null) {
    const parent = context.byId(child.parentId);
    if (parent === undefined) return false;
    if (COLUMN_BLOCKS.includes(parent.type) && parent.props.columns !== 1) return true;
    const { id } = child;
    if (COLUMN_SLOTS[parent.type]?.some((slot) => parent.slots?.[slot]?.includes(id))) return true;
    child = parent;
  }
  return false;
}

const DRAWINGS = `[${NARROW_ATTRIBUTE}] .ak-chart[data-ak-compact] .ak-chart-canvas`;
const HELD = `:is([${NARROW_ATTRIBUTE}],:has([${NARROW_ATTRIBUTE}]))`;

const NARROW_CSS = [
  `${DRAWINGS}>svg.ak-chart-slim{display:none}`,
  // Under 267px the narrow drawing's 360 units print its labels below 10px, and
  // the slim one of 220 units takes over.
  '@container ak-chart (max-width:266px){',
  `${DRAWINGS}>svg:not(.ak-chart-slim){display:none}`,
  `${DRAWINGS}>svg.ak-chart-slim{display:block;min-width:0;max-width:257px;margin-inline:auto}`,
  '}',
  `[${NARROW_ATTRIBUTE}] .ak-chart .ak-chart-compact :is(.ak-chart-value,.ak-chart-note-number){font-size:13.5px}`,
  // A strip sizes a block to its words, and a drawing has none to hold it open.
  `@media (max-width:768px){.ak-rail > ${HELD},.ak-rail > [data-ak-when] > ${HELD}{min-width:min(18rem,85%)}}`,
].join('\n');

export const NARROW_CHART_FEATURE: FeatureModule = {
  name: 'narrow-chart',
  marker: DRAWINGS,
  markup: `${NARROW_ATTRIBUTE}="on"`,
  css: NARROW_CSS,
};
