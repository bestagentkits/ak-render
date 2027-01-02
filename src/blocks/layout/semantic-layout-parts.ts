/** Definition fields the semantic page layouts share. */

import { SEMANTIC_LAYOUT_FEATURE, SIDE_COLUMN_FEATURE } from './layout-styles.js';

export const SEMANTIC_LAYOUT_BASE = {
  category: 'layout',
  runtimeFeatures: [SEMANTIC_LAYOUT_FEATURE],
  /** The main column is the block's own `blocks`. */
  slots: { children: { accepts: '*', min: 1, max: 40 } },
} as const;

/** The layouts whose side column sticks. */
export const STICKY_LAYOUT_BASE = {
  ...SEMANTIC_LAYOUT_BASE,
  runtimeFeatures: [SEMANTIC_LAYOUT_FEATURE, SIDE_COLUMN_FEATURE],
} as const;
