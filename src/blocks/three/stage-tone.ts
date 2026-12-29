/**
 * The warm light-stage layers every 3D stage shares. The floor darkens the page
 * background toward the border token (not the text colour, which reads as a cool
 * grey slab on warm presets); the glow lifts the subject's middle in surface tone.
 * Widgets add their own accent glow on top and run from `STAGE_TOP` to
 * `STAGE_FLOOR`.
 *
 * Each widget's accent glow sits at `STAGE_ACCENT_AT`: at the top edge in light
 * schemes, so the stage centre stays in the page's tone, and behind the subject
 * in dark schemes and the inverse band, where the glow gives the night stage its
 * depth. There a widget's stage also keeps its own floor and drops the surface
 * glow, so its night stage is the one it always had.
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
  'radial-gradient(46% 54% at 50% 54%,color-mix(in oklab,var(--ak-color-surface) var(--ak-3d-stage-glow),transparent),transparent 72%)';
/** Size and position of a widget's accent glow; set them with `stageAccent`. */
export const STAGE_ACCENT_AT = 'var(--ak-3d-accent-at)';

/**
 * Declarations for a widget's stage: its accent glow geometry in light and in
 * dark schemes and, when given, its dark floor: the page background mixed with
 * this share of the text colour.
 */
export function stageAccent(light: string, dark: string, darkFloor?: number): string {
  const floor =
    darkFloor === undefined
      ? ''
      : `;--ak-3d-dark-floor:color-mix(in oklab,var(--ak-color-background) ${darkFloor}%,var(--ak-color-text))`;
  return `--ak-3d-accent-light:${light};--ak-3d-accent-dark:${dark};--ak-3d-dark-glow:0%${floor}`;
}

/**
 * Rules applying `declarations` to the stages under `scope` in dark schemes and
 * in the inverse band: an explicit dark theme, or the system's dark scheme
 * unless the page pins light.
 */
export function inDarkStages(scope: string, declarations: string): string {
  const stage = `${scope} .ak-3d-stage`.trim();
  // The toggle and the inverse band are separate rules: print keeps the band only.
  return `:root[data-theme="dark"] ${stage}{${declarations}}
[data-surface="inverse"] ${stage}{${declarations}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) ${stage}{${declarations}}}`;
}

const RAISED = 'var(--ak-color-surface-raised,var(--ak-color-surface))';
const NO_COOLER = (color: string) => `oklab(from ${color} l a max(b,var(--ak-3d-stage-b)))`;
const FLOOR = 'color-mix(in oklab,var(--ak-color-background) 55%,var(--ak-color-border))';
const DARK = '--ak-3d-stage-b:-1;--ak-3d-stage-lift:100%';
const DARK_GLOW = `--ak-3d-accent-at:var(--ak-3d-accent-dark);--ak-3d-stage-glow:var(--ak-3d-dark-glow,70%);--ak-3d-stage-floor:var(--ak-3d-dark-floor,${FLOOR})`;

/** Defines the stage's top, floor and glows; emitted with the shared 3D stylesheet. */
export const STAGE_TONE_CSS = `.ak-3d-stage{--ak-3d-stage-top:${RAISED};--ak-3d-stage-floor:${FLOOR};--ak-3d-accent-at:var(--ak-3d-accent-light);--ak-3d-stage-glow:70%}
${inDarkStages('', DARK_GLOW)}
@supports (color:oklab(from red l a max(b,0))){.ak-3d-stage{--ak-3d-stage-b:0;--ak-3d-stage-lift:50%;--ak-3d-stage-top:color-mix(in oklab,${NO_COOLER(RAISED)} var(--ak-3d-stage-lift),var(--ak-color-background));--ak-3d-stage-floor:color-mix(in oklab,var(--ak-color-background) 55%,${NO_COOLER('var(--ak-color-border)')})}
${inDarkStages('', DARK)}}`;
