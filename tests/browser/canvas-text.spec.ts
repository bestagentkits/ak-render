/**
 * Canvas typography against real Chromium: advances and ink of the bundled
 * faces, grapheme boundaries, input-method composition driven through CDP and
 * the typed clipboard. CDP composition is not evidence for a real input method.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'esbuild';
import type { Cluster } from '../../src/canvas/text/clusters.js';
import { canvasFontFaceCss, TEXT_RENDERING_CSS } from '../../src/canvas/text/font-face.js';
import { BUNDLED_FACES, createFontRegistry } from '../../src/canvas/text/fonts.js';
import { layoutText } from '../../src/canvas/text/layout-text.js';
import { canBreak } from '../../src/canvas/text/line-breaking.js';
import type { TextBlock, TextBox, TextLayout } from '../../src/canvas/text/types.js';
import { graphemeBoundaries } from '../../src/graphemes.js';

const RECORD = process.env.RECORD_CANVAS_TEXT === '1';
const fonts = createFontRegistry();
const read = <T>(name: string): T =>
  JSON.parse(readFileSync(`fixtures/canvas/text/${name}`, 'utf8')) as T;

const families = BUNDLED_FACES.map((face) => face.family);

/** The lines the browser lays each text out in, at its width. */
function browserLines(page: Page, cases: Array<[string, number]>): Promise<string[][]> {
  return page.evaluate(
    ({ list, rendering }) => {
      return list.map(([text, width]) => {
        const box = document.createElement('div');
        box.lang = 'en';
        box.style.cssText = `width:${width}px;font:32px "AK Geist";white-space:pre-wrap;overflow-wrap:break-word;${rendering}`;
        box.textContent = text;
        document.body.append(box);
        const node = box.firstChild as Text;
        const range = document.createRange();
        const lines: string[] = [];
        let top: number | undefined;
        for (let i = 0; i < text.length; i += 1) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const y = range.getClientRects()[0]?.top ?? top ?? 0;
          if (top === undefined || y > top + 16) lines.push('');
          top = y;
          lines[lines.length - 1] = `${lines.at(-1) ?? ''}${text[i]}`;
        }
        box.remove();
        return lines;
      });
    },
    { list: cases, rendering: TEXT_RENDERING_CSS.replace('white-space:pre', '') },
  );
}

/** Where the browser would break each text given no room, as offsets. */
function browserBreaks(page: Page, texts: string[]): Promise<number[][]> {
  return page.evaluate((list) => {
    const boxes = list.map((text) => {
      const box = document.createElement('div');
      box.lang = 'en';
      box.style.cssText = 'width:0;font:16px serif;white-space:pre-wrap';
      box.textContent = text;
      return box;
    });
    document.body.replaceChildren(...boxes);
    const range = document.createRange();
    const out = boxes.map((box) => {
      const node = box.firstChild as Text;
      const breaks: number[] = [];
      let top: number | undefined;
      for (let i = 0; i < node.data.length; i += 1) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const y = range.getClientRects()[0]?.top ?? top ?? 0;
        if (top !== undefined && y > top + 8) breaks.push(i);
        top = y;
      }
      return breaks;
    });
    document.body.replaceChildren();
    return out;
  }, texts);
}

/** The texts whose break opportunities are not the browser's. */
async function breaksApart(page: Page, strings: string[]): Promise<string[]> {
  const theirs: number[][] = [];
  for (let from = 0; from < strings.length; from += 3_000) {
    theirs.push(...(await browserBreaks(page, strings.slice(from, from + 3_000))));
  }
  return strings.filter((text, i) => {
    const bounds = graphemeBoundaries(text);
    const clusters = bounds.slice(0, -1).map((start, g) => {
      const source = text.slice(start, bounds[g + 1]);
      const kind = source === ' ' ? 'space' : 'text';
      return { source, shaped: source.normalize('NFC'), kind } as unknown as Cluster;
    });
    const ours = bounds.slice(1, -1).filter((_, g) => canBreak(clusters, g + 1));
    return ours.join() !== theirs[i]?.join();
  });
}

