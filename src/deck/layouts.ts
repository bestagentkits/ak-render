/**
 * Slide layouts: named, ordered slots on the 1280 x 720 stage.
 *
 * Slot order is the default reading order. Several objects in one slot share it
 * equally, down (`column`) or across (`row`).
 */

import type { DeckLayout } from './design/design-schema.js';
import type { Box } from './stage.js';
import { type ColorRole, type DeckObjectType, OBJECT_TYPES, type TextAlign } from './types.js';

export interface TextStyle {
  font: 'heading' | 'body';
  /** Preferred size in stage units. */
  size: number;
  /** Smallest size auto-fit may use; below it the text is reported as overflow. */
  minSize: number;
  weight: 400 | 700;
  /** Multiple of the size. */
  lineHeight: number;
  align: TextAlign;
  valign: 'top' | 'middle' | 'bottom';
  color: ColorRole;
  /** How paragraphs after the first are set, where they are captions under it. */
  detail?: { size: (first: number) => number; lineHeight: number };
}

export interface Slot {
  name: string;
  box: Box;
  accepts: readonly DeckObjectType[];
  flow: 'column' | 'row';
  textStyle: TextStyle;
}

export interface Layout {
  name: string;
  summary: string;
  slots: readonly Slot[];
}

/**
 * The words under a key figure: a share of the figure's size, never under 24 px
 * at 1920x1080. The stylesheet and the PowerPoint export draw the same size.
 */
export const CAPTION = { scale: 0.36, min: 16, lineHeight: 1.35 } as const;
export const captionSize = (figure: number): number =>
  Math.max(CAPTION.min, figure * CAPTION.scale);

export const BODY_STYLE: TextStyle = {
  font: 'body',
  size: 24,
  minSize: 18,
  weight: 400,
  lineHeight: 1.3,
  align: 'left',
  valign: 'top',
  color: 'text',
};

const TEXT: readonly DeckObjectType[] = ['text'];
const ANY: readonly DeckObjectType[] = OBJECT_TYPES;
const VISUAL: readonly DeckObjectType[] = ['chart', 'table', 'image', 'block', 'shape'];

function slot(
  name: string,
  [x, y, w, h]: [number, number, number, number],
  accepts: readonly DeckObjectType[],
  style: Partial<TextStyle> = {},
  flow: 'column' | 'row' = 'column',
): Slot {
  return { name, box: { x, y, w, h }, accepts, flow, textStyle: { ...BODY_STYLE, ...style } };
}

const heading = (
  size: number,
  minSize: number,
  extra: Partial<TextStyle> = {},
): Partial<TextStyle> => ({
  font: 'heading',
  weight: 700,
  lineHeight: 1.15,
  size,
  minSize,
  ...extra,
});
const muted = (
  size: number,
  minSize: number,
  extra: Partial<TextStyle> = {},
): Partial<TextStyle> => ({
  size,
  minSize,
  color: 'muted',
  ...extra,
});

/** The line above a cover or section title. */
const kicker = (): Partial<TextStyle> => ({
  size: 20,
  minSize: 16,
  weight: 700,
  color: 'accent',
  valign: 'bottom',
});

const TITLE = slot('title', [80, 56, 1120, 112], TEXT, heading(40, 28, { valign: 'bottom' }));

const layout = (name: string, summary: string, slots: Slot[]): Layout => ({ name, summary, slots });

