/** Skins of the technical presets: drafting sheet, phosphor terminal, instrument panel. */

import {
  blend,
  CALLOUT,
  CALLOUT_GLYPH,
  CALLOUT_LABEL,
  CODE,
  CODE_HEAD,
  CODE_LABEL,
  CODE_MARK,
  DIAGRAM,
  DIAGRAM_NODE,
  DIAGRAM_PILL,
  DIAGRAM_WIRES,
  EXACT,
  EYEBROW,
  EYEBROW_DASH,
  filledHead,
  LEAD_COMPARE,
  LEDE,
  PANELS,
  type Rule,
  SECTION_HEAD,
  SECTION_TAB,
  SECTION_TITLE,
  skin,
  TITLE,
  TONE_INK,
  tint,
  unit,
  wash,
} from './helpers.js';

/** A grid of hairlines at a fixed pitch. */
const grid = (percent: number, size: number): string =>
  `linear-gradient(${wash('accent', percent)} 1px,transparent 1px) 0 0/${size}px ${size}px,linear-gradient(90deg,${wash('accent', percent)} 1px,transparent 1px) 0 0/${size}px ${size}px`;

/** L-shaped marks in all four corners, drawn with gradients. */
function brackets(colour: string, length: number, weight: number): string {
  return ['left top', 'right top', 'left bottom', 'right bottom']
    .flatMap((corner) => [
      `linear-gradient(${colour},${colour}) ${corner}/${length}px ${weight}px no-repeat`,
      `linear-gradient(${colour},${colour}) ${corner}/${weight}px ${length}px no-repeat`,
    ])
    .join(',');
}

const INK = 'var(--ak-color-accent)';

/* Blueprint: a drafting sheet. Grid paper, square corners, registration marks
   and a dimensioned drawing frame around the title. */
