/**
 * The layout decoration of the web deck as native shapes behind the content,
 * in the same stage units. It comes from the theme, not from the author, so
 * what cannot be drawn is a notice and never a strict-mode loss.
 */

import { turnPoint } from '../freeform.js';
import { type ResolvedObject, type ResolvedSlide, TEXT_INSET } from '../geometry.js';
import { CARD, CARD_REACH, COMPARISON } from '../html/box-metrics.js';
import { CAPTION, captionSize } from '../layouts.js';
import { type Frame, toEmu } from '../stage.js';
import { createMeasurer } from '../text-metrics.js';
import type { ColorRole } from '../types.js';
import { alphaColorXml, ownSurface, type Palette, textColorXml } from './color.js';
import { cNvPr, geometry, xfrm } from './shapes.js';
import { points, type TextLook } from './text.js';
import { esc } from './xml.js';

export interface DecorationInput {
  slide: ResolvedSlide;
  layout: string;
  /** 1-based position in the file. */
  number: number;
  /** Whether PowerPoint's own slide number would say the same. */
  live: boolean;
  /** Count of section slides up to this one. */
  section: number;
  title: string;
  body: Parameters<typeof createMeasurer>[0];
  lang: string;
  palette: Palette;
  nextId: () => number;
}

export interface Decoration {
  xml: string;
  /** How the layout restyles the authored text, by object id. */
  looks: Map<string, TextLook>;
  /** Text written on a card with its own surface. */
  carded: ReadonlySet<string>;
  /** What the web deck also draws here and the file does not have. */
  undrawn: readonly string[];
}

const BARE = new Set(['cover', 'section', 'quote', 'closing', 'blank']);
const GLOW = 'soft radial glows';

const UNDRAWN: Readonly<Record<string, readonly string[]>> = {
  cover: [GLOW],
  quote: [GLOW],
  closing: [GLOW],
  agenda: ['the leading zero of the row numbers'],
  kpi: [GLOW],
};

type Box = readonly [x: number, y: number, w: number, h: number];

/** Accent rules that differ from the usual one above the title. */
const RULES: Readonly<Record<string, Box>> = {
  cover: [80, 110, 72, 6],
  section: [80, 152, 72, 6],
  closing: [604, 148, 72, 6],
  'image-story': [80, 64, 40, 4],
};
const USUAL_RULE: Box = [80, 40, 40, 4];

const two = (n: number): string => String(n).padStart(2, '0');

const at = (x: number, y: number, w: number, h: number): Frame => ({ x, y, w, h, rotation: 0 });

/** A shape drawn for an object, turned with it about the object's centre. */
function turnedWith(object: Frame, x: number, y: number, w: number, h: number): Frame {
  const { rotation } = object;
  if (rotation === 0) return at(x, y, w, h);
  const [cx, cy] = [object.x + object.w / 2, object.y + object.h / 2];
  const centre = turnPoint(x + w / 2 - cx, y + h / 2 - cy, rotation);
  return { x: cx + centre.x - w / 2, y: cy + centre.y - h / 2, w, h, rotation };
}

