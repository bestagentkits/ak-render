/**
 * Checks for links, PowerPoint text runs, text heights and words broken across
 * lines. Every expectation is read from the deck and from the product source.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
// @ts-expect-error -- plain ESM script without type declarations
import * as pptxReader from '../../scripts/deck-matrix-pptx.mjs';
import { TABLE_TEXT } from '../../src/deck/geometry.js';
import { LABEL_FLOOR } from '../../src/deck/html/type-floor.js';
import { type DeckDocument, type DeckObject, LAYOUTS, resolveDeck } from '../../src/deck/index.js';
import { BODY_STYLE, CAPTION } from '../../src/deck/layouts.js';

export interface Link {
  slide: string;
  object: string;
  words: string;
  href: string;
}

type Span = { text: string; href?: string };

/** Every linked run of words in the deck. */
export function linksOf(deck: DeckDocument): Link[] {
  return deck.slides.flatMap((slide) =>
    (slide.objects ?? []).flatMap((object) => {
      if (object.type !== 'text' && object.type !== 'shape') return [];
      const rich: unknown[] =
        object.type === 'text' && object.items !== undefined
          ? object.items.map((item) =>
              typeof item === 'string' || Array.isArray(item) ? item : item.text,
            )
          : [object.text];
      return rich
        .flatMap((value) => (Array.isArray(value) ? (value as Span[]) : []))
        .flatMap(({ text, href }) =>
          href === undefined
            ? []
            : [{ slide: slide.id as string, object: object.id as string, words: text, href }],
        );
    }),
  );
}

const target = (href: string) => (href.startsWith('#') ? `#s-${href.slice(1)}` : href);

/** Links of the slide on show that are missing, hidden or lead elsewhere. */
export async function htmlLinkProblems(page: Page, links: Link[]): Promise<string[]> {
  return page.evaluate(
    (wanted) =>
      wanted.flatMap(({ object, words, to }) => {
        const where = `${object}: the link "${words}"`;
        const anchor = [...document.querySelectorAll(`#ak-o-${object} a`)].find(
          (a) => a.textContent === words,
        );
        if (!anchor) return [`${where} is not a link`];
        const href = anchor.getAttribute('href') ?? '';
        if (href !== to) return [`${where} leads to "${href}", not "${to}"`];
        if (to.startsWith('#') && !document.getElementById(to.slice(1))) {
          return [`${where} leads to nothing`];
        }
        return anchor.getClientRects().length > 0 ? [] : [`${where} is not shown`];
      }),
    links.map((link) => ({ object: link.object, words: link.words, to: target(link.href) })),
  );
}

/**
 * The link annotations of a printed file: each address with its page, and each
 * jump within the file with the page of the slide it names.
 */
export function pdfLinkProblems(file: string, deck: DeckDocument, links: Link[]): string[] {
  const read = (option: string) => execFileSync('pdfinfo', [option, file], { encoding: 'utf8' });
  const addresses = read('-url')
    .split('\n')
    .flatMap((line) => {
      const found = /^\s*(\d+)\s+Annotation\s+(\S+)/.exec(line);
      return found ? [`${found[1]} ${found[2]}`] : [];
    });
  const destinations = new Map(
    [...read('-dests').matchAll(/^\s*(\d+)\s.*"([^"]+)"\s*$/gm)].map((found) => [
      found[2] as string,
      Number(found[1]),
    ]),
  );
  // poppler lists no page for a jump, so the annotations are read as written.
  const jumps = [
    ...readFileSync(file, 'latin1').matchAll(/\/Subtype \/Link\s[^<>]*?\/Dest \/([^\s/<>[\]]+)>>/g),
  ].map((found) => found[1] as string);
  const pageOf = (id: string) => deck.slides.findIndex((slide) => slide.id === id) + 1;
  const problems: string[] = [];
  for (const { slide, words, href } of links) {
    if (href.startsWith('#')) {
      const name = `s-${href.slice(1)}`;
      if (!jumps.includes(name)) problems.push(`${slide}: no printed jump for "${words}"`);
      else if (destinations.get(name) !== pageOf(href.slice(1))) {
        problems.push(`${slide}: the jump "${words}" lands on page ${destinations.get(name)}`);
      }
    } else if (!addresses.includes(`${pageOf(slide)} ${href}`)) {
      problems.push(`${slide}: page ${pageOf(slide)} has no link to ${href}`);
    }
  }
  return problems;
}

const unescapeXml = (value: string) =>
  value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

