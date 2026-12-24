/** Runs the create, save, reopen, patch and undo scenario and records network, size and diffs. */
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { open, within } from './serve.mjs';

const { browser, page, requests, logs } = await open('scenario.js');
let result;
try {
  await page.waitForFunction(() => typeof window.runScenario === 'function');
  result = await within(60_000, page.evaluate(() => window.runScenario()));
} catch (error) {
  result = { error: String(error).slice(0, 1500) };
}
const version = browser.version();
await browser.close();
const loaded = requests.filter((r) => r.served);
const sum = (rows) => rows.reduce((a, r) => a + r.bytes, 0);
const report = {
  chromium: version,
  result,
  network: { refused: requests.filter((r) => !r.served).map((r) => r.url), loaded: loaded.map((r) => ({ url: r.url, bytes: r.bytes })) },
  loadedBytes: sum(loaded),
  loadedScriptGzipBytes: loaded.filter((r) => r.url.endsWith('.js')).reduce((a, r) => a + gzipSync(readFileSync(join('out', basename(r.url)))).length, 0),
  nodeBuiltinsReferenced: JSON.parse(readFileSync('out/node-builtins.json', 'utf8')),
  consoleMessages: [...new Set(logs)].slice(0, 20),
};
writeFileSync('results/scenario.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 1).slice(0, 7000));
