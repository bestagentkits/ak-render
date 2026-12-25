/**
 * Three looks of one brief: the deck as written, one with its titles in a side
 * column and one with centred titles and inverted section slides. The two new
 * looks use deck-local layouts built from the same slots as the built-in ones,
 * picked per slide by what it holds. Words, numbers, pictures, notes and
 * sources are the same in all three. A slide keeps its own layout where it was
 * placed or locked by hand, or where the new one would fit it worse.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { isRenderError } from '../../errors.js';
import { type CompileDeckOptions, compileDeck } from '../html/compile.js';
import { withDeckIds } from '../identity.js';
import type { DeckDocument, DeckObjectType as ObjectType, Slide } from '../types.js';
import { validateDeck } from '../validate.js';
import type { DeckLayout } from './design-schema.js';

export interface DeckVariant {
  name: 'stacked' | 'split' | 'spotlight';
  summary: string;
  deck: DeckDocument;
  /** Slides whose composition differs from the deck as written. */
  changed: string[];
}

export interface DeckVariants {
  ok: boolean;
  diagnostics: Diagnostic[];
  variants: DeckVariant[];
}

export function deckVariants(input: unknown, options: CompileDeckOptions = {}): DeckVariants {
  const checked = validateDeck(input, options);
  if (checked.deck === undefined) {
    return { ok: false, diagnostics: checked.diagnostics, variants: [] };
  }
  const deck = withDeckIds(checked.deck);
  return {
    ok: true,
    diagnostics: checked.diagnostics,
    variants: [
      { name: 'stacked', summary: 'Titles over their content, as written', deck, changed: [] },
      restyle(deck, SPLIT, options),
      restyle(deck, SPOTLIGHT, options),
    ],
  };
}

type SlotDef = DeckLayout['slots'][number];

const TEXT: ObjectType[] = ['text'];
const ANY: ObjectType[] = ['text', 'image', 'shape', 'table', 'chart', 'block'];
const VISUAL: ObjectType[] = ['chart', 'table', 'image', 'block', 'shape'];

function slot(
  name: string,
  [x, y, w, h]: [number, number, number, number],
  accepts: ObjectType[],
  textStyle: NonNullable<SlotDef['textStyle']> = {},
): SlotDef {
  return { name, box: { x, y, w, h }, accepts, flow: 'column', textStyle };
}

const head = (
  size: number,
  minSize: number,
  extra: NonNullable<SlotDef['textStyle']> = {},
): NonNullable<SlotDef['textStyle']> => ({
  font: 'heading',
  weight: 700,
  lineHeight: 1.15,
  size,
  minSize,
  ...extra,
});

const layout = (name: string, summary: string, slots: SlotDef[]): DeckLayout => ({
  name,
  summary,
  slots,
});

interface Look {
  name: DeckVariant['name'];
  summary: string;
  layouts: DeckLayout[];
  /** The layout for a slide, or `undefined` to keep its own. */
  pick: (slide: Slide) => string | undefined;
  background: (slide: Slide) => Slide['background'];
}

const SPLIT: Look = {
  name: 'split',
  summary: 'Titles in a left column, content to the right',
  layouts: [
    layout('side-title', 'Title column beside one content area', [
      slot('title', [80, 96, 340, 480], TEXT, head(40, 28)),
      slot('body', [480, 96, 720, 552], ANY),
    ]),
    layout('side-figure', 'Title and caption column beside one figure', [
      slot('title', [80, 96, 320, 320], TEXT, head(36, 24)),
      slot('chart', [448, 96, 752, 544], VISUAL),
      slot('caption', [80, 440, 320, 200], TEXT, { size: 18, minSize: 14, color: 'muted' }),
    ]),
  ],
  pick: (slide) =>
    slide.layout === 'title-content' || slide.layout === 'agenda'
      ? 'side-title'
      : slide.layout === 'chart'
        ? 'side-figure'
        : undefined,
  background: (slide) => slide.background,
};

const SPOTLIGHT: Look = {
  name: 'spotlight',
  summary: 'Centred titles, wide figures and inverted section slides',
  layouts: [
    layout('centred-title', 'Centred title over a centred column', [
      slot('title', [80, 64, 1120, 120], TEXT, head(44, 28, { align: 'center', valign: 'bottom' })),
      slot('body', [200, 224, 880, 424], ANY, { size: 28, minSize: 20 }),
    ]),
    layout('wide-figure', 'Centred title over a figure and its caption', [
      slot('title', [80, 56, 1120, 88], TEXT, head(36, 24, { align: 'center', valign: 'bottom' })),
      slot('chart', [80, 168, 1120, 448], VISUAL),
      slot('caption', [80, 628, 1120, 36], TEXT, {
        size: 18,
        minSize: 14,
        color: 'muted',
        align: 'center',
      }),
    ]),
  ],
  pick: (slide) =>
    slide.layout === 'title-content' || slide.layout === 'agenda'
      ? 'centred-title'
      : slide.layout === 'chart'
        ? 'wide-figure'
        : undefined,
  background: (slide) =>
    slide.layout === 'section' || slide.layout === 'closing' ? 'text' : slide.background,
};

/** What may be cut or covered; a new composition must not add to it. */
const FIT_RULES = /overflow|likely-cut|text-tight|overlap|slot-full|frame-text-small/u;

/** How many such findings one slide has when compiled alone. */
function risks(deck: DeckDocument, slide: Slide, options: CompileDeckOptions): number {
  const alone = { ...deck, slides: [slide] };
  try {
    return compileDeck(alone, { ...options, allowOverflow: true }).diagnostics.filter((d) =>
      FIT_RULES.test(String(d.details?.rule)),
    ).length;
  } catch (error) {
    if (!isRenderError(error)) throw error;
    return Number.POSITIVE_INFINITY;
  }
}

function restyle(deck: DeckDocument, look: Look, options: CompileDeckOptions): DeckVariant {
  const own = deck.layouts ?? [];
  const names = new Set(own.map((entry) => entry.name));
  const added = look.layouts.filter((entry) => !names.has(entry.name));
  const layouts = [...own, ...added];
  const changed: string[] = [];
  const slides = deck.slides.map((slide) => {
    const objects = slide.objects ?? [];
    if (slide.hidden === true || objects.some((o) => o.frame !== undefined || o.locks?.length)) {
      return slide;
    }
    const layoutName = look.pick(slide);
    // A logo is one picture: it cannot be known to show on an inverted slide.
    const background = deck.brand?.logos?.length ? slide.background : look.background(slide);
    if (layoutName === undefined && background === slide.background) return slide;
    const next: Slide = {
      ...slide,
      ...(layoutName === undefined ? {} : { layout: layoutName }),
      ...(background === undefined ? {} : { background }),
    };
    if (risks({ ...deck, layouts }, next, options) > risks(deck, slide, options)) return slide;
    changed.push(slide.id as string);
    return next;
  });
  const used = new Set(slides.map((slide) => slide.layout));
  const kept = layouts.filter((entry) => names.has(entry.name) || used.has(entry.name));
  return {
    name: look.name,
    summary: look.summary,
    deck: { ...deck, ...(kept.length === 0 ? {} : { layouts: kept }), slides },
    changed,
  };
}
