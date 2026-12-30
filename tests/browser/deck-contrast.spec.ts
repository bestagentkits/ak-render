/**
 * Words on a slide stay readable over whatever lies behind them: tints,
 * gradients and filled slide backgrounds, in every theme and both schemes.
 * Each run of text is measured against the pixels under its own letters.
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { relativeLuminance } from '../../src/audit/color-contrast.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { PRESETS } from '../../src/theme/presets.js';
import { pngPixels } from '../unit/support/png-pixels.js';

type Rgb = [number, number, number];

function decoded(bytes: Buffer) {
  const { width, height, pixels } = pngPixels(bytes);
  const step = pixels.length / (width * height);
  const at = (x: number, y: number): number[] => [
    ...pixels.subarray((y * width + x) * step, (y * width + x) * step + 3),
  ];
  return { width, height, at };
}

const slide = (layout: string, fills: Record<string, unknown>, background?: string) => ({
  id: `${layout}-${background ?? 'plain'}`,
  layout,
  ...(background === undefined ? {} : { background }),
  objects: Object.entries(fills).map(([slot, value]) => ({
    type: 'text',
    slot,
    ...(Array.isArray(value) ? { items: value } : { text: value }),
  })),
});

const WORDS = 'Kế hoạch cho quý tiếp theo của toàn bộ khu vực phía Nam';
const cover = { kicker: 'Đánh giá hằng quý', title: WORDS, subtitle: WORDS, footer: WORDS };
const closing = { title: 'Cảm ơn', subtitle: WORDS };
const section = { kicker: 'Phần một', title: 'Kết quả', subtitle: WORDS };
const slides = [
  slide('cover', cover),
  slide('section', section),
  slide('closing', closing),
  slide('quote', { quote: WORDS, attribution: 'Trưởng nhóm' }),
  slide('agenda', { title: 'Nội dung', body: ['Một', 'Hai', 'Ba'] }),
  slide('comparison', { title: 'So sánh', left: ['Trước', WORDS], right: ['Sau', WORDS] }),
  slide('process', { title: 'Quy trình', body: WORDS }),
  {
    id: 'process-steps',
    layout: 'process',
    objects: ['Một', 'Hai', 'Ba'].map((name) => ({
      type: 'text',
      slot: 'steps',
      text: `${name}\nLàm từng bước`,
    })),
  },
  {
    id: 'roadmap-phases',
    layout: 'roadmap',
    objects: ['Xuân', 'Hạ', 'Thu'].map((name) => ({
      type: 'text',
      slot: 'phases',
      text: `${name}\nPhát hành một phần`,
    })),
  },
  {
    id: 'table',
    layout: 'chart',
    objects: [
      { type: 'text', slot: 'title', text: 'Bảng' },
      {
        type: 'table',
        slot: 'chart',
        columns: ['Vùng', 'Đội', 'Giờ'],
        rows: [
          ['Bắc', '12', '30'],
          ['Nam', '18', '24'],
        ],
      },
      { type: 'text', slot: 'caption', text: WORDS },
    ],
  },
  ...['accent', 'muted', 'text'].map((background) =>
    slide('kpi', { title: 'Số liệu', metrics: '81%' }, background),
  ),
  ...['surface', 'accent', 'muted', 'text', 'info', 'success', 'warning', 'danger'].flatMap(
    (background) => [slide('cover', cover, background), slide('closing', closing, background)],
  ),
];

/** Contrast of each run of words against the worst tenth of what is behind it. */
async function failures(page: Page, index: number): Promise<string[]> {
  const current = page.locator('.ak-slide.is-current');
  const targets = await current.evaluate((root) => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (color: string): number[] => {
      if (!canvas) throw new Error('no canvas');
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const origin = root.getBoundingClientRect();
    return [
      ...root.querySelectorAll<HTMLElement>(
        '.ak-stage p, .ak-stage li, .ak-stage h2, .ak-stage th, .ak-stage td',
      ),
    ]
      .filter((element) => element.getClientRects().length > 0 && !element.closest('.ak-sr'))
      .map((element) => {
        const style = getComputedStyle(element);
        const [r = 0, g = 0, b = 0, a = 255] = rgba(style.color);
        const scale = element.getBoundingClientRect().width / (element.offsetWidth || 1);
        const size = Number.parseFloat(style.fontSize) * scale;
        const range = document.createRange();
        range.selectNodeContents(element);
        return {
          words: (element.textContent ?? '').slice(0, 24),
          color: [r, g, b, a / 255],
          floor: size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5,
          boxes: [...range.getClientRects()].map((box) => ({
            x: box.x - origin.x,
            y: box.y - origin.y,
            w: box.width,
            h: box.height,
          })),
        };
      });
  });
  const shown = decoded(await current.screenshot({ animations: 'disabled' }));
  const paint = (transparent: boolean) =>
    current.evaluate((root, hide) => {
      for (const element of root.querySelectorAll<HTMLElement>('.ak-stage *')) {
        if (hide) element.style.setProperty('color', 'transparent', 'important');
        else element.style.removeProperty('color');
      }
    }, transparent);
  await paint(true);
  const bare = decoded(await current.screenshot({ animations: 'disabled' }));
  await paint(false);
  const found: string[] = [];
  for (const target of targets) {
    const ratios: number[] = [];
    for (const box of target.boxes) {
      for (let y = Math.max(0, Math.floor(box.y)); y < Math.min(shown.height, box.y + box.h); y++) {
        for (
          let x = Math.max(0, Math.floor(box.x));
          x < Math.min(shown.width, box.x + box.w);
          x++
        ) {
          const a = shown.at(x, y);
          const back = bare.at(x, y);
          if (!a.some((v, c) => Math.abs(v - (back[c] as number)) > 24)) continue;
          const alpha = target.color[3] as number;
          const front = [0, 1, 2].map(
            (c) => (target.color[c] as number) * alpha + (back[c] as number) * (1 - alpha),
          ) as Rgb;
          const one = relativeLuminance(front);
          const two = relativeLuminance(back.slice(0, 3) as Rgb);
          ratios.push((Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05));
        }
      }
    }
    ratios.sort((a, b) => a - b);
    const worst = ratios[Math.floor((ratios.length - 1) * 0.1)] ?? 1;
    if (worst + 0.005 < target.floor) {
      found.push(`${slides[index]?.id} "${target.words}" ${worst.toFixed(2)}`);
    }
  }
  return found;
}

for (const theme of Object.keys(PRESETS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${theme} ${colorScheme}: slide text stays readable`, async ({ page }, info) => {
      test.setTimeout(240_000);
      const file = info.outputPath('contrast.html');
      writeFileSync(
        file,
        compileDeck(
          { kind: 'deck', version: 1, meta: { title: 'Contrast', lang: 'vi' }, theme, slides },
          { allowOverflow: true },
        ).html,
      );
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const found: string[] = [];
      for (const size of [
        { width: 1280, height: 720 },
        { width: 390, height: 844 },
      ]) {
        await page.setViewportSize(size);
        await page.goto(pathToFileURL(file).href);
        for (let index = 0; index < slides.length; index += 1) {
          await page.evaluate(
            (i) => (window as unknown as { akDeck: { goTo(id: string): void } }).akDeck.goTo(i),
            slides[index]?.id ?? '',
          );
          for (const line of await failures(page, index)) found.push(`${size.width} ${line}`);
        }
      }
      expect(found).toEqual([]);
    });
  }
}
