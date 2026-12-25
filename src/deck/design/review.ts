/**
 * Design checks of a deck that need no browser: contrast, density, reading
 * distance, hierarchy, brand consistency, pacing and cited sources. Every
 * finding is advice with a fix; what makes a deck invalid stays in `validate`.
 */

import { contrastRatio } from '../../audit/color-contrast.js';
import { inlinePlainText } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import { INVERTED, shapeFill, shapeInk } from '../accent-ink.js';
import {
  type ResolvedDeck,
  type ResolvedObject,
  type ResolvedSlide,
  resolveDeck,
} from '../geometry.js';
import { mixHex, rolesOn } from '../series-colors.js';
import { textInk } from '../text-ink.js';
import { fontFromStack } from '../text-metrics.js';
import type { ColorRole, DeckDocument, Slide } from '../types.js';
import { logoBox } from './brand.js';

export interface DesignFinding {
  rule: string;
  severity: 'warning';
  objects: string[];
  /** The slide the finding is about; absent for the whole deck. */
  slide?: string;
  message: string;
  fix: string;
}

export const DESIGN_LIMITS = {
  /** Words on one slide before it is read instead of heard. */
  words: 60,
  // The outline composer's agenda holds eight.
  listItems: 8,
  /** 18 units are 27 px at 1920x1080. */
  textSize: 18,
  smallPrintSize: 14,
  titleRatio: 1.25,
  slideSeconds: 180,
  shortSlideSeconds: 10,
  wordsPerMinute: 170,
} as const;

/** Slots whose text is a label beside the message. */
const SMALL_PRINT = new Set(['kicker', 'footer', 'caption', 'attribution']);
const HEADINGS = new Set(['title', 'quote']);
const STATUS = new Set<string>(['info', 'success', 'warning', 'danger']);

const words = (text: string): number =>
  text.split(/\s+/u).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

const plain = (value: unknown): string => inlinePlainText(value as JsonValue) ?? '';

function objectWords(object: ResolvedObject): number {
  if (object.source.type === 'table') {
    const { columns, rows } = object.source;
    return words([...columns, ...rows.flat()].join(' '));
  }
  return (object.text?.paragraphs ?? []).reduce((n, p) => n + words(plain(p.text)), 0);
}

/** The colour words of a role are painted in on a slide's own background. */
function inkOn(colors: Record<ColorRole, string>, slide: ColorRole, role: ColorRole): string {
  if (!INVERTED.includes(slide) && (role === 'muted' || role === 'accent')) {
    const mixed = textInk(colors, slide, role);
    return mixed === 'text' ? colors.text : (mixed ?? colors[role]);
  }
  return shapeInk(colors, slide, 'none', role, true).ink;
}

type Frame = ResolvedObject['frame'];

/** The upright box around a frame, turned or not. */
function bounds({ x, y, w, h, rotation }: Frame): { x: number; y: number; w: number; h: number } {
  const turn = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
  const wide = w * cos + h * sin;
  const high = w * sin + h * cos;
  return { x: x + (w - wide) / 2, y: y + (h - high) / 2, w: wide, h: high };
}

/** Whether two boxes share some area. */
const meets = (a: Frame | ReturnType<typeof bounds>, b: typeof a): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The fill of a comparison column's card, which its layout paints under the words. */
function card(
  colors: Record<ColorRole, string>,
  layout: string,
  slot: string | undefined,
): string | undefined {
  if (layout !== 'comparison') return undefined;
  if (slot === 'left') return colors.surface;
  return slot === 'right' ? mixHex(colors.accent, colors.surface, 9) : undefined;
}

/**
 * The colour of words and the colour of the topmost fill under them. There is
 * none where a picture, a drawing or a shape that only partly covers the words
 * lies beneath, since no ratio can be claimed there.
 */
function inkAndGround(
  colors: Record<ColorRole, string>,
  slide: ResolvedSlide,
  object: ResolvedObject,
  color: ColorRole,
  beneath: readonly ResolvedObject[],
): [string, string] | undefined {
  const own = card(colors, slide.layout, object.slot);
  if (own !== undefined) {
    // A card takes the page's own palette back on an inverted slide.
    const page = INVERTED.includes(slide.background) ? 'background' : slide.background;
    return [inkOn(colors, page, color), own];
  }
  const ink = inkOn(colors, slide.background, color);
  const words = bounds(object.frame);
  for (let i = beneath.length - 1; i >= 0; i -= 1) {
    const under = beneath[i] as ResolvedObject;
    if (!meets(words, bounds(under.frame))) continue;
    const { source } = under;
    if (source.type === 'text') continue;
    if (source.type !== 'shape') return undefined;
    const fill = source.fill ?? 'accent';
    if (fill === 'none' || source.shape === 'line' || source.shape === 'arrow') continue;
    const box = under.frame;
    const covers =
      (source.shape === 'rect' || source.shape === 'round-rect') &&
      box.rotation === 0 &&
      box.x <= words.x &&
      box.y <= words.y &&
      box.x + box.w >= words.x + words.w &&
      box.y + box.h >= words.y + words.h;
    return covers ? [ink, shapeFill(colors, slide.background, fill)] : undefined;
  }
  return [ink, rolesOn(colors, slide.background).background];
}

