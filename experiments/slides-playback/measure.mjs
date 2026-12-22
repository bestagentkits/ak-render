// Exercise both controllers in headless Chromium, from file:// and from a
// loopback server. Writes results/measurements.json.
// Usage: node build.mjs && node measure.mjs   (CHROMIUM=<path> to override)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../package.json', import.meta.url));
const { chromium } = require('@playwright/test');
const OUT = new URL('./out/', import.meta.url);
const RESULTS = new URL('./results/', import.meta.url);
mkdirSync(RESULTS, { recursive: true });

const server = createServer((request, response) => {
  const name = request.url.split(/[?#]/)[0].slice(1);
  const file = new URL(name, OUT);
  if (!/^[\w-]+\.html$/.test(name) || !existsSync(file)) return void response.writeHead(404).end();
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const bases = { file: OUT.href, localhost: `http://127.0.0.1:${server.address().port}/` };
const path = process.env.CHROMIUM ?? '/opt/pw-browsers/chromium';
const browser = await chromium.launch(existsSync(path) ? { executablePath: path } : {});

const current = {
  native: () => document.querySelector('section.is-current')?.id,
  reveal: () => window.Reveal.getCurrentSlide()?.id,
};
/** Ids of step objects the current slide shows. */
const shown = (kind) =>
  [...document.querySelectorAll(kind === 'native' ? 'section.is-current [data-step]:not([data-step="0"])' : 'section.present .fragment')]
    .filter((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    .map((e) => e.id);
const visibleSlides = () =>
  [...document.querySelectorAll('section')].filter((s) => s.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && s.getBoundingClientRect().height > 0).length;

async function open(url, options = {}, init) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...options });
  const log = { requests: [], errors: [] };
  context.on('request', (r) => log.requests.push(r.url()));
  context.on('weberror', (e) => log.errors.push(e.error().message));
  context.on('console', (m) => m.type() === 'error' && log.errors.push(m.text().slice(0, 200)));
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  await page.goto(url);
  return { context, page, log };
}
const ready = (page) => page.waitForFunction(() => window.__ready, null, { timeout: 5000 });
const press = async (page, key, times = 1) => {
  for (let i = 0; i < times; i += 1) await page.keyboard.press(key);
  await page.waitForTimeout(500); // past reveal's 200 ms fragment fade
};

async function exercise(kind, base) {
  const url = `${base}${kind}.html`;
  const out = {};
  const starts = [];
  for (let i = 0; i < 5; i += 1) {
    const { context, page } = await open(url);
    await ready(page);
    starts.push(Math.round(await page.evaluate(() => window.__ready)));
    await context.close();
  }
  out.readyMsMedian = starts.sort((a, b) => a - b)[2];

  const { context, page, log } = await open(url);
  await ready(page);
  const visited = [await page.evaluate(current[kind])];
  for (let i = 0; i < 12; i += 1) {
    await press(page, 'ArrowRight');
    const id = await page.evaluate(current[kind]);
    if (id !== visited.at(-1)) visited.push(id);
  }
  out.slideOrder = visited;
  out.stepsShownAtEnd = await page.evaluate(shown, kind);
  await press(page, 'ArrowLeft');
  out.stepsShownAfterBack = await page.evaluate(shown, kind);
  await press(page, 'PageDown');
  await page.reload();
  await ready(page);
  out.resumedOn = await page.evaluate(current[kind]);
  await page.screenshot({ path: new URL(`${kind}.jpg`, OUT).pathname, type: 'jpeg' });
  await page.emulateMedia({ media: 'print' });
  const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
  out.printPages = (pdf.match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
  if (kind === 'reveal') {
    // reveal.js has its own print layout behind a query flag.
    const own = await open(`${url}?print-pdf`);
    await own.page.waitForTimeout(1500);
    const bytes = (await own.page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
    out.printPagesWithPrintPdfQuery = (bytes.match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
    await own.context.close();
  }
  out.externalRequests = log.requests.filter((u) => !u.startsWith(base) && !u.startsWith('data:')).length;
  out.errors = [...new Set(log.errors)];
  await context.close();

  const reduced = await open(`${url}#plan`, { reducedMotion: 'reduce' });
  await ready(reduced.page);
  if (kind === 'reveal') await reduced.page.evaluate(() => window.Reveal.slide(3, 0, -1));
  await reduced.page.waitForTimeout(100);
  out.reducedMotionStepsShownOnArrival = (await reduced.page.evaluate(shown, kind)).length;
  await reduced.context.close();

  const noScript = await open(url, { javaScriptEnabled: false });
  out.noScriptReadableSlides = await noScript.page.evaluate(visibleSlides);
  await noScript.page.screenshot({ path: new URL(`${kind}-nojs.jpg`, OUT).pathname, type: 'jpeg' });
  await noScript.context.close();
  return out;
}

async function presenter(name, kind, base) {
  const { context, page, log } = await open(`${base}${name}.html`);
  await ready(page);
  const out = {};
  const popupPromise = context.waitForEvent('page', { timeout: 3000 }).catch(() => undefined);
  await press(page, 's');
  const popup = await popupPromise;
  out.popupOpened = popup !== undefined;
  if (popup) {
    await popup.waitForTimeout(1500);
    const text = async () => (await Promise.all(popup.frames().map((f) => f.evaluate(() => document.body?.innerText ?? '').catch(() => '')))).join('\n');
    out.notesShownInSecondWindow = (await text()).includes('Giữ phần mở đầu');
    await press(page, 'ArrowRight');
    await popup.waitForTimeout(400);
    out.secondWindowFollows = (await text()).includes('harbour pilot');
    if (kind === 'native') {
      await press(popup, 'ArrowRight');
      await page.waitForTimeout(300);
      out.firstWindowFollows = (await page.evaluate(current[kind])) === 'numbers';
    }
  }
  out.errors = [...new Set(log.errors)].slice(0, 4);
  await context.close();
  return out;
}

async function blockedPopup(name, base) {
  const { context, page } = await open(`${base}${name}.html`, {}, () => {
    window.open = () => null;
  });
  await ready(page);
  await press(page, 's');
  const out = await page.evaluate(() => ({ inlineNotes: document.body.innerText.includes('Giữ phần mở đầu') && !!document.querySelector('aside:not([hidden]):not(.notes)') }));
  await context.close();
  return out;
}

async function editSaveReopen(base) {
  const first = await open(`${base}native-editable.html`, { acceptDownloads: true });
  await ready(first.page);
  const ids = () => ({
    model: JSON.parse(document.getElementById('deck').textContent).slides.map((s) => [s.id, (s.objects ?? []).map((o) => o.id)]),
    dom: [...document.querySelectorAll('section, section .o')].map((e) => e.id),
  });
  const before = await first.page.evaluate(ids);
  await press(first.page, 'e');
  await first.page.keyboard.press('ControlOrMeta+A');
  await first.page.keyboard.type('Tiêu đề đã sửa');
  await first.page.evaluate(() => document.activeElement.blur());
  const download = first.page.waitForEvent('download');
  await first.page.click('[data-do="save"]');
  const saved = new URL('saved-copy.html', OUT).pathname;
  await (await download).saveAs(saved);
  await first.context.close();
  const second = await open(new URL('saved-copy.html', OUT).href);
  await ready(second.page);
  const after = await second.page.evaluate(ids);
  const result = {
    idsIdentical: JSON.stringify(before) === JSON.stringify(after),
    editKept: await second.page.evaluate(() => document.querySelector('#cover-title p').textContent === 'Tiêu đề đã sửa' && document.getElementById('deck').textContent.includes('Tiêu đề đã sửa')),
    notesKept: readFileSync(saved, 'utf8').includes('Giữ phần mở đầu'),
    savedCopyIsStaticBeforeScript: !/<html[^>]*class="[^"]*js/.test(readFileSync(saved, 'utf8')),
  };
  await second.context.close();
  return result;
}

const results = { browser: `Chromium ${browser.version()}`, controllers: {} };
for (const [origin, base] of Object.entries(bases)) {
  for (const kind of ['native', 'reveal']) {
    const notes = kind === 'native' ? 'native-editable' : 'reveal-notes';
    results.controllers[`${kind} ${origin}`] = {
      ...(await exercise(kind, base)),
      presenter: await presenter(notes, kind, base),
      ...(kind === 'reveal' ? { presenterWithoutCsp: await presenter('reveal-notes-nocsp', kind, base) } : {}),
      blockedPopup: await blockedPopup(notes, base),
    };
  }
  results[`editSaveReopen ${origin}`] = await editSaveReopen(base);
}
results.audienceFilesContainNotes = ['native.html', 'reveal.html'].filter((f) => readFileSync(new URL(f, OUT), 'utf8').includes('Giữ phần mở đầu'));
await browser.close();
server.close();
writeFileSync(new URL('measurements.json', RESULTS), `${JSON.stringify(results, null, 1)}\n`);
console.log(JSON.stringify(results));
