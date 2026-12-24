/** `node bench.mjs` after `node build.mjs src/bench.js`: each case runs in a fresh browser. */
import { readdirSync, writeFileSync } from 'node:fs';
import { open, within } from './serve.mjs';

const ENGINES = ['openpencil:webgl', 'openpencil:software', 'canvaskit:webgl', 'canvaskit:software', 'svg'];
const SIZES = [100, 1000, 5000, 20000];
// The raw CanvasKit case draws text with the same Inter file the SDK ships.
const font = readdirSync('out').find((f) => /^InterVariable-(?!Italic).*\.ttf$/.test(f));
if (!font) throw new Error('no Inter font in out/; run `node build.mjs src/bench.js` first');
const rows = [];
let chromium = '';
for (const engine of ENGINES) {
  for (const n of SIZES) {
    const { browser, page, logs } = await open('bench.js');
    chromium = browser.version();
    let row;
    try {
      await page.waitForFunction(() => typeof window.bench === 'function');
      row = await within(90_000, page.evaluate(([e, size, f]) => window.bench(e, size, f), [engine, n, font]));
    } catch (error) {
      row = { error: String(error).split('\n')[0].slice(0, 200), log: logs.slice(-3) };
    }
    await browser.close();
    rows.push({ engine, layers: n, ...row });
    console.log(JSON.stringify(rows.at(-1)));
  }
}
const profile = { chromium, gpu: 'none (SwiftShader software GL)', viewport: '1440x900', frames: 5 };
writeFileSync('results/render-bench.json', `${JSON.stringify({ profile, rows }, null, 2)}\n`);
