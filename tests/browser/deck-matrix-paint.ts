/**
 * What is really painted, and whether it can be read. Each slide state is shot
 * as it is, again with every text taken away and, where there are pictures or
 * drawings, again with those taken away. No difference in a box means a reader
 * does not see what stood there. Text is also measured for contrast: its
 * rendered colour against the pixels behind it.
 */
import { inflateSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';
import { relativeLuminance } from '../../src/audit/color-contrast.js';

/**
 * Gradients are redrawn with a level or two of noise, so only a difference a
 * reader could notice counts.
 */
const NOTICEABLE = 12;

/** WCAG 2.2 AA, as the `ui/text-contrast` audit rule applies it. */
const FLOOR = { large: 3, normal: 4.5 };

/**
 * Smoothed glyph edges never reach the full colour, so what arrives on screen
 * is held to this share of the floor. It catches a veil over the text.
 */
const ON_SCREEN = 0.6;

export interface Picture {
  width: number;
  height: number;
  step: number;
  data: Buffer;
}

/** The unfiltered samples of an 8-bit RGB or RGBA PNG. */
export function decodePng(png: Buffer): Picture {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (png[24] !== 8 || (png[25] !== 2 && png[25] !== 6)) throw new Error('not an 8-bit RGB PNG');
  const step = png[25] === 6 ? 4 : 3;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') {
      data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    }
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * step;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x += 1) {
      const at = y * stride + x;
      let predicted = 0;
      if (filter === 1) predicted = x >= step ? (out[at - step] as number) : 0;
      else if (filter === 2) predicted = y > 0 ? (out[at - stride] as number) : 0;
      else if (filter !== 0) {
        const a = x >= step ? (out[at - step] as number) : 0;
        const b = y > 0 ? (out[at - stride] as number) : 0;
        if (filter === 3) predicted = (a + b) >> 1;
        else {
          const c = x >= step && y > 0 ? (out[at - stride - step] as number) : 0;
          const p = a + b - c;
          const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
          predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
      }
      out[at] = (raw[line + x] as number) + predicted;
    }
  }
  return { width, height, step, data: out };
}

type Rgb = [number, number, number];

const ratio = (one: Rgb, other: Rgb): number => {
  const a = relativeLuminance(one);
  const b = relativeLuminance(other);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The pixels inside the boxes that differ between the two shots: for each, what
 * is there and what lies behind it.
 */
export function changed(shown: Picture, without: Picture, boxes: Box[]): [Rgb, Rgb][] {
  const out: [Rgb, Rgb][] = [];
  for (const box of boxes) {
    const right = Math.min(Math.ceil(box.x + box.width), shown.width);
    const bottom = Math.min(Math.ceil(box.y + box.height), shown.height);
    for (let y = Math.max(Math.floor(box.y), 0); y < bottom; y += 1) {
      for (let x = Math.max(Math.floor(box.x), 0); x < right; x += 1) {
        const i = (y * shown.width + x) * shown.step;
        const j = (y * without.width + x) * without.step;
        const a: Rgb = [shown.data[i] ?? 0, shown.data[i + 1] ?? 0, shown.data[i + 2] ?? 0];
        const b: Rgb = [without.data[j] ?? 0, without.data[j + 1] ?? 0, without.data[j + 2] ?? 0];
        if (a.some((v, c) => Math.abs(v - b[c as 0]) > NOTICEABLE)) out.push([a, b]);
      }
    }
  }
  return out;
}

const percentile = (values: number[], share: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * share)] as number;
};

/** The strongest contrast that reaches the eye, ignoring stray pixels. */
export const rendered = (pixels: [Rgb, Rgb][]): number =>
  percentile(
    pixels.map(([front, back]) => ratio(front, back)),
    0.98,
  );

interface Target {
  index: number;
  label: string;
  text: boolean;
  /** The colour the text is painted in, alpha and ancestor opacity included. */
  color: [number, number, number, number];
  large: boolean;
}