const DRAFTING = skin('drafting', {
  phone: { gutter: 76, letter: 0.55 },
  tile: 'border-radius:0',
  ground: `${grid(16, 120)},${grid(7, 24)},var(--ak-color-background)`,
  panel: `background:${brackets(INK, 14, 2)},var(--ak-color-surface);border:1px solid ${wash('accent', 45)};border-radius:0;box-shadow:none`,
  base: [
    ['.ak-shell', 'counter-reset:ak-sheet'],
    [
      '.ak-hero',
      `margin-bottom:${unit(2)};padding:${unit(6)} ${unit(5)} ${unit(5)};background:${brackets(INK, 36, 3)},var(--ak-color-background);border:1px dashed ${wash('accent', 60)}`,
    ],
    [
      EYEBROW_DASH,
      'width:14px;height:14px;background:transparent;border:2px solid currentColor;border-radius:50%',
    ],
    [TITLE, 'font-weight:600;letter-spacing:-.02em'],
    [LEDE, 'font-family:var(--ak-font-mono);font-size:.95rem'],
    [SECTION_HEAD, `border-top:1px dashed ${wash('accent', 70)}`],
    [
      SECTION_TAB,
      'counter-increment:ak-sheet;content:"SEC. " counter(ak-sheet,decimal-leading-zero);top:-.8em;width:auto;height:auto;padding:0 .7em;background:var(--ak-color-background);border:1px solid var(--ak-color-accent);color:var(--ak-color-accent);font:600 .66rem/1.6 var(--ak-font-mono);letter-spacing:.14em',
    ],
    [
      SECTION_TITLE,
      'font-family:var(--ak-font-mono);font-weight:600;text-transform:uppercase;letter-spacing:.02em',
    ],
    ['.ak-btn,.ak-badge,.ak-table-wrap,.ak-toolbar', 'border-radius:0'],
    ['.ak-table-wrap', `border-color:${wash('accent', 55)};box-shadow:none`],
    // A revision note under a hatched strip.
    [
      CALLOUT,
      `border:1px solid var(--ak-tone);border-radius:0;background:repeating-linear-gradient(135deg,var(--ak-tone) 0 3px,transparent 3px 8px) top/100% 11px no-repeat,var(--ak-color-surface);padding-top:${unit(3.5)}`,
    ],
    [
      CALLOUT_GLYPH,
      `top:${unit(3.5)};border-radius:0;background:transparent;color:var(--ak-tone);border:1.5px dashed var(--ak-tone);box-shadow:none`,
    ],
    [CALLOUT_LABEL, `color:${TONE_INK};font-family:var(--ak-font-mono);letter-spacing:.2em`],
    ...filledHead(INK, 'var(--ak-color-accent-contrast)'),
    [CODE_LABEL, 'font-family:var(--ak-font-mono);text-transform:uppercase;letter-spacing:.1em'],
    [LEAD_COMPARE, `background:${brackets(INK, 14, 2)},${blend('accent', 8)}`],
    ['th,td', `border-right:1px solid ${wash('accent', 18)}`],
    [
      'thead th',
      `color:var(--ak-color-accent);background:${blend('accent', 9)};border-bottom:1px solid var(--ak-color-accent)`,
    ],
  ],
  diagram: [
    [
      DIAGRAM,
      `background:${brackets(INK, 22, 2)},${grid(13, 16)},var(--ak-color-surface);border:1px solid ${wash('accent', 45)};border-radius:0;box-shadow:none`,
    ],
    [DIAGRAM_NODE, 'border:1.5px solid var(--ak-color-accent);border-radius:0;box-shadow:none'],
    [`${DIAGRAM} .ak-flow-name`, 'font-family:var(--ak-font-mono);font-size:.9em'],
    [DIAGRAM_PILL, `border:1px dashed var(--ak-color-accent);border-radius:0;color:${INK}`],
    [DIAGRAM_WIRES, '--ak-wire:var(--ak-color-accent)'],
  ],
  chart: [
    ['.ak-chart .ak-chart-grid', `stroke:${wash('accent', 30)};stroke-dasharray:none`],
    ['.ak-chart .ak-chart-axis', 'stroke:var(--ak-color-accent)'],
    [
      '.ak-chart figcaption',
      'font-family:var(--ak-font-mono);font-size:.82rem;text-transform:uppercase;letter-spacing:.1em',
    ],
  ],
  kpi: [
    ['.ak-kpi-card', 'border-radius:0'],
    [
      '.ak-kpi-card .ak-kpi-value',
      'font-family:var(--ak-font-mono);font-weight:600;color:var(--ak-color-accent)',
    ],
    [
      '.ak-kpi-card .ak-kpi-label',
      `padding-bottom:.5em;border-bottom:1px dashed ${wash('accent', 50)}`,
    ],
  ],
  filter: [['.ak-filter-bar', 'border-radius:0']],
  narrow: [['.ak-hero', `padding:${unit(4)} ${unit(2.5)} ${unit(3)}`]],
});

/* Terminal: a phosphor screen. The scanlines stay on the title, so body text
   sits on a quiet ground in both schemes. */
