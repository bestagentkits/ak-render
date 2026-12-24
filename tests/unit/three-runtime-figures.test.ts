import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The runtime writes figures the English way, and `runtime-marks.ts` rewrites
 * chosen expressions for other languages. A call added here without a rewrite
 * would stay English on every page, so each one is listed.
 */
const RUNTIME = new URL('../../src/blocks/three/runtime/', import.meta.url);
const FORMATS = /\.(toFixed|toLocaleString|toPrecision|toExponential)\(|\bIntl\.|\\B\(\?=/;
/** Positions written into CSS are not figures a reader sees. */
const STYLE = /\.style\.\w+ = /;

const calls = readdirSync(RUNTIME)
  .filter((file) => file.endsWith('.js'))
  .sort()
  .flatMap((file) =>
    readFileSync(new URL(file, RUNTIME), 'utf8')
      .split(/\r?\n/)
      .filter((line) => FORMATS.test(line) && !STYLE.test(line))
      .map((line) => `${file}: ${line.trim()}`),
  );

describe('number formatting in the 3D runtime', () => {
  it('has a page-language rewrite decided for every call', () => {
    // A new entry needs a rewrite in runtime-marks.ts, unless no reader sees it.
    expect(calls).toMatchInlineSnapshot(`
      [
        "globe.js: small.textContent = \`\${Math.abs(lat[i]).toFixed(2)}° \${lat[i] >= 0 ? 'N' : 'S'}, \${Math.abs(lon[i]).toFixed(2)}° \${lon[i] >= 0 ? 'E' : 'W'}\`;",
        "point-cloud.js: const fmt = (n) => n.toLocaleString('en-US');",
        "point-cloud.js: const cutValue = (t) => \`\${(upCenter + t / s).toFixed(digits)}\${unitText}\`;",
        "scatter.js: status.textContent = \`\${brushed.size.toLocaleString('en-US')} of \${shown.toLocaleString(",
        "scatter.js: status.textContent = \`\${shown.toLocaleString('en-US')} \${label} points shown of \${(count - clipped.size).toLocaleString('en-US')} plotted.\`;",
        "shader.js: const shown = (value) => String(Number(value.toFixed(2)));",
        "table-fold.js: const grouped = (n) => String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',');",
      ]
    `);
  });
});
