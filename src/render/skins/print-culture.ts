/** Skins of the printed-matter presets: magazine, riso zine, notebook, press, broadsheet. */

import type { RecipeSheet } from '../recipe-scope.js';
import {
  blend,
  EXACT,
  EYEBROW,
  EYEBROW_DASH,
  filledKpi,
  LEDE,
  PANELS,
  SECTION_HEAD,
  SECTION_TAB,
  SECTION_TITLE,
  skin,
  TITLE,
  unit,
  wash,
} from './helpers.js';

const CENTRED = 'align-items:center;text-align:center';
const TEXT = 'var(--ak-color-text)';
const ACCENT = 'var(--ak-color-accent)';

/* Editorial: a magazine cover. Masthead band, a centred light serif with gold
   ornaments, gold-ruled unboxed cards and italic numerals. */
const MAGAZINE = skin('magazine', {
  phone: { size: 'calc(var(--ak-font-size-base) * 2.74)', letter: 0.525 },
  ground: `linear-gradient(${ACCENT},${ACCENT}) top/100% 12px no-repeat,linear-gradient(${ACCENT},${ACCENT}) 0 17px/100% 1px no-repeat,var(--ak-color-background)`,
  panel: `background:transparent;border:0;border-top:2px solid ${ACCENT};border-radius:0;box-shadow:none`,
  base: [
    ['.ak-shell', `padding-top:${unit(5)}`],
    ['.ak-hero', `${CENTRED};padding-top:${unit(6)};border-bottom:1px solid ${wash('accent', 55)}`],
    [EYEBROW, 'letter-spacing:.34em'],
    [
      `${EYEBROW_DASH},.ak-hero .ak-eyebrow::after`,
      'content:"\\25C6";width:auto;height:auto;background:none;font-size:.6rem',
    ],
    [TITLE, 'font-weight:350;line-height:1.04;letter-spacing:-.035em;max-width:16ch'],
    [LEDE, 'font-style:italic;font-size:calc(var(--ak-font-size-base) * 1.3)'],
    [SECTION_HEAD, `${CENTRED};border-top:0;padding-top:${unit(4)}`],
    [
      SECTION_TAB,
      'content:"\\25C6";position:static;width:auto;height:auto;background:none;color:var(--ak-color-accent);font-size:.8rem',
    ],
    [SECTION_TITLE, 'font-weight:400;font-style:italic'],
    [
      '.ak-table-wrap',
      `background:transparent;border:0;border-top:2px solid ${ACCENT};border-bottom:2px solid ${ACCENT};border-radius:0;box-shadow:none`,
    ],
    ['thead th', 'background:transparent;color:var(--ak-color-accent)'],
    ['.ak-code', 'background:var(--ak-color-surface)'],
  ],
  kpi: [
    ['.ak-kpi-card', 'align-items:center;text-align:center'],
    [
      '.ak-kpi-card .ak-kpi-value',
      'font-weight:350;font-style:italic;color:var(--ak-color-accent)',
    ],
    ['.ak-kpi-card .ak-kpi-delta', 'align-self:center'],
  ],
});

/* Paper and ink: a risograph zine. Speckled stock, heavy ink outlines, hard
   offset shadows, hand-cut corners and marker highlights. */
const CUT = '18px 6px 20px 8px/8px 20px 6px 18px';
const RISO = skin('riso', {
  phone: { letter: 0.56 },
  ground: `radial-gradient(${wash('text', 16)} 1px,transparent 1.4px) 0 0/7px 7px,radial-gradient(${wash('accent', 20)} 1px,transparent 1.6px) 3px 4px/13px 11px,var(--ak-color-background)`,
  panel: `background:var(--ak-color-surface);border:2px solid ${TEXT};border-radius:${CUT};box-shadow:7px 7px 0 ${TEXT}`,
  base: [
    ['body::before', 'opacity:.16'],
    [
      EYEBROW,
      `align-self:flex-start;padding:.3em .9em;background:${ACCENT};color:var(--ak-color-accent-contrast);rotate:-2deg;${EXACT}`,
    ],
    ['.ak-hero[data-align="center"] .ak-eyebrow', 'align-self:center'],
    [EYEBROW_DASH, 'content:none'],
    [TITLE, 'font-weight:800;letter-spacing:-.04em'],
    [
      `${TITLE},${TITLE} .ak-word > span`,
      `background:linear-gradient(transparent 64%,${wash('accent', 30)} 64% 92%,transparent 92%)`,
    ],
    [`${TITLE}:has(.ak-word)`, 'background:none'],
    [SECTION_TITLE, 'font-weight:800;letter-spacing:-.03em'],
    [SECTION_HEAD, 'border-top:0'],
    [
      SECTION_TAB,
      `width:120px;height:8px;top:0;border-radius:50% 40% 60% 30%;rotate:-1deg;background:${ACCENT}`,
    ],
    [
      '.ak-table-wrap',
      `border:2px solid ${TEXT};border-radius:${CUT};box-shadow:7px 7px 0 ${wash('accent', 70)}`,
    ],
    ['thead th', `background:${blend('accent', 16)};color:${TEXT};border-bottom:2px solid ${TEXT}`],
    ['.ak-btn,.ak-callout', `border:2px solid ${TEXT};box-shadow:4px 4px 0 ${TEXT}`],
  ],
  chart: [
    ['.ak-chart .ak-chart-line', 'stroke-width:4'],
    ['.ak-chart .ak-chart-axis', `stroke:${TEXT};stroke-width:2`],
  ],
  kpi: [
    ['.ak-kpi-card .ak-kpi-value', `color:${ACCENT}`],
    ['.ak-kpi-card:nth-child(even)', 'rotate:.8deg'],
    ['.ak-kpi-card:nth-child(odd)', 'rotate:-.8deg'],
  ],
});

