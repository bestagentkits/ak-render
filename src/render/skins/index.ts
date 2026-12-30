/** Every skin sheet by recipe value (`theme.recipes.skin`). */

import type { RecipeSheet } from '../recipe-scope.js';
import { MODERN_SKINS } from './modern.js';
import { PRINT_SKINS } from './print-culture.js';
import { TECHNICAL_SKINS } from './technical.js';

export const SKIN_SHEETS: Readonly<Record<string, readonly RecipeSheet[]>> = {
  ...TECHNICAL_SKINS,
  ...PRINT_SKINS,
  ...MODERN_SKINS,
};
