/**
 * Slide text is read across a room. The page's widgets set meta text well under
 * their body size, so a slide raises each of those: at 1920x1080 running text
 * and code are at least 24 px and every label at least 20 px. Widgets are drawn
 * at a zoom of 1 or more, so the sizes here hold at every step.
 */

/** Stage px: 24 px at 1920x1080. */
export const BODY_FLOOR = 16;
/** Stage px: a little over 20 px at 1920x1080. */
export const LABEL_FLOOR = 13.5;

/** Running text and code the page sets below its body size. */
const BODY = [
  '.ak-caption',
  'pre',
  'code',
  'td:is(.ak-add,.ak-del,.ak-zero)',
  '.ak-tree-summary li',
  '.ak-tree-summary strong',
  '.ak-tree-name',
  '.ak-tree-note',
  '.ak-roadmap-item-title',
  '.ak-tests-name',
  '.ak-tests-message',
  '.ak-schema-name',
  '.ak-schema-desc',
];

/** Headings of cells, fields and columns, and the small facts beside content. */
const LABELS = [
  '.ak-label',
  '.ak-code-lang',
  '.ak-badge',
  '.ak-kbd kbd',
  '.ak-stat dt',
  '.ak-kv dt',
  'thead th',
  '.ak-timeline time',
  '.ak-quote cite',
  '.ak-terminal-title',
  '.ak-tests dt',
  '.ak-api-method',
  '.ak-api-required',
  '.ak-api-heading',
  '.ak-tree-status',
  '.ak-kanban-col-head span',
  '.ak-kanban-owner',
  '.ak-roadmap-period',
  '.ak-roadmap-when',
  '.ak-roadmap-status',
  '.ak-plan-period',
  '.ak-avatar',
  '.ak-testimonial-role',
  '.ak-ref-meta',
  '.ak-breakdown-share',
  '.ak-tests-suite-counts',
  '.ak-schema-type',
  '.ak-3d-num',
];

const rule = (selectors: readonly string[], size: number): string =>
  `${selectors.map((selector) => `.ak-obj .ak-widget ${selector}`).join(',')}{font-size:${size}px}`;

export const TYPE_FLOOR_CSS = `${rule(BODY, BODY_FLOOR)}
.ak-obj .ak-widget pre :is(code,span){font-size:inherit}
${rule(LABELS, LABEL_FLOOR)}`;
