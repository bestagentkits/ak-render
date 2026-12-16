// Measure and verify the editable copies built by build.mjs in headless
// Chromium from file://. Writes results/measurements.json.
// Usage: node build.mjs && node measure.mjs [--runs 5]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, platform, release, totalmem } from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { compile } from '@bestagentkits/render';
import { chromium } from 'playwright-core';

const RUNS = Number(process.argv[process.argv.indexOf('--runs') + 1]) || 5;
const OUT = new URL('./out/', import.meta.url);
const RESULTS = new URL('./results/', import.meta.url);
mkdirSync(RESULTS, { recursive: true });
const LIBS = ['blocknote', 'tiptap'];
const FIXTURES = { small: 'Đội ngũ đề xuất giữ nguyên ngân sách quý bốn.', large: 'Mục 1 ghi nhận kết quả của vùng số 1.' };
const TYPED = ' Da duyet ngay 12 thang 12, cho ky tiep theo.';

const fileUrl = (name) => new URL(name, OUT).href;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil((p / 100) * xs.length) - 1)];
const round = (x) => Math.round(x * 10) / 10;

/** Every leaf path whose value differs between two JSON values. */
function diffPaths(a, b, path = '', out = []) {
  if (isDeepStrictEqual(a, b)) return out;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) diffPaths(a[key], b[key], `${path}/${key}`, out);
    return out;
  }
  out.push(path);
  return out;
}

const INSTRUMENT = () => {
  window.__violations = [];
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__violations.push({
      directive: event.effectiveDirective,
      sample: event.sample,
      element: event.target?.nodeName ?? null,
      tag: event.target?.outerHTML?.slice(0, 80) ?? null,
    });
  });
};

async function openPage(browser, name, options = {}) {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const network = [];
  const errors = [];
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('file:') && !url.startsWith('data:') && !url.startsWith('blob:')) network.push(url);
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  if (options.javaScriptEnabled !== false) await page.addInitScript(INSTRUMENT);
  await page.goto(fileUrl(name));
  return { context, page, network, errors };
}

async function heap(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const get = (n) => metrics.find((m) => m.name === n)?.value ?? 0;
  return { jsHeapUsedMB: round(get('JSHeapUsedSize') / 2 ** 20), nodes: get('Nodes') };
}

/** Put the caret at the end of the editor text node that contains `text`. */
async function caretAfter(page, text) {
  await page.evaluate((needle) => {
    const root = window.akEdit.root.querySelector('.ProseMirror') ?? window.akEdit.root;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const at = node.data.indexOf(needle);
      if (at === -1) continue;
      root.focus();
      const range = document.createRange();
      range.setStart(node, at + needle.length);
      range.collapse(true);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`text not found: ${needle}`);
  }, text);
  await page.waitForTimeout(50);
}

async function typingLatency(page, text) {
  await page.evaluate(() => {
    window.__lat = [];
    let t0 = 0;
    document.addEventListener('keydown', () => (t0 = performance.now()), true);
    window.akEdit.onChange(() => {
      const start = t0;
      requestAnimationFrame(() => window.__lat.push(performance.now() - start));
    });
  });
  for (const ch of text) {
    await page.keyboard.press(ch === ' ' ? 'Space' : ch);
    await page.waitForTimeout(20);
  }
  await page.waitForTimeout(100);
  return page.evaluate(() => window.__lat);
}

const results = {
  environment: {
    date: new Date().toISOString().slice(0, 10),
    os: `${platform()} ${release()}`,
    cpu: `${cpus()[0]?.model} × ${cpus().length}`,
    memoryGB: Math.round(totalmem() / 2 ** 30),
    node: process.version,
    runs: RUNS,
    note: 'Shared 4-core container, other jobs running; headless Chromium, software rendering.',
  },
  bundles: JSON.parse(readFileSync(new URL('bundle-sizes.json', OUT), 'utf8')),
  performance: {},
  raw: {},
  checks: {},
};

const browser = await chromium.launch();
results.environment.chromium = browser.version();