/** Links of the PowerPoint file: an address outside it, or a jump to a slide. */
export function pptxLinkProblems(
  entries: Map<string, Buffer>,
  deck: DeckDocument,
  links: Link[],
): string[] {
  const order: string[] = pptxReader.slideParts(entries);
  const part = (id: string) => order[deck.slides.findIndex((slide) => slide.id === id)] ?? '';
  return links.flatMap(({ slide, words, href }) => {
    const where = `${slide}: the link "${words}"`;
    const xml = entries.get(part(slide))?.toString('utf8') ?? '';
    const run = (xml.match(/<a:r>[\s\S]*?<\/a:r>/g) ?? []).find(
      (body) => unescapeXml(/<a:t>([^<]*)<\/a:t>/.exec(body)?.[1] ?? '') === words,
    );
    const click = /<a:hlinkClick r:id="([^"]+)"( action="([^"]*)")?/.exec(run ?? '');
    if (!click) return [`${where} is not a link`];
    const found = pptxReader.relationships(entries, part(slide)).get(click[1])?.target;
    const jump = href.startsWith('#');
    const want = jump ? part(href.slice(1)) : href;
    const action = jump ? 'ppaction://hlinksldjump' : undefined;
    return found === want && click[3] === action ? [] : [`${where} leads to ${found}`];
  });
}

/** Hundredths of a point, the unit of `sz`, from stage units. */
const size = (px: number) => Math.round(px * 75);

/** The smallest size, in stage units, the product lets an object's words be. */
function smallest(object: DeckObject | undefined, layout: string, slot: string | undefined) {
  if (object?.type === 'table') return TABLE_TEXT.minSize;
  if (object?.type !== 'text') return LABEL_FLOOR;
  const style =
    LAYOUTS.find((entry) => entry.name === layout)?.slots.find((s) => s.name === slot)?.textStyle ??
    BODY_STYLE;
  // Words under a key figure are captions, with a floor of their own.
  const floor = style.detail ? Math.min(style.minSize, CAPTION.min) : style.minSize;
  return Math.min(floor, object.fontSize ?? floor);
}

/** A colour that is not there, fully clear, or too small to read. */
const unseen = (props: string): string | undefined => {
  if (props.includes('<a:noFill/>')) return 'no fill';
  return /<a:alpha val="0"\/>/.test(props) ? 'zero alpha' : undefined;
};

const RUN_PROPS = /<a:(rPr|defRPr)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/a:\1>)/g;

/**
 * Every run of every slide has a colour that reaches the eye and a size no
 * smaller than the product's minimum for its role; chart text, which may take
 * its colour from the chart, is checked for both where it states them.
 */
export function runProblems(entries: Map<string, Buffer>, deck: DeckDocument): string[] {
  const order: string[] = pptxReader.slideParts(entries);
  const frames = resolveDeck(deck).slides;
  const problems: string[] = [];
  const check = (where: string, attributes: string, body: string, floor: number) => {
    // The outline of the letters is not their colour.
    const why = unseen(body.replace(/<a:ln\b[\s\S]*?<\/a:ln>/g, ''));
    if (why) problems.push(`${where}: a run has ${why}`);
    const sz = Number(/\ssz="(\d+)"/.exec(attributes)?.[1]);
    if (!(sz >= size(floor))) problems.push(`${where}: a run of size ${sz}, below ${size(floor)}`);
    return why;
  };
  deck.slides.forEach((slide, i) => {
    const xml = entries.get(order[i] ?? '')?.toString('utf8') ?? '';
    for (const shape of xml.match(/<p:(sp|graphicFrame)>[\s\S]*?<\/p:\1>/g) ?? []) {
      const name = /<p:cNvPr id="\d+" name="([^"]*)"/.exec(shape)?.[1] ?? '';
      const object = slide.objects?.find((o) => o.id === name);
      const slot = frames[i]?.objects.find((o) => o.id === name)?.slot;
      const floor = smallest(object, slide.layout, slot);
      for (const run of shape.match(/<a:(r|fld)\b[^>]*>[\s\S]*?<\/a:\1>/g) ?? []) {
        const where = `${slide.id}/${name}`;
        const found = [...run.matchAll(RUN_PROPS)][0];
        if (!found) {
          problems.push(`${where}: a run without properties`);
          continue;
        }
        const body = found[3] ?? '';
        if (!check(where, found[2] ?? '', body, floor) && !body.includes('<a:solidFill>')) {
          problems.push(`${where}: a run has no fill`);
        }
      }
    }
  });
  for (const chart of pptxReader.parts(entries, /^ppt\/charts\/chart\d+\.xml$/) as string[]) {
    for (const found of String(entries.get(chart)).matchAll(RUN_PROPS)) {
      check(chart, found[2] ?? '', found[3] ?? '', LABEL_FLOOR);
    }
  }
  return problems;
}

const EMU_PER_CENTIPOINT = 127;

