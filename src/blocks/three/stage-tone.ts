/**
 * The warm light-stage layers every 3D stage shares. The floor darkens the page
 * background toward the border token (not the text colour, which reads as a cool
 * grey slab on warm presets); the glow lifts the subject's middle in surface tone.
 * Widgets add their own accent glow on top and run from `STAGE_TOP` to
 * `STAGE_FLOOR`.
 *
 * Top and floor are custom properties set on every `.ak-3d-stage`, so one rule
 * keeps all stages no cooler than their page: where relative colours work, the
 * blue component of the surface and border they blend is clamped and the top
 * leans half-way to the background, in light schemes only. Dark schemes and the
 * inverse band reset the clamp, so their stages keep the plain blend.
 */
export const STAGE_TOP = 'var(--ak-3d-stage-top)';
export const STAGE_FLOOR = 'var(--ak-3d-stage-floor)';
export const STAGE_GLOW =
  'radial-gradient(46% 54% at 50% 54%,color-mix(in oklab,var(--ak-color-surface) 70%,transparent),transparent 72%)';

const RAISED = 'var(--ak-color-surface-raised,var(--ak-color-surface))';
const NO_COOLER = (color: string) => `oklab(from ${color} l a max(b,var(--ak-3d-stage-b)))`;
const DARK = '--ak-3d-stage-b:-1;--ak-3d-stage-lift:100%';

/** Defines the stage's top and floor; emitted with the shared 3D stylesheet. */
export const STAGE_TONE_CSS = `.ak-3d-stage{--ak-3d-stage-top:${RAISED};--ak-3d-stage-floor:color-mix(in oklab,var(--ak-color-background) 55%,var(--ak-color-border))}
@supports (color:oklab(from red l a max(b,0))){.ak-3d-stage{--ak-3d-stage-b:0;--ak-3d-stage-lift:50%;--ak-3d-stage-top:color-mix(in oklab,${NO_COOLER(RAISED)} var(--ak-3d-stage-lift),var(--ak-color-background));--ak-3d-stage-floor:color-mix(in oklab,var(--ak-color-background) 55%,${NO_COOLER('var(--ak-color-border)')})}
:root[data-theme="dark"] .ak-3d-stage,[data-surface="inverse"] .ak-3d-stage{${DARK}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .ak-3d-stage{${DARK}}}}`;