const SCANLINES = `repeating-linear-gradient(0deg,${wash('accent', 7)} 0 1px,transparent 1px 3px)`;
const PHOSPHOR = skin('phosphor', {
  phone: { letter: 0.57 },
  tile: 'border-radius:0',
  ground: `radial-gradient(70rem 26rem at 50% 0%,${wash('accent', 10)},transparent 70%),var(--ak-color-background)`,
  panel: `background:${brackets(INK, 18, 3)},var(--ak-color-surface);border:1px dashed ${wash('accent', 28)};border-radius:0;box-shadow:none`,
  base: [
    [
      '.ak-hero',
      `margin-bottom:${unit(2)};padding:${unit(5)} 0 ${unit(4)};background:${SCANLINES};border-bottom:3px double var(--ak-color-accent)`,
    ],
    [EYEBROW_DASH, 'content:"$ ./";width:auto;height:auto;background:none'],
    [EYEBROW, 'gap:.1em;text-transform:none;font-size:.85rem'],
    [
      TITLE,
      `color:var(--ak-color-accent);text-shadow:0 0 14px ${wash('accent', 45)};letter-spacing:-.04em`,
    ],
    [`${TITLE}::after`, 'content:"\\2588";margin-left:.15em;font-size:.8em;opacity:.85'],
    [LEDE, 'color:var(--ak-color-text)'],
    [`${LEDE}::before`, 'content:"# ";color:var(--ak-color-accent)'],
    [SECTION_HEAD, `border-top:1px dashed var(--ak-color-accent)`],
    [SECTION_TAB, 'content:none'],
    [`${SECTION_TITLE}::before`, 'content:"## ";color:var(--ak-color-accent)'],
    ['.ak-btn,.ak-badge,.ak-table-wrap,.ak-toolbar', 'border-radius:0'],
    [
      CALLOUT,
      `border:1px dashed var(--ak-tone);border-radius:0;background:${tint(7)};padding-left:${unit(8.5)}`,
    ],
    [
      CALLOUT_GLYPH,
      `content:"[" var(--ak-glyph) "]";left:${unit(2.5)};width:auto;border-radius:0;background:none;box-shadow:none;color:var(--ak-tone);font-size:1rem`,
    ],
    [CALLOUT_LABEL, `color:${TONE_INK};text-transform:uppercase;letter-spacing:.2em`],
    [
      CODE,
      'border:1px solid var(--ak-color-accent);border-radius:0;background:var(--ak-color-surface)',
    ],
    [CODE_HEAD, 'border-bottom:1px dashed var(--ak-color-accent)'],
    [CODE_LABEL, 'color:var(--ak-color-accent)'],
    [CODE_MARK, 'content:"$ cat";width:auto;height:auto;border-radius:0;background:none'],
    [
      '.ak-table-wrap',
      `border:1px solid var(--ak-color-accent);box-shadow:4px 4px 0 ${wash('accent', 25)}`,
    ],
    [
      'thead th',
      `background:var(--ak-color-accent);color:var(--ak-color-accent-contrast);${EXACT}`,
    ],
    [LEAD_COMPARE, `background:${brackets(INK, 18, 3)},${blend('accent', 8)}`],
    ['th,td', `border-bottom-style:dashed`],
  ],
  // ASCII boxes: every node in square brackets.
  diagram: [
    [
      DIAGRAM,
      'background:var(--ak-color-surface);border:3px double var(--ak-color-accent);border-radius:0;box-shadow:none',
    ],
    [DIAGRAM_NODE, 'border:1px solid var(--ak-color-accent);border-radius:0;box-shadow:none'],
    [
      `${DIAGRAM} :is(.ak-flow-node,.ak-flow-map li > span) > .ak-flow-name::before`,
      'content:"[ ";color:var(--ak-color-accent)',
    ],
    [
      `${DIAGRAM} :is(.ak-flow-node,.ak-flow-map li > span) > .ak-flow-name::after`,
      'content:" ]";color:var(--ak-color-accent)',
    ],
    [DIAGRAM_PILL, `border:0;border-radius:0;color:${INK}`],
    [DIAGRAM_WIRES, '--ak-wire:var(--ak-color-accent)'],
  ],
  chart: [
    ['.ak-chart .ak-chart-grid', `stroke:${wash('accent', 35)};stroke-dasharray:2 4`],
    ['.ak-chart .ak-chart-line', 'stroke-width:2;stroke-linejoin:miter'],
    ['.ak-chart figcaption::before', 'content:"> ";color:var(--ak-color-accent)'],
  ],
  kpi: [
    ['.ak-kpi-card', 'border-radius:0'],
    [
      '.ak-kpi-card .ak-kpi-value',
      `color:var(--ak-color-accent);text-shadow:0 0 10px ${wash('accent', 40)}`,
    ],
    ['.ak-kpi-card .ak-kpi-label::before', 'content:"> "'],
  ],
  filter: [['.ak-filter-bar', 'border-radius:0']],
  print: [[TITLE, 'text-shadow:none']],
});

/* Data console: a dense instrument panel. Dot matrix, lit panel edges,
   segmented readouts and a status strip around the title. */