/** The rules that take text, or pictures and drawings, away without moving anything. */
export const hideRules = (page: Page) =>
  page.evaluate(() => {
    const sheet = document.styleSheets[0] as CSSStyleSheet;
    const rules = [...sheet.cssRules].map((rule) => rule.cssText).join('');
    if (rules.includes('ak-dm-notext')) return;
    const gone =
      'color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important;transition:none!important';
    for (const rule of [
      `html.ak-dm-notext [data-dm-text],html.ak-dm-notext [data-dm-text]::marker{${gone}}`,
      // Counters and icons the page generates are words on the paper too.
      `html.ak-dm-notext [data-dm-text]::before,html.ak-dm-notext [data-dm-text]::after{${gone}}`,
      'html.ak-dm-notext text[data-dm-text],html.ak-dm-notext tspan[data-dm-text]{fill:transparent!important;stroke:transparent!important}',
      'html.ak-dm-nographic [data-dm-target]:is(img,svg){opacity:0!important;transition:none!important}',
    ]) {
      sheet.insertRule(rule, sheet.cssRules.length);
    }
  });

/** Mark the text runs, pictures and chart drawings of these objects. */
const mark = async (page: Page, objects: string[]): Promise<Target[]> => {
  await hideRules(page);
  return page.evaluate((ids) => {
    const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (color: string): [number, number, number, number] => {
      if (!paint) throw new Error('no canvas');
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      return [r ?? 0, g ?? 0, b ?? 0, (a ?? 0) / 255];
    };
    const targets: Target[] = [];
    const add = (element: Element, id: string, kind: string) => {
      if (element.closest('.ak-sr') || element.getClientRects().length === 0) return;
      // What a browser draws instead of these elements is not their text.
      if (element.closest('progress,meter,canvas')) return;
      // A phone collapses a connector to a point and shows its alternative text,
      // which is checked in its place.
      const rect = element.getBoundingClientRect();
      const stand = element.closest('.ak-described.ak-linear')?.querySelector('.ak-shape-alt');
      const collapsed = rect.width <= 1.5 && rect.height <= 1.5;
      if (kind === 'drawing' && collapsed && (stand?.getClientRects().length ?? 0) > 0) return;
      const style = getComputedStyle(element);
      const drawn = element instanceof SVGElement;
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        opacity *= Number(getComputedStyle(node).opacity);
      }
      const [r, g, b, a] = rgba(
        drawn && style.fill !== 'none' ? style.fill : style.webkitTextFillColor,
      );
      // The size on screen: a scaled stage or drawing shrinks the type with it.
      const box = element as HTMLElement;
      const scale = drawn
        ? ((element as SVGGraphicsElement).getScreenCTM?.()?.a ?? 1)
        : box.offsetWidth > 0
          ? box.getBoundingClientRect().width / box.offsetWidth
          : 1;
      const size = Number.parseFloat(style.fontSize) * scale;
      const weight = Number.parseInt(style.fontWeight, 10);
      element.setAttribute('data-dm-target', String(targets.length));
      if (kind === 'text') element.setAttribute('data-dm-text', '');
      const words = element.textContent?.trim().slice(0, 30) ?? '';
      targets.push({
        index: targets.length,
        label: `${id}: ${kind} ${words}`.trim(),
        text: kind === 'text',
        color: [r, g, b, a * opacity],
        large: size >= 24 || (size >= 18.66 && weight >= 700),
      });
    };
    for (const id of ids) {
      const root = document.getElementById(`ak-o-${id}`);
      if (!root) continue;
      for (const element of [root, ...root.querySelectorAll('*')]) {
        const tag = element.tagName.toLowerCase();
        if (tag === 'img') add(element, id, 'picture');
        else if (tag === 'svg') add(element, id, 'drawing');
        else if ([...element.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim())) {
          add(element, id, 'text');
        }
      }
    }
    return targets;
  }, objects);
};

/**
 * Scroll the first waiting target into view and give the boxes of every waiting
 * target that is now on the screen: one per line of text.
 */
