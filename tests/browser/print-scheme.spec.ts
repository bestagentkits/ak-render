import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { themePresetNames } from '../../src/theme/load-theme.js';

const SPEC = `version: 1
meta:
  title: Print fixture
datasets:
  services:
    - { service: api, p95: 182, status: healthy }
    - { service: auth, p95: 96, status: down }
blocks:
  - type: hero
    eyebrow: Decision memo
    title: Printed from a dark screen
    description: Every word stays readable on white paper.
  - type: kpi
    items:
      - { label: Requests, value: 238k, delta: '+12.8%', trend: up, good: up, series: [1, 3, 2, 4] }
      - { label: Errors, value: '0.6%', delta: '-0.1 pt', trend: down, good: down }
  - type: section
    title: Recommendation
    blocks:
      - type: text
        text: "Body text with a [link](https://example.com) and \`code\`."
      - type: comparison
        left: { label: Keep, items: [One] }
        right: { label: Move, items: [Two] }
  - { type: callout, tone: info, title: Note, text: A note on its own ground. }
  - { type: callout, tone: danger, title: Risk, text: A risk on its own ground. }
  - type: code
    language: ts
    text: "const answer = 42; // why\\nexport function ask(): string { return 'x'; }"
  - type: chart
    kind: bar
    title: Trend
    labels: [a, b, c]
    series: [{ label: Count, values: [1, 2, 3] }]
  - type: metric-breakdown
    title: Traffic
    parts: [{ label: Web, value: 3 }, { label: Mobile, value: 1 }]
  - type: data-table
    title: Services
    dataRef: services
    columns:
      - { key: service, label: Service }
      - { key: p95, label: p95, type: number }
      - { key: status, label: Status, type: badge, tones: { healthy: success, down: danger } }
  - type: bento
    title: Highlights
    items:
      - { title: Speed, value: '42%', text: Faster builds., size: large }
      - { title: Size, value: 3 MB }
  - type: marquee
    label: Works with
    items: [One, Two, Three, Four]
  - type: feature-matrix
    title: Compare plans
    plans: [Starter, Team]
    rows:
      - { feature: Feature A, values: [false, true] }
      - { feature: Seats, values: ['1', Unlimited] }
  - type: pricing
    plans:
      - { name: Starter, price: 0, currency: USD, features: [A limit], cta: { label: Start free, href: '#a' } }
      - { name: Team, price: 24, currency: USD, highlight: true, features: [A feature], cta: { label: Start a trial, href: '#b' } }
  - type: cta
    eyebrow: Next
    title: Ship the change
    text: One line of support.
    actions:
      - { label: Read more, href: 'https://example.com' }
`;

/**
 * Text that falls under 4.5:1 on paper with background graphics off: a ground
 * counts only when its box keeps its colours.
 */
function faintText(): string[] {
  const canvas = document.createElement('canvas').getContext('2d', {
    willReadFrequently: true,
  }) as CanvasRenderingContext2D;
  const rgba = (color: string): number[] => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top: number[], under: number[]): number[] =>
    [0, 1, 2].map((i) => (top[i] ?? 0) * (top[3] ?? 0) + (under[i] ?? 0) * (1 - (top[3] ?? 0)));
  const luminance = (color: number[]): number => {
    const [r = 0, g = 0, b = 0] = color.map((v) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const faint: string[] = [];
  let checked = 0;
  for (const element of document.querySelectorAll('body *')) {
    const words = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent?.trim() ?? '')
      .join('');
    if (words === '' || !/[\p{L}\p{N}]/u.test(words)) continue;
    const box = element.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) continue;
    if (getComputedStyle(element).visibility !== 'visible') continue;
    const layers: number[][] = [];
    let opacity = 1;
    for (let e: Element | null = element; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      opacity *= Number(style.opacity);
      if (style.getPropertyValue('print-color-adjust') === 'exact') {
        layers.push(rgba(style.backgroundColor));
      }
    }
    const ground = layers.reverse().reduce((under, layer) => over(layer, under), [255, 255, 255]);
    const style = getComputedStyle(element);
    const colour = rgba(element instanceof SVGElement ? style.fill : style.color);
    const ink = over([...colour.slice(0, 3), (colour[3] ?? 1) * opacity], ground);
    const [high = 0, low = 0] = [luminance(ink), luminance(ground)].sort((a, b) => b - a);
    const ratio = (high + 0.05) / (low + 0.05);
    checked += 1;
    if (ratio < 4.5)
      faint.push(`${element.getAttribute('class')} "${words.slice(0, 24)}" ${ratio.toFixed(2)}`);
  }
  if (checked < 20) throw new Error(`only ${checked} texts found`);
  return faint;
}

