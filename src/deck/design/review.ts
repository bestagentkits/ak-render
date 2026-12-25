/**
 * Design checks of a deck that need no browser: contrast, density, reading
 * distance, hierarchy, brand consistency, pacing and cited sources. Every
 * finding is advice with a fix; what makes a deck invalid stays in `validate`.
 */

import { contrastRatio } from '../../audit/color-contrast.js';
import { inlinePlainText } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import { INVERTED, shapeInk } from '../accent-ink.js';
import {
  type ResolvedDeck,
  type ResolvedObject,
  type ResolvedSlide,
  resolveDeck,
} from '../geometry.js';
import { rolesOn } from '../series-colors.js';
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
    for (const scheme of ['light', 'dark'] as const) {
      const colors = theme[scheme];
      const ratio = contrastRatio(
        inkOn(colors, slide.background, text.color),
        rolesOn(colors, slide.background).background,
      );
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
    const covering = visible.filter(
      (o) =>
        o.type !== 'shape' &&
        o.type !== 'image' &&
        o.frame.x < box.x + box.w &&
        box.x < o.frame.x + o.frame.w &&
        o.frame.y < box.y + box.h &&
        box.y < o.frame.y + o.frame.h,
    );
    if (covering.length > 0) {
      report(
        'design/logo-overlap',
        covering.map((o) => o.id),
        'content reaches into the place of the logo',
        'move it clear of the logo, or remove its frame',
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