const inView = (page: Page, waiting: number[]): Promise<{ index: number; boxes: Box[] }[]> =>
  page.evaluate((indexes) => {
    const find = (index: number) =>
      document.querySelector(`[data-dm-target="${index}"]`) as Element;
    const scrolls = (value: string) => value === 'auto' || value === 'scroll';
    const first = find(indexes[0] as number);
    for (let node = first.parentElement; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (!scrolls(style.overflowX) && !scrolls(style.overflowY)) continue;
      const outer = node.getBoundingClientRect();
      const inner = first.getBoundingClientRect();
      node.scrollLeft += inner.left - outer.left;
      node.scrollTop += inner.top - outer.top;
    }
    const box = first.getBoundingClientRect();
    if (box.bottom > innerHeight || box.top < 0) {
      scrollBy(0, box.top + box.height / 2 - innerHeight / 2);
    }
    const out: { index: number; boxes: Box[] }[] = [];
    for (const index of indexes) {
      const element = find(index);
      const view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      for (let node = element.parentElement; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
        if (node === document.documentElement || node === document.body) continue;
        const clip = node.getBoundingClientRect();
        view.left = Math.max(view.left, clip.left);
        view.top = Math.max(view.top, clip.top);
        view.right = Math.min(view.right, clip.right);
        view.bottom = Math.min(view.bottom, clip.bottom);
      }
      const rects = element.hasAttribute('data-dm-text')
        ? [...element.childNodes].flatMap((node) => {
            if (node.nodeType !== 3 || !node.textContent?.trim()) return [];
            const range = document.createRange();
            range.selectNodeContents(node);
            return [...range.getClientRects()];
          })
        : [element.getBoundingClientRect()];
      let whole = 0;
      let seen = 0;
      const boxes: Box[] = [];
      for (const rect of rects) {
        const x = Math.max(rect.left, view.left);
        const y = Math.max(rect.top, view.top);
        const width = Math.min(rect.right, view.right) - x;
        const height = Math.min(rect.bottom, view.bottom) - y;
        whole += rect.width * rect.height;
        if (width < 1 || height < 1) continue;
        seen += width * height;
        boxes.push({ x, y, width, height });
      }
      if (boxes.length > 0 && seen >= whole / 2) out.push({ index, boxes });
    }
    return out;
  }, waiting);

/** Problems of the current slide among the given objects. */
export async function paintProblems(page: Page, objects: string[]): Promise<string[]> {
  const problems: string[] = [];
  const targets = await mark(page, objects);
  let waiting = targets.map((t) => t.index);
  const toggle = (name: string, on: boolean) =>
    page.evaluate(
      ([value, state]) => {
        document.documentElement.classList.toggle(value as string, state as boolean);
      },
      [name, on] as const,
    );
  while (waiting.length > 0) {
    const found = await inView(page, waiting);
    if (!found.some((f) => f.index === waiting[0])) {
      problems.push(`${targets[waiting[0] as number]?.label} is off the screen`);
      waiting = waiting.slice(1);
      continue;
    }
    // One shot of the region that holds every box, so little is encoded.
    const all = found.flatMap((f) => f.boxes);
    const x = Math.floor(Math.min(...all.map((b) => b.x)));
    const y = Math.floor(Math.min(...all.map((b) => b.y)));
    const clip = {
      x,
      y,
      width: Math.ceil(Math.max(...all.map((b) => b.x + b.width))) - x,
      height: Math.ceil(Math.max(...all.map((b) => b.y + b.height))) - y,
    };
    const shoot = async () =>
      decodePng(await page.screenshot({ clip, animations: 'disabled', caret: 'hide' }));
    const shown = await shoot();
    const kinds = new Set(found.map((f) => targets[f.index]?.text));
    let noText = shown;
    let noGraphic = shown;
    if (kinds.has(true)) {
      await toggle('ak-dm-notext', true);
      noText = await shoot();
      await toggle('ak-dm-notext', false);
    }
    if (kinds.has(false)) {
      await toggle('ak-dm-nographic', true);
      noGraphic = await shoot();
      await toggle('ak-dm-nographic', false);
    }
    for (const { index, boxes } of found) {
      const target = targets[index] as Target;
      const local = boxes.map((b) => ({ ...b, x: b.x - x, y: b.y - y }));
      const pixels = changed(shown, target.text ? noText : noGraphic, local);
      if (pixels.length === 0) {
        problems.push(`${target.label} is not painted`);
        continue;
      }
      if (!target.text) continue;
      const floor = target.large ? FLOOR.large : FLOOR.normal;
      const [r, g, b, a] = target.color;
      // Against the worst tenth of what lies behind the letters.
      const wanted = percentile(
        pixels.map(([, back]) => {
          const front = [r, g, b].map((v, c) => v * a + (back[c] as number) * (1 - a)) as Rgb;
          return ratio(front, back);
        }),
        0.1,
      );
      const arrived = rendered(pixels);
      if (wanted + 0.005 < floor) {
        problems.push(`${target.label} has contrast ${wanted.toFixed(2)}:1, needs ${floor}:1`);
      } else if (arrived < floor * ON_SCREEN) {
        problems.push(`${target.label} reaches only ${arrived.toFixed(2)}:1 on screen`);
      }
    }
    const done = new Set(found.map((f) => f.index));
    waiting = waiting.filter((index) => !done.has(index));
  }
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('[data-dm-target]')) {
      element.removeAttribute('data-dm-target');
      element.removeAttribute('data-dm-text');
    }
    scrollTo(0, 0);
  });
  return problems;
}