for (const fixture of Object.keys(FIXTURES)) {
  // Baseline: the plain static page with no editor.
  const loads = [];
  const heaps = [];
  for (let run = 0; run < RUNS; run += 1) {
    const { context, page } = await openPage(browser, `${fixture}.static.html`);
    loads.push(await page.evaluate(() => performance.getEntriesByType('navigation')[0].loadEventEnd));
    heaps.push((await heap(page)).jsHeapUsedMB);
    await context.close();
  }
  results.raw[`static-${fixture}`] = { loadMs: loads.map(round), heapMB: heaps };
  results.performance[`static-${fixture}`] = { loadMs: round(median(loads)), heapMB: median(heaps) };

  for (const lib of LIBS) {
    const raw = { readyMs: [], mountMs: [], heapMB: [], heapAfterTypingMB: [], domNodes: [], keyLatencyMs: [] };
    for (let run = 0; run < RUNS; run += 1) {
      const { context, page, network, errors } = await openPage(browser, `${lib}-${fixture}.editable.html`);
      await page.waitForSelector('[data-ak-edit-ready]', { timeout: 30_000 });
      const { readyAt, mountMs } = await page.evaluate(() => ({ readyAt: window.akEdit.readyAt, mountMs: window.akEdit.mountMs }));
      raw.readyMs.push(round(readyAt));
      raw.mountMs.push(round(mountMs));
      const before = await heap(page);
      raw.heapMB.push(before.jsHeapUsedMB);
      raw.domNodes.push(before.nodes);
      await caretAfter(page, FIXTURES[fixture]);
      raw.keyLatencyMs.push(...(await typingLatency(page, TYPED)).map(round));
      raw.heapAfterTypingMB.push((await heap(page)).jsHeapUsedMB);
      if (run === 0) {
        const typed = await page.evaluate(() => window.akEdit.serialize());
        results.checks[`${lib}-${fixture}-typing`] = {
          refusals: typed.refusals,
          changes: typed.changes.map((c) => c.path),
          appended: typed.changes[0]?.value.endsWith(TYPED.trim()) ?? false,
          network,
          errors,
          cspViolations: await page.evaluate(() => window.__violations),
        };
      }
      await context.close();
    }
    results.raw[`${lib}-${fixture}`] = raw;
    results.performance[`${lib}-${fixture}`] = {
      readyMs: median(raw.readyMs),
      mountMs: median(raw.mountMs),
      heapMB: median(raw.heapMB),
      heapAfterTypingMB: median(raw.heapAfterTypingMB),
      domNodes: median(raw.domNodes),
      keyLatencyMedianMs: median(raw.keyLatencyMs),
      keyLatencyP95Ms: pct(raw.keyLatencyMs, 95),
      keystrokes: raw.keyLatencyMs.length,
    };
    console.log(lib, fixture, JSON.stringify(results.performance[`${lib}-${fixture}`]));
  }
}

