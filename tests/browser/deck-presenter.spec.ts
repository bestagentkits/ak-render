import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { compileDeck } from '../../src/deck/html/compile.js';
import { compilePresenterDeck } from '../../src/deck/presenter/compile-presenter.js';
import { PRIVATE_SENTINELS, rehearsalDeck } from '../helpers/presenter-deck.js';

const deck = rehearsalDeck();
const { html } = compilePresenterDeck(deck);
const keynote = compilePresenterDeck(readFileSync('fixtures/decks/keynote-en.yaml', 'utf8')).html;

const long = rehearsalDeck();
for (const slide of long.slides) slide.notes = 'A line to say.\n'.repeat(80);
const longNotes = compilePresenterDeck(long).html;

test.use({ viewport: { width: 1440, height: 810 } });

/** The presenter file opened from disk; every page is watched for errors and requests. */
async function open(page: Page, context: BrowserContext, file = html): Promise<string[]> {
  const path = test.info().outputPath('presenter.html');
  writeFileSync(path, file);
  const problems: string[] = [];
  const watch = (each: Page) => {
    each.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    each.on('pageerror', (e) => problems.push(e.message));
    each.on('request', (r) => {
      if (!/^(file|data|blob|about):/.test(r.url())) problems.push(`request ${r.url()}`);
    });
  };
  watch(page);
  context.on('page', watch);
  await page.goto(pathToFileURL(path).href);
  await expect(page.locator('html.apv-ready')).toBeAttached();
  return problems;
}

async function audienceOf(page: Page): Promise<Page> {
  const popup = page.waitForEvent('popup');
  await page.keyboard.press('w');
  const audience = await popup;
  await connected(page);
  return audience;
}

const connected = (page: Page) =>
  expect(page.locator('[data-apv-status]')).toContainText('Audience window connected');
const count = (page: Page) => page.locator('[data-apv-count]');
const shown = (audience: Page) => audience.locator('.ak-slide.is-current');
const at = (audience: Page, id: string) =>
  expect(shown(audience)).toHaveAttribute('data-ak-slide', id);
const preview = (page: Page, which: 'Current' | 'Next') =>
  page.frameLocator(`iframe[title="${which} slide"]`).locator('.ak-slide.is-current');

async function noPrivateText(audience: Page): Promise<void> {
  const all = await audience.content();
  for (const sentinel of PRIVATE_SENTINELS) expect(all).not.toContain(sentinel);
}