/** The contrast of an object's words in each scheme where one can be claimed. */
function ratiosOf(
  theme: ResolvedDeck['theme'],
  slide: ResolvedSlide,
  object: ResolvedObject,
  visible: readonly ResolvedObject[],
): { scheme: 'light' | 'dark'; ratio: number }[] {
  const { text } = object;
  if (text === undefined || object.type !== 'text') return [];
  const beneath = visible.slice(0, visible.indexOf(object));
  return (['light', 'dark'] as const).flatMap((scheme) => {
    const pair = inkAndGround(theme[scheme], slide, object, text.color, beneath);
    return pair === undefined ? [] : [{ scheme, ratio: contrastRatio(...pair) }];
  });
}

/** The lower of an object's contrasts over the schemes; `undefined` where none is claimed. */
export function worstContrast(deck: DeckDocument, id: string): number | undefined {
  const resolved = resolveDeck(deck);
  for (const slide of resolved.slides) {
    const visible = slide.objects.filter((o) => !o.hidden);
    const object = visible.find((o) => o.id === id);
    if (object === undefined) continue;
    const ratios = ratiosOf(resolved.theme, slide, object, visible).map((r) => r.ratio);
    return ratios.length === 0 ? undefined : Math.min(...ratios);
  }
  return undefined;
}

type Report = (rule: string, objects: string[], message: string, fix: string) => void;

function checkText(
  slide: ResolvedSlide,
  theme: ResolvedDeck['theme'],
  visible: ResolvedObject[],
  report: Report,
): void {
  for (const object of visible) {
    const { text, id } = object;
    const size = text?.fontSize ?? object.table?.fontSize;
    if (size === undefined) continue;
    const least = SMALL_PRINT.has(object.slot ?? '')
      ? DESIGN_LIMITS.smallPrintSize
      : DESIGN_LIMITS.textSize;
    if (size < least) {
      report(
        'design/distance-readability',
        [id],
        `"${id}" is set at ${size} units; the back of a room needs at least ${least}`,
        'shorten it, give it more room, or remove its fontSize',
      );
    }
    if (text === undefined || object.type !== 'text') continue;
    const large = text.fontSize >= 32 || (text.weight === 700 && text.fontSize >= 24);
    const needed = large ? 3 : 4.5;
    for (const { scheme, ratio } of ratiosOf(theme, slide, object, visible)) {
      if (ratio >= needed) continue;
      report(
        'design/contrast',
        [id],
        `"${id}" has a contrast of ${ratio.toFixed(1)}:1 in the ${scheme} scheme, under ${needed}:1`,
        'remove its color, change the slide background, or correct the palette',
      );
      break;
    }
  }
}

function checkSlide(
  slide: ResolvedSlide,
  authored: Slide,
  deck: DeckDocument,
  theme: ResolvedDeck['theme'],
  report: Report,
): void {
  const visible = slide.objects.filter((o) => !o.hidden);
  checkText(slide, theme, visible, report);

  const count = visible.reduce((n, o) => n + objectWords(o), 0);
  const items = Math.max(
    0,
    ...visible.map((o) => o.text?.paragraphs.filter((p) => p.level !== undefined).length ?? 0),
  );
  if (count > DESIGN_LIMITS.words || items > DESIGN_LIMITS.listItems) {
    report(
      'design/density',
      [],
      `${count} words and ${items} list items; aim for ${DESIGN_LIMITS.words} words and ${DESIGN_LIMITS.listItems} items at most`,
      'move detail to the speaker notes, or split the slide',
    );
  }

  const heading = visible.find((o) => o.text !== undefined && HEADINGS.has(o.slot ?? ''));
  if (heading === undefined) {
    if (slide.layout !== 'blank' && visible.length > 0) {
      report('design/hierarchy', [], 'the slide has no title to read first', 'add a short title');
    }
  } else {
    const rival = visible.find(
      (o) =>
        o !== heading &&
        o.type === 'text' &&
        o.slot !== 'metrics' &&
        (o.text?.fontSize ?? 0) * DESIGN_LIMITS.titleRatio > (heading.text?.fontSize ?? 0),
    );
    if (rival !== undefined) {
      report(
        'design/hierarchy',
        [heading.id, rival.id],
        `"${rival.id}" is nearly as large as the title "${heading.id}"`,
        'keep the title at least a quarter larger than other text',
      );
    }
  }

  const box = deck.brand?.logos?.length ? logoBox(slide.layout) : undefined;
  if (box !== undefined) {
    const covering = visible.filter((o) => meets(bounds(o.frame), { ...box, rotation: 0 }));
    if (covering.length > 0) {
      report(
        'design/logo-overlap',
        covering.map((o) => o.id),
        'content shares the place of the logo, which is drawn over it',
        'move it clear of the logo, or check that the logo reads on it',
      );
    }
  }

  if (deck.brand !== undefined) {
    const off = visible.filter((o) => {
      const source = o.source as { color?: string; fill?: string; stroke?: string };
      return [source.color, source.fill, source.stroke].some((role) => STATUS.has(role ?? ''));
    });
    if (off.length > 0) {
      report(
        'design/brand-colour',
        off.map((o) => o.id),
        'status colours are used as decoration on a branded deck',
        'use accent, text or muted unless the colour says success, warning or danger',
      );
    }
  }

  const figures = visible.filter(
    (o) => o.type === 'chart' || o.type === 'table' || o.type === 'block',
  );
  if ((figures.length > 0 || authored.layout === 'kpi') && !authored.sources?.length) {
    report(
      'design/unsourced',
      figures.map((o) => o.id),
      'figures are shown with no source on the slide record',
      'add `sources` naming where the data came from',
    );
  }
}