type Damage =
  | 'transparent text'
  | 'text in the background colour'
  | 'faint text on white'
  | 'a veil over the stage'
  | 'a cover over the stage'
  | 'text cut to one line'
  | 'a clipped drawing'
  | 'a hidden picture';

/** Break the page as a regression would, and each way must be reported. */
export async function proveUnpaintedFails(
  page: Page,
  fresh: (slideId: string) => Promise<void>,
  clipped: (page: Page) => Promise<string[]>,
): Promise<void> {
  const cases: [Damage, slide: string, object: string][] = [
    ['transparent text', 'cover', 'cover-title'],
    ['text in the background colour', 'cover', 'cover-title'],
    ['faint text on white', 'cover', 'cover-title'],
    ['a veil over the stage', 'cover', 'cover-title'],
    ['a cover over the stage', 'cover', 'cover-title'],
    ['text cut to one line', 'story', 'story-body'],
    ['a clipped drawing', 'column', 'column-chart'],
    ['a hidden picture', 'story', 'story-image'],
  ];
  for (const [damage, slide, object] of cases) {
    await fresh(slide);
    await page.evaluate(
      ([kind, id]) => {
        const root = document.getElementById(`ak-o-${id}`) as HTMLElement;
        const all = [root, ...root.querySelectorAll<HTMLElement>('*')];
        const set = (element: HTMLElement | SVGElement, name: string, value: string) =>
          element.style.setProperty(name, value, 'important');
        const stage = (background: string) =>
          document.styleSheets[0]?.insertRule(
            `.ak-stage::after{content:"";position:absolute;inset:0;background:${background};z-index:99}`,
            document.styleSheets[0].cssRules.length,
          );
        if (kind === 'transparent text') for (const e of all) set(e, 'color', 'transparent');
        const paper = { 'text in the background colour': '#fff', 'faint text on white': '#f1f1f1' };
        const ink = paper[kind as keyof typeof paper];
        if (ink) {
          set(root, 'background', '#fff');
          for (const e of all) set(e, 'color', ink);
        }
        if (kind === 'a veil over the stage') stage('rgba(128,128,128,0.93)');
        if (kind === 'a cover over the stage') stage('#fff');
        if (kind === 'text cut to one line') {
          for (const child of root.children as HTMLCollectionOf<HTMLElement>) {
            set(child, 'height', '1em');
            set(child, 'overflow', 'hidden');
          }
        }
        if (kind === 'a clipped drawing') {
          for (const svg of root.querySelectorAll('svg')) set(svg, 'clip-path', 'inset(100%)');
        }
        if (kind === 'a hidden picture') {
          for (const image of root.querySelectorAll('img')) set(image, 'visibility', 'hidden');
        }
      },
      [damage, object],
    );
    const cut = damage === 'text cut to one line';
    const found = cut ? await clipped(page) : await paintProblems(page, [object]);
    expect(found, `${damage} goes unnoticed`).not.toEqual([]);
  }
  await fresh('cover');
}