/* Research notebook: ruled paper with a margin line, taped index cards. */
const NOTEBOOK = skin('notebook', {
  phone: { gutter: 74, letter: 0.55 },
  ground: `linear-gradient(90deg,transparent 46px,${wash('accent', 55)} 46px 48px,transparent 48px),repeating-linear-gradient(180deg,transparent 0 31px,${wash('info', 10)} 31px 32px),var(--ak-color-background)`,
  panel: `background:var(--ak-color-surface);border:1px solid var(--ak-color-border);border-radius:2px;box-shadow:0 1px 2px ${wash('text', 12)},0 12px 22px -16px ${wash('text', 50)}`,
  base: [
    ['.ak-shell', 'padding-left:72px'],
    ['.ak-card,.ak-stats', 'position:relative'],
    // Opaque, so no ruled line crosses a note's words; outranks the outlined recipe.
    ['.ak-main .ak-callout', 'background:var(--ak-color-surface)'],
    [
      '.ak-card::before,.ak-stats::before',
      `content:"";position:absolute;top:-11px;left:50%;width:84px;height:22px;translate:-50% 0;rotate:-2deg;background:${wash('warning', 24)};${EXACT}`,
    ],
    [EYEBROW_DASH, 'content:"\\00A7";width:auto;height:auto;background:none;font-size:1.3em'],
    [TITLE, 'font-weight:500;font-style:italic'],
    // Room for the italic overhang inside each clipped word of the title reveal.
    ['.ak-word', 'padding-inline:.08em;margin-inline:-.08em'],
    // A hand-drawn stroke under the title.
    [
      `${TITLE}::after`,
      `content:"";display:block;width:6ch;height:.14em;margin-top:.12em;border-top:2px solid ${ACCENT};border-radius:50%;rotate:-1.5deg`,
    ],
    [
      SECTION_TITLE,
      `text-decoration:underline wavy ${wash('accent', 60)};text-decoration-thickness:1.5px;text-underline-offset:.24em`,
    ],
    [SECTION_HEAD, 'border-top:0'],
    [SECTION_TAB, 'content:none'],
    ['.ak-table-wrap', 'border-radius:2px;background:var(--ak-color-surface)'],
    [
      'thead th',
      'background:transparent;font-family:var(--ak-font-heading);font-style:italic;font-size:.9rem;text-transform:none;letter-spacing:0',
    ],
  ],
  kpi: [
    ['.ak-kpi-card', `position:relative;overflow:visible;border-radius:2px`],
    [
      '.ak-kpi-card::before',
      `content:"";position:absolute;top:-11px;left:50%;width:64px;height:22px;translate:-50% 0;rotate:3deg;background:${wash('warning', 24)};${EXACT}`,
    ],
    [
      '.ak-kpi-card .ak-kpi-value',
      'font-weight:500;font-style:italic;color:var(--ak-color-accent)',
    ],
  ],
  narrow: [['.ak-shell', 'padding-left:56px']],
  print: [['.ak-shell', 'padding-left:0']],
});

/* Crimson press: a letterpress poster. Solid crimson masthead bar, huge black
   serif over a thick rule, ink-block KPIs and crimson section tags. */
