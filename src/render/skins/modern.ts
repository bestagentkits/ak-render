/** Skins of the product presets: Swiss poster, sunrise, boardroom, glass studio. */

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

const TEXT = 'var(--ak-color-text)';
const ACCENT = 'var(--ak-color-accent)';
const ON_ACCENT = 'var(--ak-color-accent-contrast)';

/* Swiss: the International Style. Pure ground, enormous grotesque, thick black
   rules, a red square and no boxes at all. */
const SWISS = skin('swiss', {
  phone: {
    size: 'max(calc(var(--ak-font-size-base) * 2.6),calc(var(--ak-font-size-base) + 7.2vw))',
    letter: 0.52,
  },
  tile: 'border-radius:0',
  ground: 'var(--ak-color-background)',
  panel: `background:transparent;border:0;border-top:4px solid ${TEXT};border-radius:0;box-shadow:none;padding-left:0;padding-right:0`,
  base: [
    ['body::before', 'display:none'],
    ['.ak-hero', `border-top:16px solid ${TEXT};padding-top:${unit(3)};padding-bottom:${unit(5)}`],
    [EYEBROW, 'color:var(--ak-color-text)'],
    [EYEBROW_DASH, `width:18px;height:18px;background:${ACCENT};${EXACT}`],
    [
      TITLE,
      'max-width:14ch;font-size:clamp(2.6rem,1rem + 7.2vw,7rem);font-weight:850;line-height:.98;letter-spacing:-.055em',
    ],
    [LEDE, `color:${TEXT};max-width:40ch;font-size:calc(var(--ak-font-size-base) * 1.35)`],
    [SECTION_HEAD, `border-top:10px solid ${TEXT}`],
    [SECTION_TAB, `top:-10px;width:72px;height:10px;${EXACT}`],
    [SECTION_TITLE, 'font-weight:800;letter-spacing:-.04em'],
    [
      '.ak-table-wrap',
      `background:transparent;border:0;border-top:4px solid ${TEXT};border-radius:0;box-shadow:none`,
    ],
    ['thead th', `background:transparent;color:${TEXT};border-bottom:2px solid ${TEXT}`],
    ['.ak-code', `padding:0;border-bottom:1px solid ${TEXT}`],
    ['.ak-btn,.ak-badge,.ak-callout,.ak-toolbar', 'border-radius:0'],
  ],
  chart: [
    ['.ak-chart .ak-chart-grid', 'display:none'],
    ['.ak-chart .ak-chart-axis', `stroke:${TEXT};stroke-width:3`],
    ['.ak-chart .ak-chart-line', 'stroke-width:5;stroke-linejoin:miter;stroke-linecap:butt'],
  ],
  kpi: [
    ['.ak-kpi-card', `border-radius:0`],
    ['.ak-kpi-card .ak-kpi-value', 'font-weight:850;letter-spacing:-.06em'],
    ...filledKpi('.ak-kpi-card:first-child', ACCENT, ON_ACCENT, 'var(--ak-color-surface)'),
    ['.ak-kpi-card:first-child', `padding-left:${unit(2.75)};border-top:4px solid ${ACCENT}`],
  ],
});

/* Warm signal: a sunrise. A rounded solid-colour hero with concentric rings,
   pill shapes and KPI tiles washed in alternating signal tones. */
const SUNRISE_FILL = `linear-gradient(135deg,${ACCENT},${blend('danger', 55, 'accent')})`;
const tile = (nth: number, token: string): [string, string] => [
  `.ak-kpi-card:nth-child(4n + ${nth})`,
  `background:${blend(token, 17)};border-color:transparent`,
];
const SUNRISE = skin('sunrise', {
  phone: { gutter: 82, letter: 0.56 },
  tile: 'border-radius:24px',
  ground: `linear-gradient(180deg,${wash('accent', 10)},transparent 900px),var(--ak-color-background)`,
  panel: `background:var(--ak-color-surface);border:0;border-radius:28px;box-shadow:0 18px 36px -24px ${wash('accent', 60)}`,
  base: [
    [
      '.ak-hero',
      `overflow:hidden;margin-bottom:${unit(2)};padding:${unit(7)} ${unit(6)};border-radius:40px;background:repeating-radial-gradient(circle at 100% 0%,${wash('accent-contrast', 14)} 0 2px,transparent 2px 46px),${SUNRISE_FILL};background-color:${ACCENT};${EXACT}`,
    ],
    [`${EYEBROW},${TITLE},${LEDE}`, `color:${ON_ACCENT}`],
    [EYEBROW_DASH, 'width:14px;height:14px;border-radius:50%'],
    [
      '.ak-hero .ak-btn',
      `border-radius:999px;background:var(--ak-color-surface);color:${TEXT};border-color:transparent`,
    ],
    [TITLE, 'font-weight:800'],
    [SECTION_HEAD, 'border-top:0'],
    [SECTION_TITLE, 'font-weight:800;letter-spacing:-.025em'],
    [
      SECTION_TAB,
      `top:0;width:56px;height:14px;border-radius:999px;background:${SUNRISE_FILL};${EXACT}`,
    ],
    ['.ak-table-wrap', 'border:0;border-radius:28px'],
    ['thead th', `background:${blend('accent', 16)};color:${TEXT};border-bottom:0`],
    ['.ak-btn,.ak-toolbar', 'border-radius:999px'],
    ['.ak-callout,.ak-code', 'border-radius:24px'],
  ],
  chart: [
    ['.ak-chart .ak-chart-line', 'stroke-width:5'],
    ['.ak-chart .ak-chart-grid', 'stroke-width:2;stroke-dasharray:1 9'],
  ],
  kpi: [
    ['.ak-kpi-card', 'border-radius:28px'],
    ['.ak-kpi-card .ak-kpi-value', 'font-weight:800'],
    tile(1, 'accent'),
    tile(2, 'success'),
    tile(3, 'info'),
    tile(0, 'warning'),
  ],
  narrow: [['.ak-hero', `padding:${unit(4)} ${unit(3)};border-radius:28px`]],
});