/** The least height paragraphs take: one line each and one for each break. */
function needed(body: string): number {
  return (body.match(/<a:p>[\s\S]*?<\/a:p>/g) ?? []).reduce((sum, paragraph) => {
    const sizes = [...paragraph.matchAll(/\ssz="(\d+)"/g)].map((found) => Number(found[1]));
    const spacing = /<a:lnSpc><a:spcPts val="(\d+)"/.exec(paragraph)?.[1];
    const line = spacing ? Number(spacing) : Math.max(0, ...sizes) * 1.2;
    const lines = 1 + (paragraph.match(/<a:br\b/g)?.length ?? 0);
    return sum + lines * line * EMU_PER_CENTIPOINT;
  }, 0);
}

/**
 * Text boxes and tables that must be taller than the room they have. PowerPoint
 * may wrap further, so this only catches what cannot fit on any machine.
 */
export function heightProblems(entries: Map<string, Buffer>, deck: DeckDocument): string[] {
  const order: string[] = pptxReader.slideParts(entries);
  const slack = 38100;
  return deck.slides.flatMap((slide, i) => {
    const xml = entries.get(order[i] ?? '')?.toString('utf8') ?? '';
    const boxes: { name: string; box?: { h: number } }[] = pptxReader.slideShapes(xml);
    // Decorations are large glyphs that bleed past their box by design.
    const held = new Set((slide.objects ?? []).map((object) => object.id as string));
    return (xml.match(/<p:(sp|graphicFrame)>[\s\S]*?<\/p:\1>/g) ?? []).flatMap((shape) => {
      const name = /<p:cNvPr id="\d+" name="([^"]*)"/.exec(shape)?.[1] ?? '';
      const room = boxes.find((entry) => entry.name === name)?.box?.h;
      if (!held.has(name) || room === undefined || !shape.includes('<a:t>')) return [];
      const table = shape.match(/<a:tr h="\d+"[\s\S]*?<\/a:tr>/g);
      const height = table
        ? table.reduce((sum, row) => {
            const cells = (row.match(/<a:tc\b[\s\S]*?<\/a:tc>/g) ?? []).map((cell) => {
              const margin = (side: string) =>
                Number(new RegExp(`mar${side}="(\\d+)"`).exec(cell)?.[1] ?? 45720);
              return needed(cell) + margin('T') + margin('B');
            });
            return sum + Math.max(Number(/h="(\d+)"/.exec(row)?.[1]), ...cells);
          }, 0)
        : needed(shape);
      return height <= room + slack
        ? []
        : [`${slide.id}/${name}: needs ${Math.round(height)} EMU of height, has ${room}`];
    });
  });
}

/** The values of a stats block, which belong on one line each. */
export const figuresOf = (objects: DeckObject[]): { object: string; value: string }[] =>
  objects.flatMap((object) => {
    if (object.type !== 'block') return [];
    const block = object.block as unknown as { type: string; items?: { value?: unknown }[] };
    if (block.type !== 'stats') return [];
    return (block.items ?? []).map((item) => ({
      object: object.id as string,
      value: String(item.value),
    }));
  });

/**
 * Words of the slide on show that are cut over two lines, and figures of a
 * stats block that wrap between the number and its unit.
 */
export async function wrapProblems(page: Page, objects: DeckObject[]): Promise<string[]> {
  return page.evaluate((figures) => {
    const lines = (node: Node, from: number, to: number): number => {
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, to);
      const rows: DOMRect[] = [];
      for (const rect of range.getClientRects()) {
        if (rect.width < 0.5) continue;
        if (!rows.some((row) => Math.abs(row.top - rect.top) < rect.height / 2)) rows.push(rect);
      }
      return rows.length;
    };
    const texts = (root: Element): Text[] => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const found: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.parentElement?.closest('.ak-sr, svg, style, script')) found.push(node as Text);
      }
      return found;
    };
    const slide = document.querySelector('.ak-slide.is-current');
    if (!slide) return ['no slide on show'];
    const problems: string[] = [];
    for (const node of texts(slide)) {
      const object = node.parentElement?.closest('.ak-obj')?.id ?? 'slide';
      for (const word of node.data.matchAll(/[^\s/\-‐–—]+/g)) {
        if (lines(node, word.index, word.index + word[0].length) > 1) {
          problems.push(`${object}: the word "${word[0]}" is cut over two lines`);
        }
      }
    }
    for (const { object, value } of figures) {
      const root = document.getElementById(`ak-o-${object}`);
      const node = root && texts(root).find((text) => text.data.trim() === value);
      if (!node) problems.push(`ak-o-${object}: the figure "${value}" is not one run of text`);
      else if (lines(node, 0, node.length) > 1) {
        problems.push(`ak-o-${object}: the figure "${value}" wraps`);
      }
    }
    return problems;
  }, figuresOf(objects));
}