const READOUT: Rule[] = [
  [
    '.ak-kpi-card',
    `border-top:3px solid var(--ak-color-accent);border-radius:var(--ak-radius-small)`,
  ],
  [
    '.ak-kpi-card .ak-kpi-value',
    'font-family:var(--ak-font-mono);font-weight:600;color:var(--ak-color-accent);letter-spacing:-.05em',
  ],
  ['.ak-kpi-grid', 'gap:4px'],
];
const CONSOLE = skin('console', {
  phone: { size: 'calc(var(--ak-font-size-base) * 2.125)', always: true, gutter: 75, letter: 0.55 },
  ground: `radial-gradient(${wash('accent', 22)} 1px,transparent 1.6px) 0 0/18px 18px,var(--ak-color-background)`,
  base: [
    [
      `${PANELS},.ak-table-wrap`,
      `background-color:var(--ak-color-surface);border:1px solid ${blend('accent', 26, 'border')};border-radius:var(--ak-radius-small);box-shadow:inset 0 1px 0 ${wash('accent', 30)}`,
    ],
    [
      // Outranks the compact hero recipe, which drops the side padding.
      '.ak-main .ak-hero',
      `margin-bottom:${unit(1.5)};padding:${unit(3)} ${unit(3)};background:linear-gradient(90deg,${blend('accent', 16)},var(--ak-color-surface) 70%);border:1px solid ${blend('accent', 35, 'border')};border-left:8px solid var(--ak-color-accent);border-radius:var(--ak-radius-small)`,
    ],
    [
      EYEBROW_DASH,
      `width:9px;height:9px;border-radius:50%;box-shadow:0 0 0 4px ${wash('accent', 25)}`,
    ],
    [SECTION_HEAD, `border-top:2px solid ${blend('accent', 35, 'border')}`],
    [SECTION_TAB, 'width:100%;height:1px;opacity:.5'],
    [
      SECTION_TITLE,
      'font-family:var(--ak-font-mono);text-transform:uppercase;letter-spacing:.08em',
    ],
    [
      'thead th',
      `background:${blend('accent', 16)};color:var(--ak-color-text);border-bottom:2px solid var(--ak-color-accent)`,
    ],
    // An alarm strip: a lit lamp on a tinted header band.
    [
      CALLOUT,
      `border:1px solid ${'color-mix(in srgb,var(--ak-tone) 55%,var(--ak-color-border))'};border-radius:var(--ak-radius-small);background:linear-gradient(${tint(20)},${tint(20)}) top/100% 2.9rem no-repeat,var(--ak-color-surface);padding-top:${unit(1.75)}`,
    ],
    [
      CALLOUT_GLYPH,
      `top:${unit(1.5)};width:22px;height:22px;box-shadow:0 0 0 3px ${tint(35)},0 0 14px var(--ak-tone)`,
    ],
    [
      CALLOUT_LABEL,
      `color:${TONE_INK};margin-bottom:${unit(1.5)};font-family:var(--ak-font-mono);letter-spacing:.18em;text-transform:uppercase`,
    ],
    [
      CODE_HEAD,
      `background:${blend('accent', 12)};border-bottom-color:${blend('accent', 26, 'border')}`,
    ],
    [CODE_LABEL, 'font-family:var(--ak-font-mono);letter-spacing:.12em;text-transform:uppercase'],
  ],
  diagram: [
    [
      DIAGRAM,
      `background:radial-gradient(${wash('accent', 26)} 1px,transparent 1.6px) 0 0/14px 14px,var(--ak-color-background);border:1px solid ${blend('accent', 35, 'border')};border-radius:var(--ak-radius-small);box-shadow:inset 0 1px 0 ${wash('accent', 30)}`,
    ],
    [
      DIAGRAM_NODE,
      `border:1px solid ${blend('accent', 35, 'border')};border-top:3px solid var(--ak-color-accent);border-radius:var(--ak-radius-small)`,
    ],
    [`${DIAGRAM} .ak-flow-name`, 'font-family:var(--ak-font-mono);font-size:.88em'],
    [DIAGRAM_PILL, 'border-radius:var(--ak-radius-small)'],
  ],
  panel: `background-color:var(--ak-color-surface)`,
  chart: [
    [
      '.ak-chart',
      `border:1px solid ${blend('accent', 26, 'border')};border-radius:var(--ak-radius-small);box-shadow:none`,
    ],
    [
      '.ak-chart figcaption',
      `margin:${unit(-3)} ${unit(-3)} 0;padding:${unit(1)} ${unit(2)};background:${blend('accent', 12)};border-bottom:1px solid ${blend('accent', 26, 'border')};font:600 .74rem/1.6 var(--ak-font-mono);letter-spacing:.12em;text-transform:uppercase`,
    ],
  ],
  kpi: READOUT,
  narrow: [['.ak-main .ak-hero', `padding:${unit(2.5)} ${unit(2)}`]],
});

export const TECHNICAL_SKINS = { drafting: DRAFTING, phosphor: PHOSPHOR, console: CONSOLE };