test.describe('deck presenter', () => {
  test('shows notes and what comes next, and moves the audience window with it', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    await expect(page.locator('[data-apv-notes]')).toContainText('SENTINEL-NOTES-ONE');
    await expect(page.locator('[data-apv-cue]')).toHaveText('Slide 2: Three things');
    await expect(page.locator('[data-apv-remaining]')).toHaveText('3:00');
    const audience = await audienceOf(page);
    await at(audience, 'intro');
    await page.keyboard.press('ArrowRight');
    await at(audience, 'steps');
    await expect(page.locator('[data-apv-cue]')).toContainText('Reveal 1 of 2: Ship');
    await expect(preview(page, 'Next')).toHaveAttribute('data-ak-step', '1');
    await page.keyboard.press('PageDown');
    await expect(shown(audience)).toHaveAttribute('data-ak-step', '1');
    await expect(preview(page, 'Current')).toHaveAttribute('data-ak-step', '1');
    // Driven from the audience window, as a clicker focused there would.
    await audience.keyboard.press('ArrowRight');
    await audience.keyboard.press('ArrowRight');
    await at(audience, 'close');
    await expect(count(page)).toHaveText('3 / 3');
    await expect(page.locator('[data-apv-cue]')).toHaveText('End of the deck');
    await page.getByRole('button', { name: '1 Where we are' }).click();
    await at(audience, 'intro');
    await page.keyboard.press('3');
    await page.keyboard.press('Enter');
    await at(audience, 'close');
    await noPrivateText(audience);
    expect(problems).toEqual([]);
  });

  test('keeps a black screen and ink on the audience window, and clears them', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await page.keyboard.press('b');
    await expect(audience.locator('.ak-veil')).toBeVisible();
    await audience.keyboard.press('x');
    await expect(audience.locator('.ak-veil')).toBeHidden();
    await expect(page.locator('[data-apv="blackout"]')).toHaveAttribute('aria-pressed', 'false');

    const box = await page.locator('.apv-ink').boundingBox();
    if (box === null) throw new Error('no drawing surface');
    const move = (x: number, y: number) =>
      page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 4 });
    await page.keyboard.press('l');
    await move(0.5, 0.5);
    const dot = audience.locator('#ak-presenter-ink circle').last();
    await expect(dot).toHaveAttribute('cx', '640');
    await expect(dot).toHaveAttribute('cy', '360');
    await page.keyboard.press('d');
    await move(0.25, 0.25);
    await page.mouse.down();
    await move(0.75, 0.25);
    await page.mouse.up();
    await expect(audience.locator('#ak-presenter-ink polyline')).toHaveCount(1);
    await expect(page.locator('.apv-ink polyline')).toHaveCount(1);
    await page.keyboard.press('c');
    await expect(audience.locator('#ak-presenter-ink > *')).toHaveCount(0);
    await move(0.25, 0.75);
    await page.mouse.down();
    await move(0.5, 0.75);
    await page.mouse.up();
    await expect(audience.locator('#ak-presenter-ink polyline')).toHaveCount(1);
    await page.keyboard.press('ArrowRight');
    await expect(audience.locator('#ak-presenter-ink > *')).toHaveCount(0);
    await expect(page.locator('.apv-ink > *')).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test('times each slide, pauses, resets and writes a file only when asked', async ({
    page,
    context,
  }) => {
    await page.clock.install();
    // Start with a paused clock so downloads and assertions take no rehearsal time.
    await page.clock.pauseAt(Date.now() + 60_000);
    const problems = await open(page, context);
    const elapsed = page.locator('[data-apv-elapsed]');
    const slideTime = page.locator('[data-apv-slide-time]');
    const downloads: string[] = [];
    page.on('download', (d) => downloads.push(d.suggestedFilename()));
    await page.keyboard.press('k');
    await page.clock.runFor(29_800);
    await expect(elapsed).toHaveText('0:29');
    await expect(page.locator('[data-apv-remaining]')).toHaveText('2:31');
    await page.clock.runFor(200);
    await expect(elapsed).toHaveText('0:30');
    await expect(slideTime).toHaveText('0:30 / 1:00 · Opening');
    await expect(page.locator('[data-apv-remaining]')).toHaveText('2:30');
    await page.clock.runFor(40_000);
    await expect(elapsed).toHaveText('1:10');
    await expect(slideTime).toHaveText('1:10 / 1:00 · Opening');
    await expect(page.locator('[data-apv-warnings]')).toContainText('over its time');
    await page.keyboard.press('ArrowRight');
    await page.clock.runFor(30_000);
    await page.keyboard.press('k');
    await page.clock.runFor(50_000);
    await expect(elapsed).toHaveText('1:40');
    await expect(slideTime).toHaveText('0:30 / 1:30 · Plan');
    await expect(page.locator('[data-apv-remaining]')).toHaveText('1:20');
    // Nothing but the position is kept unless the file is asked for.
    const stored = await page.evaluate(() => ({ ...localStorage }));
    const mine = Object.entries(stored).filter(([key]) => key.startsWith('ak-presenter:'));
    expect(mine.map(([, value]) => JSON.parse(value))).toEqual([{ id: 'steps', step: 0 }]);
    expect(downloads).toEqual([]);
    const download = page.waitForEvent('download');
    await page.keyboard.press('v');
    const file = await (await download).path();
    const text = readFileSync(file, 'utf8');
    for (const sentinel of PRIVATE_SENTINELS) expect(text).not.toContain(sentinel);
    const record = JSON.parse(text);
    expect(record).toMatchObject({ kind: 'ak-deck-rehearsal', version: 1, talkSeconds: 180 });
    expect(record.elapsedSeconds).toBeCloseTo(100, 0);
    expect(record.slides.map((s: { id: string }) => s.id)).toEqual(['intro', 'steps', 'close']);
    expect(record.slides[0].seconds).toBeCloseTo(70, 0);
    expect(record.slides[1].seconds).toBeCloseTo(30, 0);
    await page.keyboard.press('r');
    await expect(elapsed).toHaveText('0:00');
    await expect(slideTime).toHaveText('0:00 / 1:30 · Plan');
    await expect(count(page)).toHaveText('2 / 3');
    await page.locator('#apv-length').fill('10');
    await expect(page.locator('[data-apv-remaining]')).toHaveText('10:00');
    expect(problems).toEqual([]);
  });

  test('keeps its place through a closed, reloaded and reconnected window', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    let audience = await audienceOf(page);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await at(audience, 'steps');

    await audience.close();
    await expect(page.locator('[data-apv-warnings]')).toContainText('audience window was closed');
    await expect(count(page)).toHaveText('2 / 3');
    audience = await audienceOf(page);
    await at(audience, 'steps');
    await expect(shown(audience)).toHaveAttribute('data-ak-step', '1');

    await audience.reload();
    await at(audience, 'steps');
    await expect(shown(audience)).toHaveAttribute('data-ak-step', '1');
    await noPrivateText(audience);

    // The window stays on its screen while the presenter is reloaded.
    await page.reload();
    await expect(page.locator('html.apv-ready')).toBeAttached();
    await expect(count(page)).toHaveText('2 / 3');
    const pages = context.pages().length;
    await page.keyboard.press('w');
    await connected(page);
    expect(context.pages().length).toBe(pages);
    await page.keyboard.press('ArrowRight');
    await expect(shown(audience)).toHaveAttribute('data-ak-step', '2');

    // Its old address went with the old presenter; the new one gives it another.
    await audience.reload().catch(() => {});
    await at(audience, 'steps');
    await expect(shown(audience)).toHaveAttribute('data-ak-step', '2');

    // With the presenter gone, the audience window is still a whole player.
    await page.close();
    await audience.keyboard.press('ArrowRight');
    await at(audience, 'close');
    await audience.keyboard.press('ArrowLeft');
    await at(audience, 'steps');
    expect(problems).toEqual([]);
  });

  test('falls back to one screen when the window is blocked, and follows display changes', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    await page.keyboard.press('ArrowRight');
    await page.evaluate(() => {
      window.open = () => null;
    });
    await page.keyboard.press('w');
    await expect(page.locator('[data-apv-warnings]')).toContainText('blocked');
    await expect(page.locator('[data-apv-status]')).toContainText('press S');
    await expect(count(page)).toHaveText('2 / 3');
    await page.keyboard.press('s');
    await expect(page.locator('[data-apv-notes]')).toBeHidden();
    await expect(page.locator('.apv-top')).toBeHidden();
    const slide = page.locator('[data-apv-screen="current"]');
    const fills = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      const wide = Math.min(width, (height * 16) / 9);
      await expect.poll(async () => (await slide.boundingBox())?.width).toBeCloseTo(wide, 0);
      await expect
        .poll(async () => (await slide.locator('iframe').boundingBox())?.width)
        .toBeCloseTo(wide, 0);
    };
    await fills(1920, 1080);
    await fills(1024, 768);
    await page.keyboard.press('ArrowRight');
    await expect(preview(page, 'Current')).toHaveAttribute('data-ak-step', '1');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-apv-notes]')).toBeVisible();
    await expect(count(page)).toHaveText('2 / 3');
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(page.locator('[data-apv-notes]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      700,
    );
    expect(problems).toEqual([]);
  });

  test('plays in an audience window of another size, unchanged from the published deck', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context, keynote);
    const audience = await audienceOf(page);
    await audience.setViewportSize({ width: 1920, height: 1080 });
    await page.keyboard.press('5');
    await page.keyboard.press('Enter');
    await at(audience, 'chart');
    await audience.setViewportSize({ width: 800, height: 600 });
    await at(audience, 'chart');
    await audience.setViewportSize({ width: 1280, height: 720 });
    await audience.screenshot({
      path: test.info().outputPath('audience.png'),
      animations: 'disabled',
    });
    await page.screenshot({ path: test.info().outputPath('presenter.png') });
    expect(problems).toEqual([]);
  });

  test('takes the audience position when a reloaded presenter finds its window again', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await page.keyboard.press('ArrowRight');
    await at(audience, 'steps');
    await page.reload();
    await expect(page.locator('html.apv-ready')).toBeAttached();
    // The talk goes on from the audience window while the presenter is away from it.
    for (const _ of [1, 2, 3]) await audience.keyboard.press('ArrowRight');
    await at(audience, 'close');
    await audience.keyboard.press('b');
    await page.keyboard.press('w');
    await connected(page);
    await expect(count(page)).toHaveText('3 / 3');
    await at(audience, 'close');
    await expect(audience.locator('.ak-veil')).toBeVisible();
    await expect(page.locator('[data-apv="blackout"]')).toHaveAttribute('aria-pressed', 'true');
    expect(problems).toEqual([]);
  });

  test('comes back to one position when a move from the audience window is lost', async ({
    page,
    context,
  }) => {
    // Listening before the presenter does, so a report can be kept from it.
    await page.addInitScript(() => {
      window.addEventListener('message', (event) => {
        if (event.data?.type !== 'moved') return;
        event.stopImmediatePropagation();
        Object.assign(window, { dropped: true });
      });
    });
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    // What two opposite moves in the same instant do: the presenter never hears of one.
    await audience.keyboard.press('ArrowRight');
    await page.waitForFunction(() => 'dropped' in window);
    await at(audience, 'intro');
    await expect(count(page)).toHaveText('1 / 3');
    expect(problems).toEqual([]);
  });

  test('opens a link from the audience window apart from the deck', async ({ page, context }) => {
    const linked = rehearsalDeck();
    linked.slides[0]?.objects?.push({
      id: 'link',
      type: 'text',
      text: [{ text: 'Read more', href: 'https://outside.invalid/page' }],
      frame: { x: 80, y: 400, w: 500, h: 80 },
    });
    await context.route('https://outside.invalid/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Outside</title>Outside' }),
    );
    const problems = await open(page, context, compilePresenterDeck(linked).html);
    const audience = await audienceOf(page);
    const opened = context.waitForEvent('page');
    await audience.getByRole('link', { name: 'Read more' }).click();
    const outside = await opened;
    await outside.waitForLoadState();
    expect(await outside.evaluate(() => window.opener)).toBeNull();
    // Longer than the presenter waits before it gives a silent window its address again.
    await page.waitForTimeout(5_500);
    expect(outside.url()).toBe('https://outside.invalid/page');
    await page.keyboard.press('ArrowRight');
    await at(audience, 'steps');
    expect(problems.filter((each) => !each.includes('outside.invalid'))).toEqual([]);
  });

  test('advances only on the primary button and keeps the clicker working from the length field', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    await page.locator('.apv-ink').click({ button: 'right' });
    await page.locator('.apv-ink').click({ button: 'middle' });
    await expect(count(page)).toHaveText('1 / 3');
    await page.locator('#apv-length').focus();
    await page.keyboard.press('PageDown');
    await expect(count(page)).toHaveText('2 / 3');
    await page.keyboard.press('PageUp');
    await expect(count(page)).toHaveText('1 / 3');
    await expect(page.locator('#apv-length')).toHaveValue('3');
    expect(problems).toEqual([]);
  });

  test('times a slide with any id and gives no talk length from a partly timed deck', async ({
    page,
    context,
  }) => {
    const partly = rehearsalDeck();
    const first = partly.slides[0];
    if (first) first.id = 'constructor';
    delete partly.slides[3]?.duration;
    await page.clock.install();
    const problems = await open(page, context, compilePresenterDeck(partly).html);
    await expect(page.locator('[data-apv-remaining]')).toHaveText('–');
    await expect(page.locator('#apv-length')).toHaveValue('');
    await page.keyboard.press('k');
    await page.clock.runFor(5_000);
    await expect(page.locator('[data-apv-slide-time]')).toHaveText('0:05 / 1:00 · Opening');
    expect(problems).toEqual([]);
  });

  test('announces a warning once while its figure keeps counting', async ({ page, context }) => {
    await page.clock.install();
    const problems = await open(page, context);
    await page.keyboard.press('k');
    await page.clock.runFor(200_000);
    await expect(page.locator('[data-apv-warnings]')).toContainText('Over time by 0:20');
    await page.evaluate(() => {
      const heard: string[] = [];
      Object.assign(window, { heard });
      for (const region of document.querySelectorAll('[aria-live], [role="status"]')) {
        new MutationObserver(() => heard.push(region.textContent ?? '')).observe(region, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      }
    });
    await page.clock.runFor(10_000);
    await expect(page.locator('[data-apv-warnings]')).toContainText('Over time by 0:30');
    expect(await page.evaluate(() => (window as unknown as { heard: string[] }).heard)).toEqual([]);
    expect(problems).toEqual([]);
  });

  test('brings cleared timing back until a new run starts', async ({ page, context }) => {
    await page.clock.install();
    const problems = await open(page, context);
    const elapsed = page.locator('[data-apv-elapsed]');
    await page.keyboard.press('k');
    await page.clock.runFor(70_000);
    await page.keyboard.press('r');
    await expect(elapsed).toHaveText('0:00');
    await expect(page.locator('[data-apv-status]')).toContainText('Press R again');
    await page.keyboard.press('r');
    await expect(elapsed).toHaveText('1:10');
    await expect(page.locator('[data-apv-slide-time]')).toHaveText('1:10 / 1:00 · Opening');
    await page.keyboard.press('r');
    await page.keyboard.press('k');
    await page.clock.runFor(5_000);
    await page.keyboard.press('r');
    await page.keyboard.press('r');
    await expect(elapsed).toHaveText('0:05');
    expect(problems).toEqual([]);
  });

  test('scrolls focused notes with the arrows and still obeys the clicker', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context, longNotes);
    const notes = page.locator('[data-apv-notes]');
    await notes.focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => notes.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
    await expect(count(page)).toHaveText('1 / 3');
    await page.keyboard.press('PageDown');
    await expect(count(page)).toHaveText('2 / 3');
    expect(problems).toEqual([]);
  });

  for (const [width, height] of [
    [768, 1024],
    [390, 844],
  ] as const) {
    test(`shows several lines of notes at ${width} px wide`, async ({ page, context }) => {
      await page.setViewportSize({ width, height });
      const problems = await open(page, context, longNotes);
      const lines = await page
        .locator('[data-apv-notes]')
        .evaluate((e) => e.clientHeight / Number.parseFloat(getComputedStyle(e).lineHeight));
      expect(lines).toBeGreaterThanOrEqual(8);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      expect(problems).toEqual([]);
    });
  }

  test('shows the previews in the theme the audience window chose', async ({ page, context }) => {
    const problems = await open(page, context);
    let audience = await audienceOf(page);
    const themed = (which: 'Current' | 'Next') =>
      page.frameLocator(`iframe[title="${which} slide"]`).locator('html');
    await audience.keyboard.press('t');
    const chosen = await audience.locator('html').getAttribute('data-theme');
    if (chosen === null) throw new Error('no theme chosen');
    await expect(themed('Current')).toHaveAttribute('data-theme', chosen);
    await expect(themed('Next')).toHaveAttribute('data-theme', chosen);
    await audience.close();
    await expect(page.locator('[data-apv-warnings]')).toContainText('closed');
    audience = await audienceOf(page);
    await expect(themed('Current')).not.toHaveAttribute('data-theme', /./);
    expect(problems).toEqual([]);
  });

  /** Black screen on, and a stroke on the current slide. */
  async function inkAndBlack(page: Page, audience: Page): Promise<void> {
    await page.keyboard.press('b');
    await expect(audience.locator('.ak-veil')).toBeVisible();
    await page.keyboard.press('d');
    const box = await page.locator('.apv-ink').boundingBox();
    if (box === null) throw new Error('no drawing surface');
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.25, { steps: 4 });
    await page.mouse.up();
    await expect(audience.locator('#ak-presenter-ink polyline')).toHaveCount(1);
  }

  test('takes its ink and black screen away when the presenter is closed', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await inkAndBlack(page, audience);
    await page.close();
    await expect(audience.locator('#ak-presenter-ink > *')).toHaveCount(0);
    await expect(audience.locator('.ak-veil')).toBeHidden();
    expect(problems).toEqual([]);
  });

  test('leaves a black screen set in the audience window when the presenter is closed', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await audience.keyboard.press('b');
    await expect(page.locator('[data-apv="blackout"]')).toHaveAttribute('aria-pressed', 'true');
    await page.close();
    // Longer than the window takes to notice that the presenter has gone.
    await audience.waitForTimeout(1_500);
    await expect(audience.locator('.ak-veil')).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('keeps a black screen set in the audience window before the presenter has caught up', async ({
    page,
    context,
  }) => {
    // A busy window takes a key before a message already on its way to it.
    await context.addInitScript(() => {
      const add = window.addEventListener.bind(window);
      window.addEventListener = ((type: string, listener: (event: unknown) => void) =>
        add(type, (event: Event) => {
          const { data, source } = event as MessageEvent;
          if (type === 'message' && data?.ak === 'presenter' && data.type === 'black') {
            setTimeout(() => listener({ data, source }), 1_000);
          } else listener(event);
        })) as typeof window.addEventListener;
    });
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await audience.keyboard.press('b');
    await expect(page.locator('[data-apv="blackout"]')).toHaveAttribute('aria-pressed', 'true');
    // Longer than the message was held.
    await audience.waitForTimeout(1_500);
    await expect(audience.locator('.ak-veil')).toBeVisible();
    await expect(page.locator('[data-apv="blackout"]')).toHaveAttribute('aria-pressed', 'true');
    expect(problems).toEqual([]);
  });

  test('takes its ink away but keeps the black screen when the presenter is reloaded', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await inkAndBlack(page, audience);
    await page.reload();
    await expect(page.locator('html.apv-ready')).toBeAttached();
    await expect(audience.locator('#ak-presenter-ink > *')).toHaveCount(0);
    await expect(audience.locator('.ak-veil')).toBeVisible();
    await page.keyboard.press('w');
    await connected(page);
    await expect(page.locator('[data-apv="blackout"]')).toHaveAttribute('aria-pressed', 'true');
    // It is still the presenter's black screen, and goes when the presenter does.
    await page.close();
    await expect(audience.locator('.ak-veil')).toBeHidden();
    expect(problems).toEqual([]);
  });

  test('leaves a busy window it finds again alone', async ({ page, context }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await page.reload();
    await expect(page.locator('html.apv-ready')).toBeAttached();
    await audience.evaluate(() => {
      Object.assign(window, { kept: true });
      setTimeout(() => {
        const until = Date.now() + 4_000;
        while (Date.now() < until);
      }, 0);
    });
    await page.waitForTimeout(200);
    await page.keyboard.press('w');
    await connected(page);
    expect(await audience.evaluate(() => 'kept' in window)).toBe(true);
    await page.keyboard.press('ArrowRight');
    await at(audience, 'steps');
    expect(problems).toEqual([]);
  });

  test('gives its address to a window it finds showing nothing it knows', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context);
    const audience = await audienceOf(page);
    await page.keyboard.press('ArrowRight');
    await page.reload();
    await expect(page.locator('html.apv-ready')).toBeAttached();
    // The old presenter's address went with it, so this leaves an error page.
    await audience.reload().catch(() => {});
    await page.keyboard.press('w');
    await expect(page.locator('[data-apv-status]')).toContainText('Audience window connected', {
      timeout: 15_000,
    });
    await at(audience, 'steps');
    expect(problems.filter((each) => !each.includes('ERR_FILE_NOT_FOUND'))).toEqual([]);
  });

  /** The rehearsal deck with a link to a file beside it, compiled for a presenter. */
  const linkedDeck = () => {
    const linked = rehearsalDeck();
    linked.slides[0]?.objects?.push({
      id: 'link',
      type: 'text',
      text: [{ text: 'Read more', href: 'beside.html' }],
      frame: { x: 80, y: 400, w: 500, h: 80 },
    });
    return compilePresenterDeck(linked).html;
  };

  async function refusesBesideFile(page: Page, context: BrowserContext): Promise<void> {
    const problems = await open(page, context, linkedDeck());
    const audience = await audienceOf(page);
    const pages = context.pages().length;
    await audience.getByRole('link', { name: 'Read more' }).click();
    await expect(page.locator('[data-apv-status]')).toContainText(
      'cannot open a file: beside.html',
    );
    expect(context.pages().length).toBe(pages);
    await at(audience, 'intro');
    expect(problems).toEqual([]);
  }

  test('keeps the presenter address out of the audience file before and after reload', async ({
    page,
    context,
  }) => {
    const problems = await open(page, context, linkedDeck());
    const audience = await audienceOf(page);
    for (const reload of [false, true]) {
      if (reload) await audience.reload();
      await at(audience, 'intro');
      const saved = await audience.content();
      expect(saved.includes(new URL('.', page.url()).href)).toBe(false);
      expect(saved.includes('presenter.html')).toBe(false);
      await noPrivateText(audience);
    }
    expect(problems).toEqual([]);
  });

  test('resolves a web link before a greeting without writing the base to HTML', async ({
    page,
    context,
  }) => {
    const address = 'https://talk.invalid/private-folder/presenter.html';
    const beside = new URL('beside.html', address).href;
    await context.route(address, (route) =>
      route.fulfill({ contentType: 'text/html', body: linkedDeck() }),
    );
    await context.route(beside, (route) =>
      route.fulfill({ contentType: 'text/html', body: 'Read more' }),
    );
    await context.addInitScript(() => {
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'hello') event.stopImmediatePropagation();
      });
    });
    await page.goto(address);
    await expect(page.locator('html.apv-ready')).toBeAttached();
    const audience = await audienceOf(page);
    expect((await audience.content()).includes('private-folder')).toBe(false);
    const opened = context.waitForEvent('page');
    await audience.getByRole('link', { name: 'Read more' }).click();
    const outside = await opened;
    await outside.waitForLoadState();
    expect(outside.url()).toBe(beside);
    expect(await outside.evaluate(() => window.opener)).toBeNull();
    await at(audience, 'intro');
  });

  test('says it cannot open a link to a file beside the deck', async ({ page, context }) => {
    await refusesBesideFile(page, context);
  });

  test('says so for a link clicked before the audience window is greeted', async ({
    page,
    context,
  }) => {
    // The window reports itself as soon as it loads; the greeting may come later.
    await context.addInitScript(() => {
      window.addEventListener('message', (event) => {
        if (event.data?.type === 'hello') event.stopImmediatePropagation();
      });
    });
    await refusesBesideFile(page, context);
  });

  test('asks before discarding time run since the timing file was written', async ({
    page,
    context,
  }) => {
    await page.clock.install();
    const problems = await open(page, context);
    const asks = () =>
      page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    const save = async () => {
      const download = page.waitForEvent('download');
      await page.keyboard.press('v');
      await download;
    };
    await page.keyboard.press('k');
    await page.clock.runFor(5_000);
    await save();
    await page.clock.runFor(5_000);
    expect(await asks()).toBe(true);
    await page.keyboard.press('k');
    await save();
    expect(await asks()).toBe(false);
    expect(problems).toEqual([]);
  });

  test('is a different file from the published deck, which carries nothing private', () => {
    const published = compileDeck(deck).html;
    for (const sentinel of PRIVATE_SENTINELS) expect(published).not.toContain(sentinel);
    expect(published).not.toContain('ak-presenter');
  });
});
