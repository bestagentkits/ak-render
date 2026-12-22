/**
 * The layout decoration of the web deck as native shapes behind the content,
 * in the same stage units. It comes from the theme, not from the author, so
 * what cannot be drawn is a notice and never a strict-mode loss.
 */

import type { ResolvedObject, ResolvedSlide } from '../geometry.js';
import { type Frame, toEmu } from '../stage.js';
import { createMeasurer } from '../text-metrics.js';
import type { ColorRole } from '../types.js';
import { colorXml, type Palette } from './color.js';
import { cNvPr, geometry, xfrm } from './shapes.js';
import { points } from './text.js';
import { esc } from './xml.js';

export interface DecorationInput {
  slide: ResolvedSlide;
  layout: string;
  /** 1-based position in the file. */
  number: number;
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
  /** Top inset, in stage units, of text the decoration pushes down. */
  insets: Map<string, number>;
  /** What the web deck also draws here and the file does not have. */
  undrawn: readonly string[];
}

const BARE = new Set(['cover', 'section', 'quote', 'closing', 'blank']);
const GLOW = 'soft radial glows';
const KICKER = 'kicker capitals and letter spacing';
const STEPS = 'step heading and detail styling';

const UNDRAWN: Readonly<Record<string, readonly string[]>> = {
  cover: [GLOW, KICKER],
  section: [KICKER],
  quote: [GLOW],
  closing: [GLOW],
  agenda: ['numbered markers and row rules'],
  comparison: ['column heading colour and underlines'],
  kpi: [GLOW, 'metric colour and label styling'],
  process: [STEPS],
  roadmap: [STEPS],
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

export function decorationXml(input: DecorationInput): Decoration {
  const { slide, layout, palette } = input;
  const parts: string[] = [];
  const insets = new Map<string, number>();

  const colour = (role: ColorRole, alpha = 100): string => {
    const xml = colorXml(role, palette);
    if (alpha === 100) return xml;
    const tag = xml.slice(1, xml.indexOf(' '));
    return `${xml.slice(0, -2)}><a:alpha val="${alpha * 1000}"/></${tag}>`;
  };
  const solid = (role: ColorRole, alpha?: number) =>
    `<a:solidFill>${colour(role, alpha)}</a:solidFill>`;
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

  if (layout === 'section') {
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

  if (layout === 'section') {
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
      rounded('bar', at(frame.x + frame.w / 2 - 20, frame.y - 8, 40, 3), solid('accent'));
    }
  }
  if (layout === 'comparison') {
    const fade = gradient('border', 90, [
      [0, 0],
      [8, 100],
      [92, 100],
      [100, 0],
    ]);
    add('divider', at(639, 208, 2, 440), fade);
  }
  if (layout === 'kpi') {
    for (const { frame } of inSlot('metrics').slice(0, -1)) {
      add('separator', at(frame.x + frame.w + 8, frame.y + 20, 1, frame.h - 40), solid('border'));
    }
  }
  if (layout === 'process') {
    const steps = inSlot('steps').filter((o) => o.type === 'text');
    steps.forEach((object, i) => {
      const { frame } = object;
      const centre = frame.x + frame.w / 2;
      insets.set(object.id, 28);
      if (i < steps.length - 1) {
        rounded('connector', at(centre + 40, frame.y - 5, frame.w - 64, 2), solid('accent', 38));
      }
      ring('halo', at(centre - 30, frame.y - 34, 60, 60), 8, 16);
      add('step', at(centre - 26, frame.y - 30, 52, 52), solid('accent'), {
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
    const phases = inSlot('phases').filter((o) => o.type === 'text');
    phases.forEach((object, i) => {
      const { x, y, w, h } = object.frame;
      insets.set(object.id, 56);
      const stops: [number, number][] = [
        [0, 9],
        [72, 0],
        [100, 0],
      ];
      add('wash', at(x, y, w, h), gradient('accent', 90, stops));
      add('bar', at(x, y, w, 6), solid('accent'));
      label('phase', at(x + 8, y + 16, w - 16, 27), two(i + 1), {
        size: 18,
        fill: solid('accent'),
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
    label('footer', at(80, 681, 720, 21), foot, { size: 14, fill: solid('muted') });
    label('page number', at(1100, 681, 100, 21), String(input.number), {
      size: 14,
      fill: solid('muted'),
      align: 'r',
      spacing: 1.12,
      number: true,
    });
  }

  return { xml: parts.join(''), insets, undrawn: UNDRAWN[layout] ?? [] };
}
