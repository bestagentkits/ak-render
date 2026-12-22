// Chromium evidence for the HTML side: line breaks against the predicted ones,
// width error per bundled face, network requests, and slide screenshots.
// Usage: node build.mjs && node measure.mjs   (CHROMIUM=<path> to override)
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const { createMeasurer, EMBEDDED_FONTS, LATIN_RANGE, VIETNAMESE_RANGE } = await import('./out/metrics.mjs');
const path = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium';
const browser = await chromium.launch(existsSync(path) ? { executablePath: path } : {});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const requests = [];
page.on('request', (r) => requests.push(r.url().slice(0, 30)));

const file = new URL('./out/handoff.html-1.html', import.meta.url);
await page.goto(file.href);
await page.evaluate(() => document.fonts.ready);
const rendered = await page.evaluate(() =>
  [...document.querySelectorAll('.o')].flatMap((object) =>
    [...object.querySelectorAll('p')].map((paragraph, index) => {
      const lines = [];
      let top;
      const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let i = 0; i < node.length; i += 1) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getClientRects()[0];
          if (!rect || rect.width === 0) continue;
          if (top === undefined || rect.top > top + rect.height / 2) lines.push('');
          top = rect.top;
          lines[lines.length - 1] += node.data[i];
        }
      }
      return { id: object.id, index, lines: lines.map((l) => l.trim()) };
    }),
  ),
);
const geometry = JSON.parse(readFileSync(new URL('./out/handoff.geometry-1.json', import.meta.url))).flat();
const comparisons = rendered.flatMap(({ id, index, lines }) => {
  const predicted = geometry.find((o) => o.id === id)?.lines?.[index];
  return predicted ? [{ id, predicted, rendered: lines, same: JSON.stringify(predicted) === JSON.stringify(lines) }] : [];
});
const sections = page.locator('section');
for (let i = 0; i < (await sections.count()); i += 1) {
  await sections.nth(i).screenshot({ path: new URL(`./out/html-slide-${i + 1}.png`, import.meta.url).pathname });
}

// Width error of the advance-table estimate, without its safety margin's help.
const samples = [
  'Chiến lược tăng trưởng bền vững cho thị trường Việt Nam trong giai đoạn mới',
  'A durable growth strategy for Vietnam through the digital transition',
  'AVATAR Yo-yo WAVE To. 1234567890 (Q4) 30% — “quoted” Đà Nẵng, Huế & Cần Thơ',
];
const faces = EMBEDDED_FONTS.map((f) => [[f.latin, LATIN_RANGE], [f.vietnamese, VIETNAMESE_RANGE]].map(([d, r]) => `@font-face{font-family:"${f.family}";font-weight:${f.weight};src:url(data:font/woff2;base64,${d}) format("woff2");unicode-range:${r}}`).join('')).join('');
await page.setContent(`<style>${faces}</style>`);
const widths = [];
for (const font of EMBEDDED_FONTS) {
  for (const weight of [400, 700]) {
    for (const text of samples) {
      const actual = await page.evaluate(async ({ family, weight, text }) => {
        await document.fonts.load(`${weight} 100px "${family}"`, text);
        const context = document.createElement('canvas').getContext('2d');
        context.font = `${weight} 100px "${family}"`;
        return context.measureText(text).width;
      }, { family: font.family, weight, text });
      const estimate = createMeasurer({ family: font.name, measured: true }, weight).width(text, 100);
      widths.push({ family: font.name, weight, errorPercent: Math.round((estimate / actual - 1) * 1000) / 10 });
    }
  }
}
await browser.close();
const errors = widths.map((w) => w.errorPercent);
const summary = {
  networkRequests: requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:')).length,
  paragraphsCompared: comparisons.length,
  paragraphsWithSameLineBreaks: comparisons.filter((c) => c.same).length,
  differences: comparisons.filter((c) => !c.same),
  widthErrorPercent: { min: Math.min(...errors), max: Math.max(...errors), samples: errors.length, narrowest: widths.filter((w) => w.errorPercent < 0) },
};
writeFileSync(new URL('./results/chromium.json', import.meta.url), `${JSON.stringify(summary, null, 1)}\n`);
console.log(JSON.stringify(summary, null, 1));