for (const theme of themePresetNames()) {
  test(`${theme} prints light from either dark scheme`, async ({ page }) => {
    const file = test.info().outputPath(`${theme}.html`);
    writeFileSync(file, compile(SPEC, { theme }).html);
    for (const scheme of ['dark', 'light'] as const) {
      // Dark by the system, then dark by the reader's toggle on a light system.
      await page.emulateMedia({ media: 'screen', colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto(pathToFileURL(file).href);
      await page.evaluate(() => document.fonts.ready);
      if (scheme === 'light') {
        await page.locator('.ak-theme-toggle').click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      }
      const ground = () =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement).getPropertyValue('--ak-color-background'),
        );
      const onScreen = await ground();
      await page.emulateMedia({ media: 'print' });
      expect(await ground(), `${scheme} system: print palette`).not.toBe(onScreen);
      expect(await page.evaluate(faintText), `${scheme} system`).toEqual([]);
      // A mark drawn as a background would print as nothing; a border always prints.
      const marks = await page
        .locator('td[data-value="no"] .ak-matrix-mark')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const stroke = getComputedStyle(element, '::before');
            return parseFloat(stroke.borderTopWidth) > 0 && parseFloat(stroke.width) > 0;
          }),
        );
      expect(marks.length).toBeGreaterThan(0);
      expect(marks).not.toContain(false);
    }
  });
}

const PAGES = ['src/recipes/page-recipes', 'fixtures/pages'].flatMap((dir) =>
  readdirSync(dir)
    .filter((name) => name.endsWith('.yaml'))
    .map((name) => `${dir}/${name}`),
);

/**
 * Text that paints no ink of its own: gradient-clipped or transparent glyphs
 * vanish on paper with background graphics off.
 */
function inklessText(): string[] {
  const clear = /^rgba\(.*, 0\)$|\/ 0\)$|^transparent$/u;
  return [...document.querySelectorAll('body *')].flatMap((element) => {
    if (element instanceof SVGElement) return [];
    const words = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent?.trim() ?? '')
      .join('');
    const box = element.getBoundingClientRect();
    if (words === '' || box.width < 2 || box.height < 2) return [];
    const style = getComputedStyle(element);
    if (style.visibility !== 'visible') return [];
    let clipped = false;
    for (let e: Element | null = element; e; e = e.parentElement) {
      clipped ||= getComputedStyle(e).backgroundClip === 'text';
    }
    const fill = style.getPropertyValue('-webkit-text-fill-color');
    const outlined = parseFloat(style.getPropertyValue('-webkit-text-stroke-width')) > 0;
    return clipped || (!outlined && (clear.test(style.color) || clear.test(fill)))
      ? [`${element.getAttribute('class')} "${words.slice(0, 24)}"`]
      : [];
  });
}

for (const theme of themePresetNames()) {
  test(`${theme} prints every page's text in solid ink`, async ({ page }) => {
    test.slow();
    for (const [index, source] of [...PAGES, ''].entries()) {
      const html = compile(source === '' ? SPEC : readFileSync(source, 'utf8'), {
        theme,
        source: source === '' ? 'print-fixture' : source,
      }).html;
      const file = test.info().outputPath(`${index}.html`);
      writeFileSync(file, html);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ media: 'print', colorScheme, reducedMotion: 'reduce' });
        await page.goto(pathToFileURL(file).href);
        expect(await page.evaluate(inklessText), `${source} ${colorScheme}`).toEqual([]);
      }
    }
  });
}