/* Executive report: a board pack. Navy letterhead block, one ruled KPI ledger,
   numbered sections and solid table headers. */
const BOARDROOM = skin('boardroom', {
  phone: { gutter: 82, letter: 0.515 },
  ground: 'var(--ak-color-background)',
  panel: `background:var(--ak-color-surface);border:1px solid var(--ak-color-border);border-radius:0;box-shadow:none`,
  base: [
    ['body::before', 'display:none'],
    ['.ak-shell', 'counter-reset:ak-part'],
    [
      '.ak-hero',
      `margin-bottom:${unit(3)};padding:${unit(7)} ${unit(6)} ${unit(6)};background:${ACCENT};border-bottom:12px solid ${blend('accent', 45, 'background')};${EXACT}`,
    ],
    [`${EYEBROW},${TITLE},${LEDE}`, `color:${ON_ACCENT}`],
    [EYEBROW_DASH, 'width:100%;max-width:64px;height:4px'],
    [TITLE, 'font-weight:600;letter-spacing:-.025em'],
    ['.ak-hero .ak-btn', `background:var(--ak-color-surface);color:${TEXT}`],
    [
      SECTION_TAB,
      `counter-increment:ak-part;content:counter(ak-part,decimal-leading-zero);position:static;width:auto;height:auto;background:none;color:${ACCENT};font:700 1.6rem/1 var(--ak-font-heading)`,
    ],
    [SECTION_HEAD, `border-top:3px solid ${ACCENT}`],
    [SECTION_TITLE, `font-weight:600;color:${ACCENT}`],
    ['.ak-table-wrap', `border-radius:0;box-shadow:none`],
    ['thead th', `background:${ACCENT};color:${ON_ACCENT};border-bottom:0;${EXACT}`],
  ],
  kpi: [
    ['.ak-kpi-grid', `gap:0;border-top:6px solid ${ACCENT};border-bottom:1px solid ${ACCENT}`],
    ['.ak-kpi-card', 'border:0;border-radius:0'],
    ['.ak-kpi-card + .ak-kpi-card', 'border-left:1px solid var(--ak-color-border)'],
    ['.ak-kpi-card .ak-kpi-value', `color:${ACCENT};font-weight:600`],
  ],
  narrow: [['.ak-hero', `padding:${unit(4)} ${unit(3)}`]],
});

/* Product studio: soft glass over a colour mesh, big radius, floating panels. */
const MESH = `radial-gradient(52rem 40rem at 4% 0%,${wash('accent', 38)},transparent 70%),radial-gradient(46rem 38rem at 100% 12%,${wash('danger', 24)},transparent 70%),radial-gradient(54rem 44rem at 70% 56rem,${wash('info', 30)},transparent 70%),radial-gradient(48rem 40rem at 0% 90rem,${wash('success', 20)},transparent 70%),var(--ak-color-background)`;
const STUDIO = skin('studio', {
  phone: { gutter: 42, letter: 0.56 },
  tile: 'border-radius:28px',
  ground: MESH,
  panel: `background:color-mix(in srgb,var(--ak-color-surface) 58%,transparent);border:1px solid color-mix(in srgb,var(--ak-color-surface) 40%,var(--ak-color-border));border-radius:32px;box-shadow:inset 0 1px 0 ${wash('surface', 90)},0 30px 60px -34px ${wash('accent', 55)};-webkit-backdrop-filter:blur(22px) saturate(1.5);backdrop-filter:blur(22px) saturate(1.5)`,
  base: [
    [
      '.ak-hero',
      `align-items:center;text-align:center;padding-top:${unit(8)};padding-bottom:${unit(6)}`,
    ],
    [
      EYEBROW,
      `padding:.45em 1.2em;border-radius:999px;background:${wash('surface', 70)};border:1px solid ${wash('accent', 30)}`,
    ],
    [EYEBROW_DASH, 'width:8px;height:8px;border-radius:50%'],
    [TITLE, 'font-weight:800;max-width:18ch'],
    [`${TITLE} .ak-word:nth-last-child(-n + 2)`, `color:${ACCENT}`],
    [SECTION_HEAD, 'align-items:center;text-align:center;border-top:0'],
    [SECTION_TITLE, 'font-weight:800;letter-spacing:-.03em'],
    [
      SECTION_TAB,
      `position:static;width:44px;height:8px;border-radius:999px;background:linear-gradient(90deg,${ACCENT},var(--ak-color-danger));${EXACT}`,
    ],
    [
      '.ak-table-wrap',
      `border-radius:28px;background-color:color-mix(in srgb,var(--ak-color-surface) 70%,transparent)`,
    ],
    ['thead th', 'background:transparent'],
    ['.ak-btn,.ak-toolbar', 'border-radius:999px'],
    ['.ak-callout,.ak-code', 'border-radius:28px'],
  ],
  kpi: [['.ak-kpi-card', 'border-radius:32px']],
  chart: [['.ak-chart .ak-chart-line', 'stroke-width:4']],
  print: [[PANELS, 'box-shadow:none']],
});

export const MODERN_SKINS = {
  swiss: SWISS,
  sunrise: SUNRISE,
  boardroom: BOARDROOM,
  studio: STUDIO,
} satisfies Record<string, RecipeSheet[]>;