async function open(page: Page): Promise<void> {
  await page.setContent(
    `<!doctype html><meta charset="utf-8"><style>${canvasFontFaceCss(families)}body{margin:0}</style><body></body>`,
  );
  await page.evaluate(async (names) => {
    for (const name of names) {
      const loaded = await document.fonts.load(`16px "${name}"`, 'aế');
      if (loaded.length === 0) throw new Error(`${name} did not load`);
    }
  }, families);
}

const phrases = [
  'Tiếng Việt: nghiêng, đẵng, ợ ỹ ặ.',
  'Những đường kẻ thẳng tắp giữa trời xanh',
  'ẮẰẲẴẶ ẤẦẨẪẬ ỐỒỔỖỘ ỨỪỬỮỰ Đ đ',
  'AVATAR To Wa fi ffl office != -> 0123456789 ₫€',
  'The quick brown fox jumps over the lazy dog, “quoted” … – —',
  // Marks that do not compose with their base.
  'ậ\u0301 q\u0301 x\u0303 b\u0300 m\u0309 n\u0323\u0302 ơ\u0302 y\u0306',
];

test.describe('canvas text in Chromium', () => {
  test('advances match the font tables', async ({ page }) => {
    await open(page);
    const items = BUNDLED_FACES.flatMap((face) =>
      [...new Set([face.weightMin, 400, 650, 700, face.weightMax])].flatMap((weight) =>
        [13, 16, 48, 96].flatMap((size) =>
          phrases.flatMap((phrase, i) =>
            (['NFC', 'NFD'] as const).map((form) => {
              const letterSpacing = i === 1 ? 1.5 : 0;
              const text = phrase.normalize(form);
              const layout = layoutText(
                {
                  text,
                  textStyle: {
                    fontFamily: face.family,
                    fontWeight: weight,
                    fontSize: size,
                    letterSpacing,
                  },
                },
                {},
                fonts,
              );
              const line = layout.lines[0];
              return {
                family: face.family,
                weight,
                size,
                letterSpacing,
                form,
                missing: layout.missing.length,
                shaped: line?.fragments.map((f) => f.shaped).join('') ?? '',
                // Fragments split at glyphs the face lacks have estimated widths.
                parts: line?.fragments.filter((f) => !f.missing && !f.gap) ?? [],
              };
            }),
          ),
        ),
      ),
    );
    const measured = await page.evaluate(
      ([list, rendering]) => {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        document.body.append(svg);
        return (list as typeof items).map((item) =>
          item.parts.map((part) => {
            const node = document.createElementNS(ns, 'text');
            node.setAttribute('style', rendering as string);
            node.style.fontFamily = `"${item.family}"`;
            node.style.fontWeight = String(item.weight);
            node.style.fontSize = `${item.size}px`;
            node.style.letterSpacing = `${item.letterSpacing}px`;
            node.textContent = part.shaped;
            svg.append(node);
            const length = node.getComputedTextLength();
            node.remove();
            return length;
          }),
        );
      },
      [items, TEXT_RENDERING_CSS] as const,
    );
    const worst = { px: 0, ofWidth: 0, at: '' };
    const bySize: Record<number, number> = {};
    let compared = 0;
    for (const [i, item] of items.entries()) {
      for (const [j, part] of item.parts.entries()) {
        const error = Math.abs((measured[i]?.[j] ?? 0) - part.width);
        compared += 1;
        bySize[item.size] = Math.max(bySize[item.size] ?? 0, error);
        if (error <= worst.px) continue;
        worst.px = error;
        worst.ofWidth = error / part.width;
        worst.at = `${item.family} ${item.weight} ${item.size}px ${item.form} "${part.shaped}"`;
      }
    }
    const report = {
      chromium: page.context().browser()?.version(),
      strings: items.length,
      fragments: compared,
      worst,
      maxErrorPxBySize: bySize,
    };
    console.log(JSON.stringify(report));
    if (RECORD) {
      mkdirSync('docs/artifacts', { recursive: true });
      writeFileSync(
        'docs/artifacts/canvas-text-widths.json',
        `${JSON.stringify(report, null, 2)}\n`,
      );
    }
    expect(worst.px, worst.at).toBeLessThan(0.5);
  });

  test('glyph ink stays inside the reported bounds at every weight', async ({ page }) => {
    await open(page);
    const samples = [
      'ẪỆỔẴỖỮÅẮẰẲẶẤẦẨỐỒỘỨỪỰĐjgỵ'.normalize('NFD'),
      'o\u0323\u0323\u0323\u0323',
      'O\u0302\u0301\u0301\u0301',
    ];
    const cases = BUNDLED_FACES.flatMap((face) =>
      [...new Set([face.weightMin, 400, 650, face.weightMax])].flatMap((weight) =>
        samples.map((text) => {
          const textStyle = {
            fontFamily: face.family,
            fontWeight: weight,
            fontSize: 200,
            lineHeight: 1,
          };
          const layout = layoutText({ text, textStyle }, {}, fonts);
          const baseline = layout.lines[0]?.baseline ?? 0;
          return {
            family: face.family,
            weight,
            text: layout.lines[0]?.fragments.map((f) => f.shaped).join('') ?? '',
            above: baseline - layout.ink.top,
            below: layout.ink.bottom - baseline,
          };
        }),
      ),
    );
    // The painted rows themselves: measureText rounds outwards, by an amount that
    // changes between browser versions.
    const inks = await page.evaluate((list) => {
      const canvas = document.createElement('canvas');
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('no 2d context');
      const [margin, baseline, height] = [200, 500, 800];
      return list.map((c) => {
        const font = `${c.weight} 200px "${c.family}"`;
        context.font = font;
        canvas.width = Math.ceil(context.measureText(c.text).width) + 2 * margin;
        canvas.height = height;
        context.font = font;
        context.fillText(c.text, margin, baseline);
        const { data, width } = context.getImageData(0, 0, canvas.width, height);
        const painted = (y: number): boolean => {
          for (let x = 0; x < width; x += 1) if (data[(y * width + x) * 4 + 3]) return true;
          return false;
        };
        let top = 0;
        while (top < height && !painted(top)) top += 1;
        let bottom = height;
        while (bottom > top && !painted(bottom - 1)) bottom -= 1;
        return { above: baseline - top, below: bottom - baseline };
      });
    }, cases);
    // Nothing painted, or paint that reaches the edge of the canvas, would prove nothing.
    expect(inks.every((ink) => ink.above > 0 && ink.above < 500 && ink.below < 300)).toBe(true);
    const outside = cases.flatMap((c, i) => {
      const ink = inks[i] ?? { above: Infinity, below: Infinity };
      return ink.above > c.above + 1 || ink.below > c.below + 1 ? [{ ...c, drawn: ink }] : [];
    });
    expect(outside).toEqual([]);
  });

  test('special spaces and the non-breaking hyphen are as wide as the browser makes them', async ({
    page,
  }) => {
    await open(page);
    const spaces = [...'\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f'];
    const ownThin = ['AK Bricolage Grotesque', 'AK Inter Tight', 'AK Plus Jakarta Sans'];
    const items = families.flatMap((family) =>
      ['\u1ea0', 'X'].flatMap((letter) =>
        spaces.map((space) => {
          const textStyle = { fontFamily: family, fontSize: 48 };
          const text = `${letter}${space}${letter}`;
          const layout = layoutText({ text, textStyle }, {}, fonts);
          // A lone browser disagrees with itself here: with the other letter, or between
          // the two files of one face.
          const context =
            letter === 'X'
              ? space === '\u2009' && ownThin.includes(family)
              : space === '\u2007' || space === '\u2008';
          return { family, text, width: layout.width, context };
        }),
      ),
    );
    const measured = await page.evaluate(
      ([list, rendering]) => {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        document.body.append(svg);
        return (list as typeof items).map((item) => {
          const node = document.createElementNS(ns, 'text');
          node.setAttribute('style', rendering as string);
          node.style.fontFamily = `"${item.family}"`;
          node.style.fontSize = '48px';
          node.textContent = item.text;
          svg.append(node);
          const length = node.getComputedTextLength();
          node.remove();
          return length;
        });
      },
      [items, TEXT_RENDERING_CSS] as const,
    );
    const off = items.flatMap((item, i) => {
      const by = Math.abs((measured[i] ?? 0) - item.width);
      const code = item.text.codePointAt(1)?.toString(16);
      return by < 0.5
        ? []
        : [{ context: item.context, at: `${item.family} ${item.text} ${code} ${by.toFixed(2)}` }];
    });
    console.log(JSON.stringify({ compared: items.length, differing: off.map((o) => o.at) }));
    expect(off.filter((o) => !o.context)).toEqual([]);

    // A renderer draws the hyphen the layout chose, so no other font is asked.
    for (const family of families) {
      const layout = layoutText(
        { text: 'e\u2011mail', textStyle: { fontFamily: family, fontSize: 48 } },
        {},
        fonts,
      );
      const drawn = await page.evaluate(
        ([name, text, rendering]) => {
          const ns = 'http://www.w3.org/2000/svg';
          const svg = document.createElementNS(ns, 'svg');
          const node = document.createElementNS(ns, 'text');
          node.setAttribute('style', rendering as string);
          node.style.fontFamily = `"${name}"`;
          node.style.fontSize = '48px';
          node.textContent = text as string;
          svg.append(node);
          document.body.append(svg);
          return node.getComputedTextLength();
        },
        [family, layout.lines[0]?.fragments.map((f) => f.shaped).join(''), TEXT_RENDERING_CSS],
      );
      expect(Math.abs(drawn - layout.width), family).toBeLessThan(0.5);
    }
  });

  test('breaks CJK text where the browser does', async ({ page }) => {
    await open(page);
    const ideographs = '中文中文中文中文';
    const cases = [
      ...[
        ')',
        ',',
        '.',
        '?',
        '!',
        ':',
        ';',
        ']',
        '}',
        '”',
        '’',
        '"',
        '/',
        '%',
        '…',
        ' )',
        ' !',
      ].map((end) => [`${ideographs}${end}`, ideographs.length * 16]),
      ...['(', '[', '{', '“', '‘', '$', '( '].map((start) => [
        `中文中文中文中${start}文`,
        ideographs.length * 16,
      ]),
      ...['”', '’', '"', ')', '。'].map((mid) => [
        `中文中文中文中${mid}文`,
        ideographs.length * 16,
      ]),
      ...['“', '‘', '"', '('].map((mid) => [`中文中文中文中文${mid}文`, ideographs.length * 16]),
      ...['ゃ', 'ゅ', 'ょ', 'っ', 'ァ', 'ー', '々'].map((kana) => [
        `ちょっとまってくだ${kana}`,
        144,
      ]),
    ] as Array<[string, number]>;
    // The engine never breaks before small kana. Browsers differ in that by default:
    // Chromium 153 does, 159 does not, and both keep them together when strict.
    const theirs = await page.evaluate((list) => {
      return list.map(([text, width]) => {
        const box = document.createElement('div');
        box.lang = 'en';
        box.style.cssText = `width:${width}px;font:16px "AK Geist";white-space:pre-wrap;line-break:strict`;
        box.textContent = text;
        document.body.append(box);
        const node = box.firstChild as Text;
        const range = document.createRange();
        const lines: string[] = [];
        let top: number | undefined;
        for (let i = 0; i < text.length; i += 1) {
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const y = range.getBoundingClientRect().top;
          if (top === undefined || y > top + 8) lines.push('');
          top = y;
          lines[lines.length - 1] = `${lines.at(-1) ?? ''}${text[i]}`;
        }
        box.remove();
        return lines;
      });
    }, cases);
    const ours = cases.map(([text, width]) =>
      layoutText({ text }, { width }, fonts).lines.map((l) => text.slice(l.start, l.end)),
    );
    // Both sides of a mismatch, so a failure names the case.
    const differ = cases.flatMap(([text], i) => {
      const [a, b] = [JSON.stringify(ours[i]), JSON.stringify(theirs[i])];
      return a === b ? [] : [`${text}: ${a} but the browser has ${b}`];
    });
    expect(differ).toEqual([]);
  });

  test('breaks after question marks, ellipses and dashes where the browser does', async ({
    page,
  }) => {
    await open(page);
    const cases = [
      ...['?', '\u2026', '\u2025', '\u203c', '\u2013', '\u2014'].flatMap((mark) =>
        ['bbbb', '1111', '\u0111\u1ed3ng', '(bbb', '$111'].map((next) => [
          `aaaa${mark}${next}`,
          130,
        ]),
      ),
      ['aaaa?-bbb', 130],
      ['aaaa?\u2014bbb', 130],
      ['aaaa\u2026\u2014bbb', 130],
      ['1111\u2013\u20ac111', 130],
      ['aaaa\u2014bbbb', 100],
      ['ch\u1edd\u2026r\u1ed3i \u0111i', 90],
      ['Sao v\u1eady?Kh\u00f4ng bi\u1ebft', 130],
      ['V\u00e2ng\u2014\u0111\u01b0\u1ee3c', 110],
      // Where the browser keeps the two sides together.
      ['aaa ?bbb', 90],
      ['aa \u2013bbb', 70],
      ['aaaa?\u201dbb', 130],
      ['aaaa\u2026.bbb', 130],
      ['aaaa\u2014\u2014bb', 110],
    ] as Array<[string, number]>;
    const theirs = await browserLines(page, cases);
    const differ = cases.flatMap(([text, width], i) => {
      const lines = layoutText({ text, textStyle: { fontSize: 32 } }, { width }, fonts).lines;
      const [a, b] = [
        JSON.stringify(lines.map((l) => text.slice(l.start, l.end))),
        JSON.stringify(theirs[i]),
      ];
      return a === b ? [] : [`${text} at ${width}: ${a} but the browser has ${b}`];
    });
    expect(differ).toEqual([]);
  });

  test('breaks around hyphens and marks where the browser does, at several widths', async ({
    page,
  }) => {
    await open(page);
    const texts = [
      'D\u1ecbch COVID-19 \u0111\u00e3 qua',
      'N\u0103m 2020-2025 nh\u00e9',
      'M\u00e1y iPhone-15 m\u1edbi',
      'G\u1ecdi 090-123-4567 ngay',
      'L\u00f9i -5 v\u00e0 -5555',
      'Th\u00f4i \u0111i!\u0110\u1eebng n\u00f3i n\u1eefa',
      'aaaa/\u01afbbb',
      'aaaa}\u0110bbb',
      ...['=', '&', '%', '~'].map((mark) => `aaaa?${mark}bbbb`),
      'aaaa--bbbb',
      'aaaa\u2026-bbbb',
      'aaaa.-bbbb',
      'aaaa)-bbbb',
      'gi\u00e1 \u20ac5 10%(\u20ac5)',
    ];
    const cases = texts.flatMap((text) =>
      [60, 70, 80, 90, 100, 110, 120, 130].map((width) => [text, width] as [string, number]),
    );
    const theirs = await browserLines(page, cases);
    const differ = cases.flatMap(([text, width], i) => {
      const lines = layoutText({ text, textStyle: { fontSize: 32 } }, { width }, fonts).lines;
      const [a, b] = [
        JSON.stringify(lines.map((l) => text.slice(l.start, l.end))),
        JSON.stringify(theirs[i]),
      ];
      return a === b ? [] : [`${text} at ${width}: ${a} but the browser has ${b}`];
    });
    expect(differ).toEqual([]);
  });

  test('has the same break opportunities as the browser between any three characters', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await open(page);
    // ASCII marks, a digit, letters, a space and the marks outside ASCII the rules name.
    const alphabet = [
      ...'!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~1a ',
      ...'\u0111\u0110\u01b0\u2010\u2013\u2014\u2025\u2026\u203c\u2047\u20ac\u201c\u201d',
      'a\u0301',
    ];
    const strings = alphabet.flatMap((a) =>
      alphabet.flatMap((b) => [a + b, ...alphabet.map((c) => a + b + c)]),
    );
    expect(await breaksApart(page, strings)).toEqual([]);
  });

  // Whether a currency sign and a bracket may part depends on what follows the bracket.
  test('keeps a currency sign with a bracketed number as the browser does', async ({ page }) => {
    await open(page);
    const after = [...'019\u0663\uff11.,:;-+$%()/a \u20ac'];
    const strings = ['\u20ac', '\u20ab', '\u20a9', '\u00a5', '\u00a3'].flatMap((sign) =>
      ['', 'a', '1', ' ', '\u201c', ']'].flatMap((start) =>
        ['(', '[', '{'].flatMap((bracket) =>
          after.flatMap((next) => ['', '1', 'a'].map((end) => start + sign + bracket + next + end)),
        ),
      ),
    );
    expect(await breaksApart(page, strings)).toEqual([]);
  });

  test('grapheme boundaries agree with the browser segmenter', async ({ page }) => {
    const corpus = [
      'Tiếng Việt đẵng ợ ỹ ặ'.normalize('NFD'),
      '👨‍👩‍👧‍👦 👩🏽‍💻 🇻🇳🇯🇵🇺 1️⃣ ❤️‍🔥 🏴\u{e0067}\u{e007f}',
      'a\r\nb\u200bc\u00add\u200de\u202ef 한국어 \u1100\u1161\u11a8 ก้ำ',
    ];
    const theirs = await page.evaluate(
      (list) =>
        list.map((text) =>
          [...new Intl.Segmenter('en').segment(text)].map((s) => s.index).concat(text.length),
        ),
      corpus,
    );
    expect(corpus.map(graphemeBoundaries)).toEqual(theirs);
  });

  test('draws the fixtures from the layout', async ({ page }) => {
    await open(page);
    const cases = read<Array<{ name: string; block: TextBlock; box: TextBox }>>('cases.json');
    const drawn = cases.map((c) => ({ ...c, layout: layoutText(c.block, c.box, fonts) }));
    await page.setViewportSize({ width: 760, height: 900 });
    await page.evaluate(
      ([list, rendering]) => {
        const ns = 'http://www.w3.org/2000/svg';
        const el = (name: string, attrs: Record<string, string | number>) => {
          const node = document.createElementNS(ns, name);
          for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
          return node;
        };
        document.body.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;padding:12px';
        for (const c of list as Array<{ name: string; box: TextBox; layout: TextLayout }>) {
          const width = c.box.width ?? c.layout.width;
          const height = c.box.height ?? c.layout.height;
          const top = Math.min(0, c.layout.ink.top);
          const bottom = Math.max(height, c.layout.ink.bottom);
          const svg = el('svg', {
            width: width + 8,
            height: bottom - top + 8,
            viewBox: `-4 ${top - 4} ${width + 8} ${bottom - top + 8}`,
          });
          svg.append(el('rect', { width, height, fill: 'none', stroke: '#9ab' }));
          for (const line of c.layout.lines)
            for (const f of line.fragments) {
              const text = el('text', { x: f.x, y: line.baseline, style: rendering as string });
              text.style.fontFamily = `"${f.style.family}"`;
              text.style.fontSize = `${f.style.fontSize}px`;
              text.style.fontWeight = String(f.style.fontWeight);
              text.style.letterSpacing = `${f.style.letterSpacing}px`;
              text.textContent = f.shaped;
              svg.append(text);
            }
          const figure = document.createElement('figure');
          figure.style.margin = '0';
          figure.append(c.name, document.createElement('br'), svg);
          document.body.append(figure);
        }
      },
      [drawn, TEXT_RENDERING_CSS] as const,
    );
    const shot = await page.screenshot({ fullPage: true });
    if (RECORD) writeFileSync('docs/artifacts/canvas-text-render.png', shot);
    expect(await page.locator('svg text').count()).toBeGreaterThan(20);
  });
});