export const LAYOUTS: readonly Layout[] = [
  layout('cover', 'Opening title with kicker, subtitle and footer', [
    slot('kicker', [80, 144, 1120, 40], TEXT, kicker()),
    slot('title', [80, 200, 1120, 232], TEXT, heading(64, 40, { valign: 'bottom' })),
    slot('subtitle', [80, 456, 1120, 96], TEXT, muted(26, 20)),
    slot('footer', [80, 632, 1120, 32], TEXT, muted(16, 14)),
  ]),
  layout('section', 'Section divider', [
    slot('kicker', [80, 176, 1120, 40], TEXT, kicker()),
    slot('title', [80, 232, 1120, 200], TEXT, heading(56, 36, { valign: 'bottom' })),
    slot('subtitle', [80, 456, 1120, 96], TEXT, muted(24, 18)),
  ]),
  layout('agenda', 'Title over a list of topics', [
    TITLE,
    slot('body', [80, 200, 1120, 456], TEXT, { size: 28, minSize: 20 }),
  ]),
  layout('title-content', 'Title over one content area', [
    TITLE,
    slot('body', [80, 200, 1120, 456], ANY),
  ]),
  layout('comparison', 'Title over two equal columns', [
    TITLE,
    slot('left', [80, 200, 544, 456], ANY),
    slot('right', [656, 200, 544, 456], ANY),
  ]),
  layout('quote', 'A large quotation and its source', [
    slot(
      'quote',
      [160, 144, 960, 320],
      TEXT,
      heading(40, 28, { align: 'center', valign: 'bottom', lineHeight: 1.25 }),
    ),
    slot('attribution', [160, 496, 960, 48], TEXT, muted(20, 16, { align: 'center' })),
  ]),
  layout('image-story', 'Full-height picture beside title and text', [
    slot('title', [80, 80, 496, 216], TEXT, heading(40, 28, { valign: 'bottom' })),
    slot('body', [80, 320, 496, 336], ANY, { size: 22, minSize: 18 }),
    slot('media', [640, 0, 640, 720], VISUAL),
  ]),
  layout('kpi', 'Title, a row of key figures and a note', [
    TITLE,
    slot(
      'metrics',
      [80, 232, 1120, 224],
      ['text', 'block', 'shape'],
      heading(56, 32, {
        align: 'center',
        valign: 'middle',
        detail: { size: captionSize, lineHeight: CAPTION.lineHeight },
      }),
      'row',
    ),
    slot('body', [80, 496, 1120, 160], ANY, muted(22, 18, { align: 'center' })),
  ]),
  layout('chart', 'Title, one chart or table, caption', [
    TITLE,
    slot('chart', [80, 192, 1120, 416], VISUAL),
    slot('caption', [80, 624, 1120, 40], TEXT, muted(18, 14)),
  ]),
  layout('architecture', 'Title over a large diagram area', [
    TITLE,
    slot('diagram', [80, 192, 1120, 464], ANY, { align: 'center', valign: 'middle' }),
  ]),
  layout('process', 'Title, a row of steps and a note', [
    TITLE,
    slot(
      'steps',
      [80, 232, 1120, 240],
      ANY,
      { size: 22, minSize: 16, align: 'center', valign: 'middle' },
      'row',
    ),
    slot('body', [80, 504, 1120, 152], ANY),
  ]),
  layout('roadmap', 'Title over side-by-side phases', [
    TITLE,
    slot('phases', [80, 200, 1120, 456], ANY, { size: 20, minSize: 16 }, 'row'),
  ]),
  layout('closing', 'Closing message and next action', [
    slot(
      'title',
      [80, 176, 1120, 216],
      TEXT,
      heading(56, 36, { align: 'center', valign: 'bottom' }),
    ),
    slot('subtitle', [80, 416, 1120, 96], TEXT, muted(26, 20, { align: 'center' })),
    slot('body', [80, 536, 1120, 120], ANY, { align: 'center' }),
  ]),
  layout('blank', 'No slots; every object carries its own frame', []),
];

export const LAYOUT_NAMES: readonly string[] = LAYOUTS.map((entry) => entry.name);

/** A deck-local layout with every text style field filled in. */
export function completeLayout(local: DeckLayout): Layout {
  return {
    name: local.name,
    summary: local.summary ?? 'Deck layout',
    slots: local.slots.map((entry) => ({
      ...entry,
      textStyle: { ...BODY_STYLE, ...entry.textStyle },
    })),
  };
}

/** A built-in layout, else one the deck declares. Built-in names are never shadowed. */
export function getLayout(name: string, local?: readonly DeckLayout[]): Layout | undefined {
  const built = LAYOUTS.find((entry) => entry.name === name);
  if (built !== undefined) return built;
  const own = local?.find((entry) => entry.name === name);
  return own === undefined ? undefined : completeLayout(own);
}
