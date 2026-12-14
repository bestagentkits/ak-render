/**
 * The warm light-stage layers every 3D stage shares. The floor darkens the page
 * background toward the border token (not the text colour, which reads as a cool
 * grey slab on warm presets); the glow lifts the subject's middle in surface tone.
 * Widgets add their own accent glow on top and end on this floor.
 */
export const STAGE_FLOOR =
  'color-mix(in oklab,var(--ak-color-background) 55%,var(--ak-color-border))';
export const STAGE_GLOW =
  'radial-gradient(46% 54% at 50% 54%,color-mix(in oklab,var(--ak-color-surface) 70%,transparent),transparent 72%)';