const PRESS = skin('press', {
  phone: { size: 'calc(var(--ak-font-size-base) * 2.74)', letter: 0.69, spare: 0.9 },
  tile: 'border-radius:0',
  ground: `linear-gradient(${ACCENT},${ACCENT}) top/100% 28px no-repeat,linear-gradient(${TEXT},${TEXT}) 0 28px/100% 6px no-repeat,var(--ak-color-background)`,
  panel: `border:0;border-top:5px solid ${TEXT};border-radius:0;box-shadow:none`,
  base: [
    ['.ak-shell', `padding-top:${unit(7)}`],
    [
      '.ak-hero',
      `border-bottom:10px solid ${TEXT};padding-bottom:${unit(3)};margin-bottom:${unit(2)}`,
    ],
    [
      EYEBROW,
      `align-self:flex-start;padding:.35em .9em;background:${ACCENT};color:var(--ak-color-accent-contrast);${EXACT}`,
    ],
    ['.ak-hero[data-align="center"] .ak-eyebrow', 'align-self:center'],
    [EYEBROW_DASH, 'content:none'],
    [
      TITLE,
      'font-weight:900;text-transform:uppercase;line-height:1.02;letter-spacing:-.03em;max-width:18ch',
    ],
    [`${TITLE} .ak-word:nth-child(-n + 2)`, `color:${ACCENT}`],
    [SECTION_HEAD, `border-top:5px solid ${ACCENT};padding-top:0`],
    [SECTION_TAB, 'content:none'],
    [
      SECTION_TITLE,
      `align-self:flex-start;padding:.15em .6em .25em;background:${ACCENT};color:var(--ak-color-accent-contrast);text-transform:uppercase;font-size:1.35rem;${EXACT}`,
    ],
    [PANELS, 'background:var(--ak-color-surface)'],
    [
      '.ak-table-wrap',
      `border:0;border-bottom:5px solid ${TEXT};border-radius:0;box-shadow:none;background:transparent`,
    ],
    ['thead th', `background:${TEXT};color:var(--ak-color-background);${EXACT}`],
    ['.ak-btn,.ak-badge,.ak-callout,.ak-toolbar', 'border-radius:0'],
  ],
  kpi: [
    ['.ak-kpi-card', 'border-radius:0'],
    ...filledKpi(
      '.ak-kpi-card:nth-child(odd)',
      TEXT,
      'var(--ak-color-background)',
      'var(--ak-color-background)',
    ),
    ...filledKpi(
      '.ak-kpi-card:first-child',
      ACCENT,
      'var(--ak-color-accent-contrast)',
      'var(--ak-color-surface)',
    ),
  ],
});

/* Newspaper: a front page. A centred masthead between thick and hairline rules,
   justified lede and ruled columns. The recipes carry the rest. */
const BROADSHEET = skin('broadsheet', {
  phone: { always: true, letter: 0.69, spare: 0.9 },
  base: [
    // The unboxed card recipe strips side padding; a bordered comparison needs it back.
    ['.ak-main .ak-compare .ak-surface', `padding-inline:${unit(2)}`],
    [
      // Outranks the compact hero recipe, which aligns everything left.
      '.ak-main .ak-hero',
      `${CENTRED};margin-bottom:${unit(2)};border-top:6px solid ${TEXT};border-bottom:4px double ${TEXT};padding:${unit(3)} 0`,
    ],
    [SECTION_HEAD, `border-top:3px double ${TEXT};padding-top:${unit(1.5)}`],
    [SECTION_TAB, 'content:none'],
    [SECTION_TITLE, 'text-transform:uppercase;letter-spacing:.02em'],
    [
      EYEBROW,
      `align-self:stretch;justify-content:center;padding-bottom:.8em;border-bottom:1px solid ${TEXT};color:${TEXT};letter-spacing:.4em`,
    ],
    [EYEBROW_DASH, 'content:none'],
    [
      '.ak-main .ak-hero h1',
      'max-width:100%;text-transform:uppercase;font-weight:900;letter-spacing:-.015em',
    ],
    ['.ak-main .ak-hero p:not(.ak-eyebrow)', `font-style:italic;color:${TEXT}`],
  ],
  kpi: [
    ['.ak-kpi-grid', 'gap:0'],
    ['.ak-kpi-card + .ak-kpi-card', `border-left:1px solid ${TEXT}`],
    ['.ak-kpi-card', `border-bottom:1px solid ${TEXT}`],
  ],
});

export const PRINT_SKINS = {
  magazine: MAGAZINE,
  riso: RISO,
  notebook: NOTEBOOK,
  press: PRESS,
  broadsheet: BROADSHEET,
} satisfies Record<string, RecipeSheet[]>;