// Round trip: edit one sentence, export, recompile, reopen.
const original = JSON.parse(readFileSync(new URL('small.spec.json', OUT), 'utf8'));
const SENTENCE = 'Đội ngũ đề xuất giữ nguyên ngân sách quý bốn.';
const REPLACEMENT = 'Đội ngũ đề xuất tăng ngân sách quý bốn thêm 5%.';
for (const lib of LIBS) {
  const check = {};
  const { context, page, network, errors } = await openPage(browser, `${lib}-small.editable.html`);
  await page.waitForSelector('[data-ak-edit-ready]');
  await caretAfter(page, SENTENCE);
  for (let i = 0; i < SENTENCE.length; i += 1) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.insertText(REPLACEMENT);
  const editable = await page.evaluate(() => window.akEdit.exportEditable());
  const published = await page.evaluate(() => window.akEdit.exportPublished());
  check.refusals = editable.refusals ?? [];
  check.changedPaths = diffPaths(original, editable.spec);
  check.changes = published.changes;
  const nodeCompiled = compile(editable.spec);
  check.browserRecompileByteIdentical = published.html === nodeCompiled.html;
  const before = compile(original).ir.nodes;
  const after = nodeCompiled.ir.nodes;
  check.idsPreserved = isDeepStrictEqual(before.map((n) => n.id), after.map((n) => n.id));
  const changedNodes = after.filter((n, i) => !isDeepStrictEqual(n, before[i])).map((n) => n.id);
  check.changedIrNodes = changedNodes;
  const tabs = (spec) => spec.blocks.find((b) => b.id === 'chi-tiet');
  check.bindingsAndNestedSlotsPreserved = isDeepStrictEqual(tabs(original), tabs(editable.spec));
  check.editorPayloadInPublished = ['ak-edit', 'ProseMirror', 'blocknote', 'tiptap', 'bn-'].filter((m) => published.html.includes(m));
  check.editorPayloadInDefaultCompile = ['ak-edit', 'ProseMirror', 'blocknote', 'tiptap'].filter((m) => nodeCompiled.html.includes(m));
  writeFileSync(new URL(`rt-${lib}.editable.html`, OUT), editable.html);
  writeFileSync(new URL(`rt-${lib}.published.html`, OUT), published.html);
  check.networkDuringEdit = network;
  check.errors = errors;
  await context.close();

  // Reopen the saved editable copy and save again without edits.
  const reopened = await openPage(browser, `rt-${lib}.editable.html`);
  await reopened.page.waitForSelector('[data-ak-edit-ready]');
  const again = await reopened.page.evaluate(() => window.akEdit.serialize());
  check.reopenedSpecEqual = isDeepStrictEqual(again.spec, editable.spec);
  check.reopenedNoopChanges = again.changes.length;
  check.networkOnReopen = reopened.network;
  await reopened.context.close();

  // Read the saved copy with JavaScript off.
  const nojs = await openPage(browser, `rt-${lib}.editable.html`, { javaScriptEnabled: false });
  const reading = await nojs.page.evaluate(() => ({
    mainVisible: !!document.querySelector('main') && !document.querySelector('main').hidden,
    text: document.body.innerText,
    editorHost: !!document.querySelector('.ak-edit-host'),
  }));
  check.noJs = {
    mainVisible: reading.mainVisible,
    showsEdit: reading.text.includes(REPLACEMENT),
    showsOldSentence: reading.text.includes(SENTENCE),
    showsSpecJson: reading.text.includes('"blocks"'),
    editorHost: reading.editorHost,
  };
  await nojs.context.close();
  results.checks[`${lib}-roundtrip`] = check;
  console.log(lib, 'roundtrip', JSON.stringify(check).slice(0, 600));

  // Vietnamese IME: a preedit (composition) session, as macOS and IBus Telex
  // produce, and a backspace-and-replace session, as Unikey and EVKey produce.
  const ime = await openPage(browser, `${lib}-small.editable.html`);
  await ime.page.waitForSelector('[data-ak-edit-ready]');
  await caretAfter(ime.page, SENTENCE);
  const cdp = await ime.page.context().newCDPSession(ime.page);
  await cdp.send('Input.insertText', { text: ' ' });
  for (const step of ['V', 'Vi', 'Vie', 'Viê', 'Viêt', 'Việt']) {
    await cdp.send('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length });
  }
  await cdp.send('Input.insertText', { text: 'Việt' });
  await cdp.send('Input.insertText', { text: ' ' });
  for (const step of ['N', 'Na', 'Nam']) {
    await cdp.send('Input.imeSetComposition', { text: step, selectionStart: step.length, selectionEnd: step.length });
  }
  await cdp.send('Input.insertText', { text: 'Nam' });
  await cdp.send('Input.insertText', { text: ' ' });
  for (const ch of ['đ', 'u']) await cdp.send('Input.insertText', { text: ch });
  await ime.page.keyboard.press('Backspace');
  await cdp.send('Input.insertText', { text: 'ư' });
  for (const ch of ['o', 'n', 'g']) await cdp.send('Input.insertText', { text: ch });
  for (let i = 0; i < 3; i += 1) await ime.page.keyboard.press('Backspace');
  await cdp.send('Input.insertText', { text: 'ờng' });
  await ime.page.waitForTimeout(100);
  const imeResult = await ime.page.evaluate(() => window.akEdit.serialize());
  const value = imeResult.changes[0]?.value ?? '';
  results.checks[`${lib}-ime`] = {
    value: value.slice(-30),
    expectedSuffix: `${SENTENCE} Việt Nam đường`,
    ok: value.endsWith(`${SENTENCE} Việt Nam đường`),
    nfc: value === value.normalize('NFC'),
    refusals: imeResult.refusals,
    network: ime.network,
  };
  console.log(lib, 'ime', JSON.stringify(results.checks[`${lib}-ime`]));
  await ime.context.close();

  // Inline marks: a paragraph with **strong** and code spans (one inside the
  // other) shows them as marks and survives an edit next to them byte for byte.
  const RICH_BEFORE = original.blocks[1].blocks[1].text;
  const marks = await openPage(browser, `${lib}-small.editable.html`);
  await marks.page.waitForSelector('[data-ak-edit-ready]');
  const untouched = await marks.page.evaluate(() => window.akEdit.serialize());
  const shown = await marks.page.evaluate(() => ({
    strong: [...window.akEdit.root.querySelectorAll('strong')].map((node) => node.textContent),
    code: [...window.akEdit.root.querySelectorAll('code')].map((node) => node.textContent),
  }));
  await caretAfter(marks.page, 'từ tháng mười');
  await marks.page.keyboard.insertText(' một');
  const marked = await marks.page.evaluate(() => window.akEdit.serialize());
  results.checks[`${lib}-inline-marks`] = {
    shown,
    untouchedChanges: untouched.changes.length,
    untouchedRefusals: untouched.refusals,
    refusals: marked.refusals,
    changes: marked.changes.map((c) => c.path),
    byteExact:
      marked.changes.length === 1 &&
      marked.changes[0].value === RICH_BEFORE.replace('từ tháng mười.', 'từ tháng mười một.'),
    compiledMarks: marked.refusals.length === 0 && compile(marked.spec).html.includes('<strong><code>edge</code> mới</strong>'),
    network: marks.network,
    errors: marks.errors,
  };
  console.log(lib, 'inline-marks', JSON.stringify(results.checks[`${lib}-inline-marks`]));
  await marks.context.close();

  // A structural edit the spike does not support must be refused, not lost.
  const st = await openPage(browser, `${lib}-small.editable.html`);
  await st.page.waitForSelector('[data-ak-edit-ready]');
  await caretAfter(st.page, SENTENCE);
  await st.page.keyboard.press('Enter');
  await st.page.keyboard.insertText('Đoạn mới');
  const split = await st.page.evaluate(() => window.akEdit.exportPublished());
  results.checks[`${lib}-structural-edit`] = { refusals: split.refusals ?? [], published: typeof split.html === 'string' };
  await st.context.close();
}

await browser.close();
writeFileSync(new URL('measurements.json', RESULTS), `${JSON.stringify(results, null, 2)}\n`);
console.log('wrote results/measurements.json');
