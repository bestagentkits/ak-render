/**
 * The rest of the deck matrix: the other language and viewports, the PDF text,
 * a LibreOffice smoke open and the measurements. It runs in the scheduled
 * workflow and through `pnpm deck:matrix`, not on pull requests.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { repairDeck, validateDeck } from '../../src/deck/index.js';
import {
  append,
  blocked,
  check,
  checkEditedReopen,
  checkHtmlPrivacy,
  checkKeyboard,
  checkOutput,
  checkPageCount,
  checkPdfPrivacy,
  checkPlayback,
  checkPptx,
  checkPrintEdited,
  checkReducedMotion,
  checkStatic,
  compile,
  exportPptx,
  features,
  hasTool,
  type Lang,
  load,
  needs,
  open,
  pdfPages,
  shown,
  source,
  type ViewportName,
} from './deck-matrix-support.js';

test.skip(
  !process.env.DECK_MATRIX_FULL,
  'the full matrix runs in the scheduled workflow: set DECK_MATRIX_FULL=1',
);
// The slowest test here, a 4K playback, took 56 s on a saturated four-core
// machine.
test.describe.configure({ timeout: 240_000 });

const PLAYBACK: [Lang, ViewportName][] = [
  ['en', '720p'],
  ['en', '1080p'],
  ['en', '4k'],
  ['en', 'mobile'],
  ['vi', '1080p'],
  ['vi', '4k'],
];
for (const [lang, viewport] of PLAYBACK) {
  test(`plays ${lang} offline without clipping at ${viewport}`, async ({ page }, info) => {
    await checkPlayback(page, lang, viewport, info);
  });
}

test('prints and publishes the other language privately', async ({ page }, info) => {
  await checkHtmlPrivacy('vi');
  await checkPageCount(page, 'en', info);
});

// The other language of each check the pull-request subset runs in one only.
test('is reachable by keyboard in Vietnamese', async ({ page }, info) => {
  await checkKeyboard(page, 'vi', info);
});

test('reads without script in English', async ({ page }, info) => {
  await checkStatic(page, 'en', info);
});

test('stops moving under reduced motion in Vietnamese', async ({ page }, info) => {
  await checkReducedMotion(page, 'vi', info);
});

test('keeps and prints both edits in Vietnamese', async ({ page }, info) => {
  await checkEditedReopen(page, 'vi', info);
  await checkPrintEdited(page, 'vi', info);
});

test('writes the files a person signs, the same bytes twice', async () => {
  await checkOutput();
});

for (const lang of ['en', 'vi'] as const) {
  test(`keeps private content out of the ${lang} PDF text`, async ({ page }, info) => {
    await checkPdfPrivacy(page, lang, info);
  });
}

test('exports the Vietnamese deck to PowerPoint', async ({ page }) => {
  await checkPptx('vi', page);
});

test('LibreOffice opens the export', async ({ browserName: _ }, info) => {
  needs('pptx', ['pptx.libreoffice-smoke']);
  if (!hasTool('soffice')) blocked(['pptx.libreoffice-smoke'], undefined, 'soffice is missing');
  await check('pptx.libreoffice-smoke', undefined, async () => {
    for (const lang of ['en', 'vi'] as const) {
      const file = info.outputPath(`${lang}.pptx`);
      writeFileSync(file, (await exportPptx(lang)).bytes);
      execFileSync(
        'soffice',
        [
          `-env:UserInstallation=${pathToFileURL(info.outputPath('profile')).href}`,
          '--headless',
          '--convert-to',
          'pdf',
          '--outdir',
          info.outputDir,
          file,
        ],
        { timeout: 120_000, stdio: 'pipe' },
      );
      const pdf = info.outputPath(`${lang}.pdf`);
      const pages = hasTool('pdfinfo')
        ? Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [pdf], { encoding: 'utf8' }))?.[1])
        : pdfPages(readFileSync(pdf));
      expect(pages).toBe(shown(source(lang)).slides.length);
    }
    const version = execFileSync('soffice', ['--version'], { encoding: 'utf8' }).trim();
    return `smoke only, ${version}: en and vi convert with one page per slide`;
  });
});

/** Repair one reproducible fault without changing the deck used for timing or export. */
function measureRepairPasses(): number {
  const fixture = load(source('vi'));
  const original = { ...fixture, slides: fixture.slides.filter((slide) => slide.id === 'agenda') };
  expect(original.slides).toHaveLength(1);
  const damaged = structuredClone(original);
  const body = damaged.slides[0]?.objects?.find((object) => object.id === 'agenda-body');
  if (body?.type !== 'text')
    throw new Error('The Vietnamese agenda needs its text object agenda-body');
  body.fontSize = 12;
  const rule = 'deck/font-size-below-minimum';
  expect(validateDeck(damaged, { strict: true }).diagnostics).toMatchObject([
    { nodeId: body.id, details: { rule } },
  ]);
  const result = repairDeck(damaged);
  expect(result.ok).toBe(true);
  expect(result.applied).toMatchObject([{ object: body.id, rule, change: 'fontSize removed' }]);
  expect(result.unresolved).toEqual([]);
  expect(result.deck).toStrictEqual(original);
  expect(result.passes).toBeGreaterThan(0);
  return result.passes;
}

test('records startup, input latency, heap, sizes and repair passes', async ({ page }, info) => {
  needs('player', ['perf.measured']);
  await check('perf.measured', undefined, async () => {
    const compiled = await compile(source('vi'));
    append('metrics.jsonl', { name: 'htmlBytes', value: compiled.bytes });
    if (features.pptx) {
      append('metrics.jsonl', { name: 'pptxBytes', value: (await exportPptx('vi')).bytes.length });
    }
    const { url } = await open(page, compiled.html, info);
    const startup: number[] = [];
    for (let run = 0; run < 5; run += 1) {
      await page.goto(url);
      startup.push(
        await page.evaluate(async () => {
          await (window as unknown as { akDeck: { ready: Promise<unknown> } }).akDeck.ready;
          return performance.now();
        }),
      );
    }
    const latency: number[] = [];
    await page.keyboard.press('Home');
    for (let press = 0; press < 20; press += 1) {
      await page.evaluate(() => {
        const w = window as unknown as { painted: Promise<number> };
        w.painted = new Promise((done) => {
          addEventListener(
            'keydown',
            (event) =>
              requestAnimationFrame(() =>
                setTimeout(() => done(performance.now() - event.timeStamp)),
              ),
            { once: true, capture: true },
          );
        });
      });
      await page.keyboard.press('ArrowRight');
      latency.push(
        await page.evaluate(() => (window as unknown as { painted: Promise<number> }).painted),
      );
    }
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const { metrics } = await session.send('Performance.getMetrics');
    const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
    const median = (values: number[]) =>
      Math.round([...values].sort((a, b) => a - b)[values.length >> 1] as number);
    expect(heap).toBeGreaterThan(0);
    append('metrics.jsonl', { name: 'startupMs', value: median(startup) });
    append('metrics.jsonl', { name: 'inputLatencyMs', value: median(latency) });
    append('metrics.jsonl', { name: 'heapBytes', value: heap });
    const passes = measureRepairPasses();
    append('metrics.jsonl', { name: 'repairPasses', value: passes });
    return `Headless Chromium measured the vi deck over 5 loads and 20 key presses with CDP heap sampling. Repair restored agenda-body from size 12 in ${passes} pass${passes === 1 ? '' : 'es'}.`;
  });
});