test.describe('canvas text editing model with browser events', () => {
  /** A plain textarea wired to the model the way an editor would wire it. */
  async function harness(page: Page): Promise<void> {
    const bundle = await build({
      stdin: {
        contents:
          "export * from './editing.ts'; export * from './clipboard.ts'; export * from './runs.ts';",
        resolveDir: 'src/canvas/text',
        loader: 'ts',
      },
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'CanvasText',
      logLevel: 'silent',
    });
    await page.setContent('<!doctype html><meta charset="utf-8"><textarea rows="6" cols="60">');
    await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' });
    await page.addScriptTag({
      content: `
        const field = document.querySelector('textarea');
        const M = CanvasText;
        window.model = M.createEditState({ text: '' });
        const select = () => { window.model = M.setSelection(model, field.selectionStart, field.selectionEnd); };
        window.reset = (text, anchor, focus, runs = []) => {
          field.value = text; field.focus(); field.setSelectionRange(anchor, focus);
          window.model = M.createEditState({ text, runs }); select();
        };
        field.addEventListener('compositionstart', () => { select(); window.model = M.compositionStart(model); });
        field.addEventListener('compositionupdate', (e) => { window.model = M.compositionUpdate(model, e.data); });
        field.addEventListener('compositionend', (e) => { window.model = M.compositionEnd(model, e.data); });
        field.addEventListener('input', (e) => {
          if (!e.isComposing) window.model = M.syncText(model, field.value, field.selectionStart);
        });
        field.addEventListener('copy', (e) => {
          select();
          for (const [type, value] of Object.entries(M.copySelection(model))) e.clipboardData.setData(type, value);
          e.preventDefault();
        });
        field.addEventListener('paste', (e) => {
          select();
          window.model = M.paste(model, {
            'text/plain': e.clipboardData.getData('text/plain'),
            [M.CLIPBOARD_TYPE]: e.clipboardData.getData(M.CLIPBOARD_TYPE),
          });
          field.value = model.text; field.setSelectionRange(model.focus, model.focus);
          e.preventDefault();
        });
      `,
    });
  }

  const state = (page: Page) =>
    page.evaluate(() => {
      const w = window as unknown as {
        model: { text: string; runs: unknown[]; composition?: unknown };
      };
      return {
        model: w.model.text,
        field: (document.querySelector('textarea') as HTMLTextAreaElement).value,
        runs: w.model.runs,
        composing: w.model.composition !== undefined,
      };
    });
  const reset = (page: Page, text: string, anchor: number, focus = anchor, runs: unknown[] = []) =>
    page.evaluate(
      ([t, a, f, r]) =>
        (window as unknown as { reset(...args: unknown[]): void }).reset(t, a, f, r),
      [text, anchor, focus, runs] as const,
    );

  test('follows CDP composition of Telex and VNI sequences', async ({ page }) => {
    await harness(page);
    const cdp = await page.context().newCDPSession(page);
    const sequences = read<Array<{ name: string; steps: string[]; commit: string }>>('ime.json');
    for (const { name, steps, commit } of sequences) {
      for (const form of ['NFC', 'NFD'] as const) {
        // Mid-word, between existing letters, and over a selection.
        for (const [anchor, focus, expected] of [
          [1, 1, `a${commit}bcd`],
          [1, 3, `a${commit}d`],
        ] as const) {
          await reset(page, 'abcd', anchor, focus);
          for (const step of steps) {
            const text = step.normalize(form);
            await cdp.send('Input.imeSetComposition', {
              text,
              selectionStart: text.length,
              selectionEnd: text.length,
            });
          }
          await cdp.send('Input.insertText', { text: commit.normalize(form) });
          const got = await state(page);
          expect(got.field.normalize('NFC'), name).toBe(expected.normalize('NFC'));
          expect(got.model, name).toBe(got.field);
          expect(got.composing, name).toBe(false);
        }
      }
    }
  });

  test('follows deletion, retyping, lines, emoji and the typed clipboard', async ({ page }) => {
    await harness(page);
    await reset(page, '', 0);
    await page.keyboard.type('tie');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText('ế');
    await page.keyboard.type('ng\ndòng 👩🏽‍💻 hai');
    let got = await state(page);
    expect(got.field).toBe('tiếng\ndòng 👩🏽‍💻 hai');
    expect(got.model).toBe(got.field);

    const bold = [{ start: 0, end: 5, textStyle: { fontWeight: 700 } }];
    await reset(page, 'tiếng\nviệt', 2, 8, bold);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+v');
    got = await state(page);
    expect(got.field).toBe('tiếng\nviệtếng\nvi');
    expect(got.model).toBe(got.field);
    expect(got.runs).toEqual([...bold, { start: 10, end: 13, textStyle: { fontWeight: 700 } }]);
  });
});
