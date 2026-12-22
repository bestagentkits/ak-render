/**
 * What is really painted. Style properties cannot tell that text has the colour
 * of its background or that something lies on top of it, so each text, picture
 * and chart drawing is shot as it is and again with only itself taken away. No
 * difference means a reader does not see it.
 */
import { inflateSync } from 'node:zlib';
import { expect, type Page } from '@playwright/test';

/**
 * Gradients are redrawn with a level or two of noise, so only a difference a
 * reader could notice counts.
 */
const NOTICEABLE = 12;

/** The unfiltered samples of an 8-bit screenshot. */
function samples(png: Buffer): Buffer {
  const width = png.readUInt32BE(16);
  const step = png[25] === 6 ? 4 : 3;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') {
      data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
    }
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * step;
  const out = Buffer.alloc((raw.length / (stride + 1)) * stride);
  for (let y = 0; y * (stride + 1) < raw.length; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const at = y * stride + x;
      const a = x >= step ? (out[at - step] as number) : 0;
      const b = y > 0 ? (out[at - stride] as number) : 0;
      const c = x >= step && y > 0 ? (out[at - stride - step] as number) : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const predicted = [0, a, b, (a + b) >> 1, paeth][filter as number] as number;
      out[at] = (raw[y * (stride + 1) + 1 + x] as number) + predicted;
    }
  }
  return out;
}

export function looksTheSame(one: Buffer, other: Buffer): boolean {
  const a = samples(one);
  const b = samples(other);
  return a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] as number)) <= NOTICEABLE);
}

/** A small set that covers text, lists, pictures, charts, tables and quotes. */
export const PAINTED_SLIDES = [
  'cover',
  'agenda',
  'story',
  'column',
  'doughnut',
  'plan-table',
  'system',
  'voice',
  'sources',
];

interface Target {
  index: number;
  label: string;
}

/** Mark the text runs, pictures and chart drawings of these objects. */
const mark = (page: Page, objects: string[]): Promise<Target[]> =>
  page.evaluate((ids) => {
    const targets: Target[] = [];
    const add = (element: Element, id: string, kind: string) => {
      if (element.getClientRects().length === 0 || element.closest('.ak-sr')) return;
      element.setAttribute('data-dm-target', String(targets.length));
      const text = element.textContent?.trim().slice(0, 30) ?? '';
      targets.push({ index: targets.length, label: `${id}: ${kind} ${text}`.trim() });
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

/** Problems of the current slide among the given objects. */
export async function paintProblems(page: Page, objects: string[]): Promise<string[]> {
  const problems: string[] = [];
  for (const { index, label } of await mark(page, objects)) {
    const selector = `[data-dm-target="${index}"]`;
    const clip = await page.evaluate((query) => {
      const element = document.querySelector(query) as Element;
      let box = element.getBoundingClientRect();
      if (box.bottom > innerHeight || box.top < 0) {
        scrollBy(0, box.top + box.height / 2 - innerHeight / 2);
        box = element.getBoundingClientRect();
      }
      const x = Math.max(box.left, 0);
      const y = Math.max(box.top, 0);
      const width = Math.min(box.right, innerWidth) - x;
      const height = Math.min(box.bottom, innerHeight) - y;
      return width >= 1 && height >= 1 ? { x, y, width, height } : undefined;
    }, selector);
    if (!clip) {
      problems.push(`${label} is off the screen`);
      continue;
    }
    const shoot = () => page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
    const before = await shoot();
    // Through the CSSOM: the page's policy ignores a written style attribute.
    const restore = await page.evaluate(
      ([query, text]) => {
        const element = document.querySelector(query as string) as HTMLElement;
        const names = text
          ? ['color', '-webkit-text-fill-color', 'text-shadow', 'text-decoration-color', 'fill']
          : ['opacity'];
        const saved = [...names, 'stroke', 'transition'].map((name) => [
          name,
          element.style.getPropertyValue(name),
          element.style.getPropertyPriority(name),
        ]);
        element.style.setProperty('transition', 'none', 'important');
        for (const name of names) {
          const value = name === 'opacity' ? '0' : name === 'text-shadow' ? 'none' : 'transparent';
          element.style.setProperty(name, value, 'important');
        }
        if (text) element.style.setProperty('stroke', 'transparent', 'important');
        return saved;
      },
      [selector, label.includes(': text')] as const,
    );
    const after = await shoot();
    await page.evaluate(
      ([query, saved]) => {
        const element = document.querySelector(query as string) as HTMLElement;
        for (const [name, value, priority] of saved as string[][]) {
          if (value) element.style.setProperty(name as string, value, priority);
          else element.style.removeProperty(name as string);
        }
      },
      [selector, restore] as const,
    );
    if (looksTheSame(before, after)) problems.push(`${label} is not painted`);
  }
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('[data-dm-target]')) {
      element.removeAttribute('data-dm-target');
    }
    scrollTo(0, 0);
  });
  return problems;
}

type Damage =
  | 'transparent text'
  | 'text in the background colour'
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
        if (kind === 'transparent text') for (const e of all) set(e, 'color', 'transparent');
        if (kind === 'text in the background colour') {
          set(root, 'background', '#fff');
          for (const e of all) set(e, 'color', '#fff');
        }
        if (kind === 'a cover over the stage') {
          document.styleSheets[0]?.insertRule(
            '.ak-stage::after{content:"";position:absolute;inset:0;background:#fff;z-index:99}',
            document.styleSheets[0].cssRules.length,
          );
        }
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
    // A hidden picture has no box left to shoot; the style check reports it.
    if (damage === 'a hidden picture') {
      expect(found.length, damage).toBeGreaterThan(0);
    } else {
      expect(found, `${damage} goes unnoticed`).not.toEqual([]);
    }
  }
  await fresh('cover');
}
