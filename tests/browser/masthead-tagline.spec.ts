import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { compile } from '../../src/render/render.js';
import { themePresetNames } from '../../src/theme/load-theme.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * A publication name hangs its descenders below its line box. The tagline under
 * it must start lower than the lowest of them, at every size the name takes.
 */

const workspace = browserWorkspace('masthead-tagline');
const WIDTHS = [1440, 768, 375] as const;

const digest = parse(
  readFileSync(
    fileURLToPath(new URL('../../fixtures/compose/news-digest.spec.yaml', import.meta.url)),
    'utf8',
  ),
) as Record<string, unknown>;

const masthead = (preset: string, name: string) => ({
  version: 1,
  meta: { title: 'Masthead' },
  theme: { preset },
  blocks: [
    {
      type: 'publication-header',
      name,
      tagline: 'Holding The Line Between Both Of Them, Every Single Day',
    },
  ],
});

interface Ink {
  /** Lowest row the name paints, from the top of the captured area. */
  nameBottom: number;
  /** Highest row the tagline paints. */
  taglineTop: number;
  /** Pixels both of them paint. */
  shared: number;
}

/** What each of the two paints, read from captures that show one of them at a time. */
async function ink(page: Page): Promise<Ink> {
  const clip = await page.evaluate(async () => {
    await document.fonts.ready;
    const name = document.querySelector('.ak-masthead-name') as HTMLElement;
    const tagline = document.querySelector('.ak-masthead-tagline') as HTMLElement;
    window.scrollTo(0, 0);
    const first = name.getBoundingClientRect();
    const last = tagline.getBoundingClientRect();
    return {
      x: 0,
      y: Math.floor(first.top),
      width: document.documentElement.clientWidth,
      height: Math.ceil(last.bottom - first.top) + 8,
    };
  });
  const capture = async (hidden: string[]): Promise<string> => {
    await page.$$eval(
      '.ak-masthead-name, .ak-masthead-tagline',
      (elements, names) => {
        for (const element of elements as HTMLElement[]) {
          element.style.visibility = names.includes(element.className) ? 'hidden' : '';
        }
      },
      hidden,
    );
    return (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
  };
  const shots = [
    await capture(['ak-masthead-tagline']),
    await capture(['ak-masthead-name']),
    await capture(['ak-masthead-name', 'ak-masthead-tagline']),
  ];
  return page.evaluate(async (encoded) => {
    const [name, tagline, none] = (await Promise.all(
      encoded.map(async (base64) => {
        const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const context = canvas.getContext('2d', {
          willReadFrequently: true,
        }) as CanvasRenderingContext2D;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height);
      }),
    )) as [ImageData, ImageData, ImageData];
    const painted = (shot: ImageData, at: number) =>
      [0, 1, 2].some(
        (channel) =>
          Math.abs((shot.data[at + channel] as number) - (none.data[at + channel] as number)) > 32,
      );
    const found = { nameBottom: -1, taglineTop: Number.MAX_SAFE_INTEGER, shared: 0 };
    for (let y = 0; y < none.height; y += 1) {
      for (let x = 0; x < none.width; x += 1) {
        const at = (y * none.width + x) * 4;
        const byName = painted(name, at);
        const byTagline = painted(tagline, at);
        if (byName) found.nameBottom = y;
        if (byTagline) found.taglineTop = Math.min(found.taglineTop, y);
        if (byName && byTagline) found.shared += 1;
      }
    }
    return found;
  }, shots);
}

async function check(page: Page, name: string, spec: unknown): Promise<void> {
  const target = workspace.write(name, compile(spec as never).html);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`file://${target}`, { waitUntil: 'load' });
    const found = await ink(page);
    expect(found.nameBottom, `the name paints at ${width}px`).toBeGreaterThan(0);
    expect(found.taglineTop, `the tagline paints at ${width}px`).toBeLessThan(
      Number.MAX_SAFE_INTEGER,
    );
    expect(found.shared, `pixels both paint at ${width}px`).toBe(0);
    expect(found.nameBottom, `lowest name row at ${width}px`).toBeLessThan(found.taglineTop);
  }
}

for (const preset of ['newspaper', 'editorial']) {
  test(`the news digest name clears its tagline (${preset})`, async ({ page }) => {
    await check(page, `digest-${preset}`, { ...digest, theme: { preset } });
  });
}

// A descender in nearly every letter, in the short and the long size of a name,
// and wrapped onto a second line by the narrow widths.
for (const preset of themePresetNames()) {
  test(`a name full of descenders clears its tagline (${preset})`, async ({ page }) => {
    await check(page, `short-${preset}`, masthead(preset, 'Gypsy Jaguar Qjg'));
    await check(page, `long-${preset}`, masthead(preset, 'The Gypsy Jaguar Quarterly Paging'));
  });
}