export function decorationXml(input: DecorationInput): Decoration {
  const { slide, layout, palette } = input;
  const parts: string[] = [];
  const looks = new Map<string, TextLook>();
  const carded = new Set<string>();
  // A filled slide carries no wash, which would take contrast from its words.
  const filled = ['accent', 'muted', 'text'].includes(slide.background);

  const colour = (role: ColorRole, alpha = 100) => alphaColorXml(role, palette, alpha);
  const solid = (role: ColorRole, alpha?: number) =>
    `<a:solidFill>${colour(role, alpha)}</a:solidFill>`;
  const ink = (role: ColorRole) => `<a:solidFill>${textColorXml(role, palette)}</a:solidFill>`;
  /** `stops` are percentages of position and opacity; `angle` as in DrawingML. */
  const gradient = (role: ColorRole, angle: number, stops: readonly [number, number][]) =>
    `<a:gradFill rotWithShape="1"><a:gsLst>${stops
      .map(([pos, alpha]) => `<a:gs pos="${pos * 1000}">${colour(role, alpha)}</a:gs>`)
      .join('')}</a:gsLst><a:lin ang="${angle * 60_000}" scaled="0"/></a:gradFill>`;

  const add = (
    name: string,
    frame: Frame,
    fill: string,
    options: { preset?: string; line?: string; text?: string } = {},
  ) => {
    const id = input.nextId();
    const identity = cNvPr({ nvId: id, name: `Decoration ${id} ${name}`, decorative: true });
    parts.push(
      `<p:sp><p:nvSpPr>${identity}<p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(frame)}${geometry(options.preset ?? 'rect')}${fill}${options.line ?? '<a:ln><a:noFill/></a:ln>'}</p:spPr>${options.text ?? ''}</p:sp>`,
    );
  };

  interface Words {
    size: number;
    fill: string;
    align?: 'l' | 'ctr' | 'r';
    bold?: boolean;
    heading?: boolean;
    spacing?: number;
    /** A live slide number instead of fixed text. */
    number?: boolean;
  }
  const words = (value: string, style: Words): string => {
    const spacing = style.spacing === undefined ? '' : ` spc="${points(style.spacing)}"`;
    const props = `lang="${input.lang}" sz="${points(style.size)}" b="${style.bold ? 1 : 0}"${spacing} dirty="0"`;
    const face = `${style.fill}<a:latin typeface="${style.heading ? '+mj' : '+mn'}-lt"/>`;
    const tag = style.number
      ? 'a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"'
      : 'a:r';
    const run = `<${tag}><a:rPr ${props}>${face}</a:rPr><a:t>${esc(value)}</a:t></${style.number ? 'a:fld' : 'a:r'}>`;
    return `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${style.align ?? 'l'}"/>${run}</a:p></p:txBody>`;
  };
  const label = (name: string, frame: Frame, value: string, style: Words) =>
    add(name, frame, '<a:noFill/>', { text: words(value, style) });
  const rounded = (name: string, frame: Frame, fill: string) =>
    add(name, frame, fill, { preset: 'roundRect' });
  const ring = (name: string, frame: Frame, width: number, alpha: number) =>
    add(name, frame, '<a:noFill/>', {
      preset: 'ellipse',
      line: `<a:ln w="${toEmu(width)}">${solid('accent', alpha)}</a:ln>`,
    });

  if (layout === 'section' && !filled) {
    const stops: [number, number][] = [
      [0, 16],
      [46, 3],
      [70, 0],
      [100, 0],
    ];
    add('wash', at(0, 0, 1280, 720), gradient('accent', 22, stops));
  }
  if (layout === 'cover') {
    // Two soft rings outside the circle, widest first.
    ring('halo', at(770, -290, 780, 780), 160, 3);
    ring('halo', at(814, -246, 692, 692), 72, 5);
    ring('circle', at(850, -210, 620, 620), 1, 28);
  }
  if (layout === 'closing') ring('circle', at(280, 430, 720, 720), 1, 28);

  const rule = RULES[layout] ?? (BARE.has(layout) ? undefined : USUAL_RULE);
  if (rule !== undefined) rounded('rule', at(...rule), solid('accent'));

  if (layout === 'section' && !filled) {
    // The web fades this figure downwards; gradient text does not render everywhere.
    label('number', at(624, 40, 600, 300), two(input.section), {
      size: 300,
      fill: solid('accent', 18),
      align: 'r',
      bold: true,
      heading: true,
    });
  }

  const inSlot = (name: string): ResolvedObject[] =>
    slide.objects.filter((o) => o.slot === name && !o.hidden);
  if (layout === 'quote') {
    label('mark', at(0, 40, 1280, 200), '\u201c', {
      size: 200,
      fill: solid('accent', 42),
      align: 'ctr',
      bold: true,
      heading: true,
    });
    for (const { frame } of inSlot('attribution')) {
      const bar = turnedWith(frame, frame.x + frame.w / 2 - 20, frame.y - 8, 40, 3);
      rounded('bar', bar, solid('accent'));
    }
  }
  /** Text objects of a slot, the ones a theme restyles. */
  const textIn = (name: string) => inSlot(name).filter((o) => o.source.type === 'text');
  /** The heading over muted detail of a process step or roadmap phase. */
  const headed = (object: ResolvedObject, top?: number): TextLook => {
    const size = Math.max(CARD.min, (object.text?.fontSize ?? 0) * CARD.scale);
    return {
      ...(top === undefined ? {} : { top }),
      anchorTop: true,
      paragraph: (i) =>
        i === 0
          ? { bold: true, font: '+mj' }
          : { size, bold: false, font: '+mn', color: 'muted', before: size * 0.6 },
    };
  };
  /** A shape's label takes the same heading as a text step or phase. */
  const headShapes = (slot: string) => {
    for (const object of inSlot(slot).filter((o) => o.source.type === 'shape' && o.text)) {
      const { paragraph } = headed(object);
      if (paragraph !== undefined) looks.set(object.id, { paragraph });
    }
  };
  if (layout === 'kpi') {
    for (const object of textIn('metrics')) {
      const size = object.text?.fontSize ?? 0;
      const small = captionSize(size);
      looks.set(object.id, {
        paragraph: (i) =>
          i === 0
            ? { color: 'accent', lineHeight: 1.05, tracking: -0.04 * size }
            : {
                size: small,
                bold: false,
                font: '+mn',
                color: 'muted',
                lineHeight: CAPTION.lineHeight,
                before: small * 0.25,
              },
      });
    }
  }
  if (layout === 'cover' || layout === 'section') {
    for (const object of textIn('kicker')) {
      const size = object.text?.fontSize ?? 0;
      looks.set(object.id, {
        paragraph: () => ({ caps: true, tracking: 0.18 * size }),
      });
    }
  }
  if (layout === 'agenda') {
    for (const object of textIn('body')) {
      const text = object.text;
      if (!text || text.paragraphs.every((p) => p.level === undefined)) continue;
      // Rows share the height as on the web, none taller than 104.
      const { x, y, w, h } = object.frame;
      const row = Math.min(104, h / text.paragraphs.length);
      const tall = text.paragraphs.map((p) => p.lines.length * text.fontSize * text.lineHeight);
      const spare = (i: number) => Math.max(0, (row - (tall[i] ?? 0)) / 2);
      looks.set(object.id, {
        anchorTop: true,
        top: spare(0),
        numbered: {
          indent: 2.6 * text.fontSize,
          before: (i) => (i === 0 ? 0 : spare(i - 1) + spare(i)),
        },
      });
      for (let i = 1; i < text.paragraphs.length; i += 1) {
        add('row rule', turnedWith(object.frame, x, y + i * row, w, 1), solid('border'));
      }
    }
  }
  if (layout === 'comparison') {
    // A card behind each column, under the rules drawn on it. It has its own
    // surface, so a turned slide does not turn what is drawn on it.
    const own = (role: ColorRole, alpha = 100) =>
      `<a:solidFill>${alphaColorXml(role, ownSurface(palette), alpha)}</a:solidFill>`;
    for (const [name, edge] of [
      ['left', `<a:ln w="${toEmu(1)}">${own('border')}</a:ln>`],
      ['right', `<a:ln w="${toEmu(2)}">${own('accent', 55)}</a:ln>`],
    ] as const) {
      for (const { frame } of textIn(name)) {
        const card = {
          ...frame,
          x: frame.x - CARD_REACH,
          y: frame.y - 6,
          w: frame.w + 2 * CARD_REACH,
          h: frame.h + 12,
        };
        add('card', card, own('surface'), { line: edge });
        if (name === 'right') add('card tint', card, own('accent', 9));
        for (const o of textIn(name)) carded.add(o.id);
      }
    }
    for (const [name, rule, color] of [
      ['left', 'border', undefined],
      ['right', 'accent', 'accent'],
    ] as const) {
      for (const object of textIn(name)) {
        const text = object.text;
        const head = text?.paragraphs[0];
        // As on the web, only a column with something under it has a heading.
        if (text === undefined || head === undefined || text.paragraphs.length < 2) continue;
        if (head.level !== undefined) continue;
        const size = text.fontSize;
        looks.set(object.id, {
          top: COMPARISON.padY,
          paragraph: (i) =>
            i === 0
              ? { bold: true, font: '+mj', ...(color === undefined ? {} : { color }) }
              : { bold: false, font: '+mn', before: i === 1 ? size * 1.15 + 3 : size * 0.5 },
        });
        const { x, y, w } = object.frame;
        const under = COMPARISON.padY + head.lines.length * size * text.lineHeight + size * 0.45;
        const line = [x + TEXT_INSET.x, y + under, w - 2 * TEXT_INSET.x, 3] as const;
        add('underline', turnedWith(object.frame, ...line), own(rule));
      }
    }
  }
  if (layout === 'kpi') {
    for (const { frame } of inSlot('metrics').slice(0, -1)) {
      const line = [frame.x + frame.w + 8, frame.y + 20, 1, frame.h - 40] as const;
      add('separator', turnedWith(frame, ...line), solid('border'));
    }
  }
  if (layout === 'process') {
    headShapes('steps');
    const steps = inSlot('steps').filter((o) => o.type === 'text');
    steps.forEach((object, i) => {
      const { frame } = object;
      const tint: [number, number][] = [
        [0, 11],
        [100, 4],
      ];
      add('card', frame, gradient('accent', 90, tint));
      const centre = frame.x + frame.w / 2;
      looks.set(object.id, headed(object, 28));
      if (i < steps.length - 1) {
        const line = turnedWith(frame, centre + 40, frame.y - 5, frame.w - 64, 2);
        rounded('connector', line, solid('accent', 38));
      }
      ring('halo', turnedWith(frame, centre - 30, frame.y - 34, 60, 60), 8, 16);
      add('step', turnedWith(frame, centre - 26, frame.y - 30, 52, 52), solid('accent'), {
        preset: 'ellipse',
        text: words(String(i + 1), {
          size: 22,
          fill: solid('accent-contrast'),
          align: 'ctr',
          bold: true,
          heading: true,
        }),
      });
    });
  }
  if (layout === 'roadmap') {
    headShapes('phases');
    const phases = inSlot('phases').filter((o) => o.type === 'text');
    phases.forEach((object, i) => {
      const { x, y, w, h } = object.frame;
      looks.set(object.id, headed(object, 56));
      const stops: [number, number][] = [
        [0, 9],
        [72, 0],
        [100, 0],
      ];
      if (!filled) add('wash', turnedWith(object.frame, x, y, w, h), gradient('accent', 90, stops));
      add('bar', turnedWith(object.frame, x, y, w, 6), solid('accent'));
      label('phase', turnedWith(object.frame, x + 8, y + 16, w - 16, 27), two(i + 1), {
        size: 18,
        fill: ink('accent'),
        bold: true,
        heading: true,
        spacing: 1.8,
      });
    });
  }

  if (!BARE.has(layout) && layout !== 'image-story') {
    const measurer = createMeasurer(input.body, 400);
    let foot = input.title;
    while (foot.length > 1 && measurer.width(foot, 14) > 700) foot = `${foot.slice(0, -2)}\u2026`;
    label('footer', at(80, 681, 720, 21), foot, { size: 14, fill: ink('muted') });
    label('page number', at(1100, 681, 100, 21), String(input.number), {
      size: 14,
      fill: ink('muted'),
      align: 'r',
      spacing: 1.12,
      number: input.live,
    });
  }

  return { xml: parts.join(''), looks, carded, undrawn: UNDRAWN[layout] ?? [] };
}