function checkPacing(slide: Slide, timed: boolean, report: Report): void {
  if (!timed) return;
  const seconds = slide.duration;
  if (seconds === undefined) {
    report('design/pacing', [], 'no time is set while other slides have one', 'set `duration`');
    return;
  }
  const spoken = words(slide.notes ?? '');
  const rate = Math.round(spoken / (seconds / 60));
  if (seconds > DESIGN_LIMITS.slideSeconds) {
    report('design/pacing', [], `${seconds} s on one slide`, 'split it, or give time to another');
  } else if (seconds < DESIGN_LIMITS.shortSlideSeconds) {
    report('design/pacing', [], `${seconds} s is too short to take in`, 'merge it or give it time');
  } else if (rate > DESIGN_LIMITS.wordsPerMinute) {
    report(
      'design/pacing',
      [],
      `the notes need ${rate} words a minute in ${seconds} s`,
      'shorten the notes or give the slide more time',
    );
  }
}

function checkBrand(deck: DeckDocument, report: Report): void {
  const { brand } = deck;
  if (brand === undefined) return;
  const pairs: [ColorRole, ColorRole, number][] = [
    ['text', 'background', 4.5],
    ['muted', 'background', 4.5],
    ['accent-contrast', 'accent', 4.5],
    ['accent', 'background', 3],
  ];
  for (const scheme of ['light', 'dark'] as const) {
    for (const [ink, under, needed] of pairs) {
      const ratio = contrastRatio(brand.palette[scheme][ink], brand.palette[scheme][under]);
      if (ratio >= needed) continue;
      report(
        'design/brand-contrast',
        [],
        `the brand's ${scheme} ${ink} on ${under} is ${ratio.toFixed(1)}:1, under ${needed}:1`,
        `darken or lighten brand.palette.${scheme}.${ink}`,
      );
    }
  }
  for (const key of ['heading', 'body'] as const) {
    if (fontFromStack(brand[key]).measured) continue;
    report(
      'design/brand-font',
      [],
      `the brand's ${key} face "${fontFromStack(brand[key]).family}" is not embedded; a screen without it shows another`,
      'name a bundled face such as "AK Geist", or make sure the presenting computer has it',
    );
  }
  if (!brand.logos?.length) {
    report('design/brand-logo', [], 'the brand kit has no logo to draw', 'import a logo');
  }
}

/** Findings for the slides an audience sees, in slide order, then the deck's. */
export function reviewDesign(deck: DeckDocument): DesignFinding[] {
  const resolved = resolveDeck(deck);
  const findings: DesignFinding[] = [];
  const reportFor =
    (slide?: string): Report =>
    (rule, objects, message, fix) => {
      findings.push({
        rule,
        severity: 'warning',
        objects,
        ...(slide === undefined ? {} : { slide }),
        message: slide === undefined ? message : `slide "${slide}": ${message}`,
        fix,
      });
    };
  checkBrand(deck, reportFor());
  const timed = deck.slides.some((s) => s.duration !== undefined);
  deck.slides.forEach((authored, i) => {
    if (authored.hidden === true) return;
    const slide = resolved.slides[i] as ResolvedSlide;
    const report = reportFor(slide.id);
    checkSlide(slide, authored, deck, resolved.theme, report);
    checkPacing(authored, timed, report);
  });
  return findings;
}
