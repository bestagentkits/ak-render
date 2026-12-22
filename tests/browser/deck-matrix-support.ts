/**
 * The scenarios of the deck matrix, shared by the pull-request subset and the
 * scheduled full run. Each one records what it saw as a matrix row. A feature
 * that is not in the tree is recorded as blocked and its test is skipped with
 * the reason; it is never counted as a pass.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { stringify } from 'yaml';
// @ts-expect-error -- plain ESM script without type declarations
import { buildFixture, CANARIES, fixtureUrl } from '../../scripts/deck-matrix-fixtures.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import * as pptxReader from '../../scripts/deck-matrix-pptx.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { VIEWPORTS } from '../../scripts/deck-matrix-rules.mjs';
import { audienceDeck } from '../../src/deck/audience.js';
import {
  CHART_KINDS,
  type DeckDocument,
  type DeckObject,
  LAYOUTS,
  migrateDeck,
  OBJECT_TYPES,
  SHAPE_KINDS,
  updateObject,
  validateDeck,
} from '../../src/deck/index.js';
import { startNetworkAudit } from './network-audit.js';

export type Lang = 'en' | 'vi';
export type ViewportName = '720p' | '1080p' | '4k' | 'mobile';

const secrets = Object.values(CANARIES as Record<string, string>);

export const features = {
  player: existsSync('src/deck/html/compile.ts'),
  pptx: existsSync('src/deck/pptx/index.ts'),
};

export function append(file: string, value: unknown): void {
  const dir = process.env.DECK_MATRIX_ROWS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, file), `${JSON.stringify(value)}\n`);
}

/** Run one check and record its outcome; the string it returns is the evidence. */
export async function check(
  id: string,
  viewport: ViewportName | undefined,
  run: () => string | Promise<string>,
): Promise<void> {
  const row = { id, ...(viewport ? { viewport } : {}) };
  append('rows.jsonl', { ...row, status: 'started' });
  try {
    const evidence = await run();
    append('rows.jsonl', { ...row, status: 'pass', evidence });
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error);
    // Colour codes out, and enough of the message to act on.
    const reason = message
      .replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '')
      .replace(/\s+/g, ' ')
      .slice(0, 400);
    append('rows.jsonl', { ...row, status: 'fail', reason });
    throw error;
  }
}

/** Record that a row cannot be checked here, and skip the test saying why. */
export function blocked(ids: string[], viewport: ViewportName | undefined, reason: string): never {
  for (const id of ids) {
    append('rows.jsonl', { id, ...(viewport ? { viewport } : {}), status: 'blocked', reason });
  }
  console.log(`blocked: ${ids.join(', ')}${viewport ? `@${viewport}` : ''}: ${reason}`);
  test.skip(true, `blocked: ${reason}`);
  throw new Error('unreachable');
}

export function needs(
  feature: keyof typeof features,
  ids: string[],
  viewport?: ViewportName,
): void {
  const what = { player: 'the HTML deck player', pptx: 'the PowerPoint export' }[feature];
  if (!features[feature]) blocked(ids, viewport, `${what} is not in this tree`);
}

export const source = (lang: Lang): string => readFileSync(fixtureUrl(lang), 'utf8');

export function load(text: string): DeckDocument {
  const result = validateDeck(text);
  if (!result.deck) throw new Error(`deck refused: ${result.diagnostics[0]?.message}`);
  return result.deck;
}

/** What an audience sees: the slides and objects every output must carry. */
export const shown = (text: string): DeckDocument => audienceDeck(load(text));
const objectsOf = (deck: DeckDocument): DeckObject[] =>
  deck.slides.flatMap((slide) => slide.objects ?? []);
export const countType = (deck: DeckDocument, type: DeckObject['type']): number =>
  objectsOf(deck).filter((object) => object.type === type).length;

function expectNoCanary(text: string, where: string): void {
  for (const secret of secrets) expect(text.includes(secret), `${secret} in ${where}`).toBe(false);
}

// ---------------------------------------------------------------- node rows

export async function checkFixtures(): Promise<void> {
  await check('fixture.deterministic', undefined, () => {
    for (const lang of ['en', 'vi'] as const) expect(source(lang)).toBe(buildFixture(lang));
    return 'generator output is byte-equal to both committed decks';
  });
  await check('fixture.valid', undefined, () => {
    for (const lang of ['en', 'vi'] as const) {
      const result = validateDeck(source(lang), { strict: true });
      expect(result.diagnostics, lang).toEqual([]);
      expect(result.ok).toBe(true);
    }
    return 'en and vi: strict validation, 0 diagnostics';
  });
  await check('fixture.coverage', undefined, () => {
    for (const lang of ['en', 'vi'] as const) {
      const deck = load(source(lang));
      const objects = objectsOf(deck);
      const kinds = (pick: (o: DeckObject) => string | undefined) =>
        [...new Set(objects.map(pick).filter(Boolean))].sort();
      expect(deck.slides).toHaveLength(30);
      expect([...new Set(deck.slides.map((s) => s.layout))].sort()).toEqual(
        LAYOUTS.map((l) => l.name).sort(),
      );
      expect(kinds((o) => o.type)).toEqual([...OBJECT_TYPES].sort());
      expect(kinds((o) => (o.type === 'chart' ? o.chart : undefined))).toEqual(
        [...CHART_KINDS].sort(),
      );
      expect(kinds((o) => (o.type === 'shape' ? o.shape : undefined))).toEqual(
        [...SHAPE_KINDS].sort(),
      );
      expect(deck.slides.some((s) => s.hidden)).toBe(true);
      expect(objects.some((o) => o.hidden)).toBe(true);
      expect(objects.some((o) => (o.step ?? 0) > 0)).toBe(true);
      const all = JSON.stringify(deck);
      for (const secret of secrets) expect(all).toContain(secret);
    }
    return '30 slides, every layout, object, chart and shape kind, hidden content and canaries';
  });
  await check('privacy.audience-projection', undefined, () => {
    for (const lang of ['en', 'vi'] as const) {
      expectNoCanary(JSON.stringify(shown(source(lang))), `audience ${lang}`);
    }
    return 'audienceDeck output of en and vi holds none of the 3 canaries';
  });
}

/** A person edits the file by hand, then an agent updates one object. */
export function editedDeck(lang: Lang): { text: string; hand: string; agent: string } {
  const hand = 'Edited by hand';
  const agent = 'Updated by the agent';
  const migrated = migrateDeck(source(lang)).deck;
  const agenda = migrated.slides.find((s) => s.id === 'agenda');
  const title = agenda?.objects?.find((o) => o.id === 'agenda-title');
  if (title?.type !== 'text') throw new Error('agenda title is missing');
  title.text = hand;
  const before = structuredClone(migrated);
  const result = updateObject(migrated, 'lessons-body', { items: [agent] });
  expect(result.ok).toBe(true);
  const target = (deck: DeckDocument) => objectsOf(deck).find((o) => o.id === 'lessons-body');
  const rest = (deck: DeckDocument) =>
    JSON.stringify(deck, (_key, value) => (value?.id === 'lessons-body' ? value.id : value));
  expect(rest(result.deck)).toBe(rest(before));
  const { items: _was, ...untouched } = target(before) as DeckObject & { items?: unknown };
  const { items: now, ...kept } = target(result.deck) as DeckObject & { items?: unknown };
  expect(JSON.stringify(kept)).toBe(JSON.stringify(untouched));
  expect(now).toEqual([agent]);
  return { text: stringify(result.deck, { aliasDuplicateObjects: false }), hand, agent };
}

export async function checkEditing(): Promise<void> {
  await check('edit.scoped-update', undefined, () => {
    for (const lang of ['en', 'vi'] as const) load(editedDeck(lang).text);
    return 'hand edit plus updateObject: other objects and ids byte-equal, result reopens';
  });
  await check('edit.locked-refused', undefined, () => {
    const deck = migrateDeck(source('en')).deck;
    const before = JSON.stringify(deck);
    const result = updateObject(deck, 'locked-body', { text: 'overwritten' });
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.details?.rule).toBe('deck/locked');
    expect(JSON.stringify(result.deck)).toBe(before);
    return 'update of a content-locked object refused with deck/locked, deck unchanged';
  });
}

// ---------------------------------------------------------------- player

type Compiled = { html: string; bytes: number };

export async function compile(text: string): Promise<Compiled> {
  // Not a literal, so the tree typechecks before the player lands.
  const path = '../../src/deck/html/compile.js';
  const { compileDeck } = (await import(path)) as { compileDeck(input: string): Compiled };
  return compileDeck(text);
}

export interface Opened {
  url: string;
  /** Console errors, page errors and any request that leaves the file. */
  problems(): string[];
}

export async function open(page: Page, html: string, info: TestInfo): Promise<Opened> {
  const file = info.outputPath('deck.html');
  writeFileSync(file, html);
  const network = startNetworkAudit(page);
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => errors.push(`failed ${r.url().slice(0, 80)}`));
  const url = pathToFileURL(file).href;
  await page.goto(url);
  return { url, problems: () => [...errors, ...network().external] };
}

type DeckWindow = Window & {
  akDeck: {
    ready: Promise<unknown>;
    state(): { slideId: string; index: number; step: number; count: number };
    goTo(slideId: string, step?: number | 'final'): boolean;
  };
};

const current = (page: Page) =>
  page.evaluate(() => (window as unknown as DeckWindow).akDeck.state());

/** Anything an object draws outside its own box, or its box outside the slide. */
function clipped(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const slide = document.querySelector('.ak-slide.is-current');
    const frame = slide?.querySelector('.ak-frame')?.getBoundingClientRect();
    if (!slide || !frame) return ['no current slide'];
    const outside = (a: DOMRect, b: DOMRect) =>
      a.left < b.left - 2 || a.top < b.top - 2 || a.right > b.right + 2 || a.bottom > b.bottom + 2;
    for (const object of slide.querySelectorAll<HTMLElement>('.ak-obj')) {
      const box = object.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) out.push(`${object.id}: not drawn`);
      if (outside(box, frame)) out.push(`${object.id}: outside the slide`);
      for (const part of object.querySelectorAll<HTMLElement>('*')) {
        // Screen-reader text, drawing internals and scrolled tables are not clipping.
        if (part.closest('.ak-sr, .ak-table-scroll > *') || part.closest('svg') !== null) continue;
        const rect = part.getBoundingClientRect();
        if (rect.width > 0 && outside(rect, box)) {
          out.push(`${object.id}: ${part.tagName.toLowerCase()} overflows`);
          break;
        }
      }
      const scroller = object.querySelector<HTMLElement>('.ak-table-scroll');
      if (scroller && scroller.scrollHeight > scroller.clientHeight + 2) {
        out.push(`${object.id}: table rows cut off`);
      }
    }
    if (document.documentElement.scrollWidth > window.innerWidth) out.push('page scrolls sideways');
    return out;
  });
}

export async function checkPlayback(
  page: Page,
  lang: Lang,
  viewport: ViewportName,
  info: TestInfo,
): Promise<void> {
  needs('player', ['playback.offline', 'playback.no-clipping'], viewport);
  await page.setViewportSize((VIEWPORTS as Record<ViewportName, Size>)[viewport]);
  const deck = shown(source(lang));
  let opened: Opened | undefined;
  const findings: string[] = [];
  const missing: string[] = [];
  const offline = check('playback.offline', viewport, async () => {
    opened = await open(page, (await compile(source(lang))).html, info);
    await page.evaluate(() => (window as unknown as DeckWindow).akDeck.ready.then(() => null));
    expect((await current(page)).count).toBe(deck.slides.length);
    for (const slide of deck.slides) {
      const id = slide.id as string;
      const found = await page.evaluate((slideId) => {
        return (window as unknown as DeckWindow).akDeck.goTo(slideId, 'final');
      }, id);
      expect(found, id).toBe(true);
      const here = page.locator('.ak-slide.is-current');
      await expect(here).toHaveAttribute('data-ak-slide', id);
      for (const object of slide.objects ?? []) {
        const shownNow = await here.locator(`#ak-o-${object.id}`).isVisible();
        if (!shownNow) missing.push(`${id}/${object.id}`);
      }
      findings.push(...(await clipped(page)).map((problem) => `${id}: ${problem}`));
    }
    expect(missing, `${lang}: objects not shown`).toEqual([]);
    expect(opened.problems()).toEqual([]);
    return `${lang}: ${deck.slides.length} slides and every object shown, 0 external requests`;
  });
  const failure = await offline.then(
    () => undefined,
    (error: unknown) => error,
  );
  await check('playback.no-clipping', viewport, async () => {
    // An object that is not shown has no box to judge; the other row reports it.
    const unseen = missing.map((entry) => `${entry.replace('/', ': ak-o-')}:`);
    expect(findings.filter((f) => !unseen.some((prefix) => f.startsWith(prefix)))).toEqual([]);
    const images = await page.evaluate(() =>
      [...document.images].map((image) => image.complete && image.naturalWidth > 0),
    );
    expect(images).toEqual(Array(countType(deck, 'image')).fill(true));
    await expect(page.locator('.ak-placeholder')).toHaveCount(0);
    // A check that cannot fail proves nothing: squeeze one object and see it.
    await page.evaluate(() => {
      (window as unknown as DeckWindow).akDeck.goTo('cover', 'final');
      // Set through the CSSOM: the page's policy ignores a written style attribute.
      const box = document.getElementById('ak-o-cover-title');
      if (box) Object.assign(box.style, { height: '4px', minHeight: '0' });
    });
    expect(await clipped(page)).not.toEqual([]);
    return `${lang}: no object overflows its box or slide, ${images.length} pictures decoded`;
  });
  if (failure) throw failure;
}

type Size = { width: number; height: number };

export async function checkKeyboard(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.keyboard']);
  await check('playback.keyboard', undefined, async () => {
    const deck = shown(source(lang));
    const opened = await open(page, (await compile(source(lang))).html, info);
    const seen = new Set<string>();
    await page.keyboard.press('Home');
    let presses = 0;
    for (; presses < 200; presses += 1) {
      const before = await current(page);
      seen.add(before.slideId);
      await page.keyboard.press('ArrowRight');
      const after = await current(page);
      if (after.index === before.index && after.step === before.step) break;
    }
    expect([...seen]).toEqual(deck.slides.map((s) => s.id));
    await page.keyboard.press('Home');
    expect((await current(page)).index).toBe(0);
    await page.keyboard.press('End');
    expect((await current(page)).index).toBe(deck.slides.length - 1);
    expect(opened.problems()).toEqual([]);
    return `${lang}: ${seen.size} slides in order with ${presses} presses of ArrowRight, Home, End`;
  });
}

export async function checkStatic(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.static-no-script']);
  await check('playback.static-no-script', undefined, async () => {
    const context = await page.context().browser()?.newContext({ javaScriptEnabled: false });
    if (!context) throw new Error('no browser');
    try {
      const still = await context.newPage();
      const deck = shown(source(lang));
      const opened = await open(still, (await compile(source(lang))).html, info);
      for (const object of objectsOf(deck)) {
        await expect(still.locator(`#ak-o-${object.id}`), object.id).toBeVisible();
      }
      expect(opened.problems()).toEqual([]);
      return `${lang}: all ${objectsOf(deck).length} objects visible without script`;
    } finally {
      await context.close();
    }
  });
}

export async function checkReducedMotion(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.reduced-motion']);
  await check('playback.reduced-motion', undefined, async () => {
    const running = () =>
      page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const opened = await open(page, (await compile(source(lang))).html, info);
    let moved = 0;
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press('ArrowRight');
      moved += await running();
    }
    // Without motion to remove, the reduced run would pass for nothing.
    expect(moved, 'animations seen with motion allowed').toBeGreaterThan(0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(opened.url);
    await page.keyboard.press('Home');
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press('ArrowRight');
      expect(await running(), `after press ${press + 1}`).toBe(0);
    }
    return `${lang}: no running animation across 12 advances (${moved} seen with motion allowed)`;
  });
}

export async function checkEditedReopen(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.edited-reopen']);
  await check('playback.edited-reopen', undefined, async () => {
    const edited = editedDeck(lang);
    const opened = await open(page, (await compile(edited.text)).html, info);
    const show = (id: string) =>
      page.evaluate((s) => (window as unknown as DeckWindow).akDeck.goTo(s, 'final'), id);
    for (let round = 0; round < 2; round += 1) {
      await show('agenda');
      await expect(page.locator('#ak-o-agenda-title')).toContainText(edited.hand);
      await show('lessons');
      await expect(page.locator('#ak-o-lessons-body')).toContainText(edited.agent);
      await page.reload();
    }
    expect(opened.problems()).toEqual([]);
    return `${lang}: both edits shown when presented and after reopening`;
  });
}

export async function checkHtmlPrivacy(lang: Lang): Promise<void> {
  needs('player', ['privacy.html']);
  await check('privacy.html', undefined, async () => {
    const { html } = await compile(source(lang));
    expect(html).toContain(shown(source(lang)).meta.title);
    expectNoCanary(html, `${lang} HTML`);
    return `${lang}: none of the 3 canaries in the HTML`;
  });
}

/** Chromium writes one uncompressed page object per printed page. */
export const pdfPages = (pdf: Buffer): number =>
  pdf.toString('latin1').match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;

export function hasTool(name: string): boolean {
  try {
    execFileSync('which', [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export async function printed(page: Page, lang: Lang, info: TestInfo): Promise<Buffer> {
  await open(page, (await compile(source(lang))).html, info);
  return page.pdf({ preferCSSPageSize: true, printBackground: true });
}

export async function checkPageCount(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['print.page-count']);
  await check('print.page-count', undefined, async () => {
    const expected = shown(source(lang)).slides.length;
    expect(pdfPages(await printed(page, lang, info))).toBe(expected);
    return `${lang}: ${expected} pages for ${expected} visible slides`;
  });
}

export async function checkPdfPrivacy(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['print.pdf-privacy']);
  if (!hasTool('pdftotext')) blocked(['print.pdf-privacy'], undefined, 'pdftotext is missing');
  await check('print.pdf-privacy', undefined, async () => {
    const file = info.outputPath('deck.pdf');
    writeFileSync(file, await printed(page, lang, info));
    const text = execFileSync('pdftotext', [file, '-'], { encoding: 'utf8' });
    // Proof the text can be read at all, or finding no canary would mean nothing.
    const title = squash(shown(source(lang)).meta.title.normalize('NFC'));
    expect(squash(text.normalize('NFC')), 'the deck title in the PDF text').toContain(title);
    expect(text.length).toBeGreaterThan(500);
    expectNoCanary(text.replace(/\s+/g, ''), `${lang} PDF`);
    return `${lang}: pdftotext output (${text.length} characters) holds no canary`;
  });
}

// ---------------------------------------------------------------- PowerPoint

interface Exported {
  ok: boolean;
  bytes?: Uint8Array;
  report?: {
    summary: Record<string, number>;
    slides: { objects: { id: string; type: string; status: string; loss: string }[] }[];
  };
}

export async function exportPptx(
  lang: Lang,
  options: { notes?: boolean; includeHidden?: boolean } = {},
): Promise<Exported & { bytes: Uint8Array }> {
  const path = '../../src/deck/pptx/index.js';
  const { exportDeckPptx } = (await import(path)) as {
    exportDeckPptx(input: string, options: object): Exported;
  };
  // Widgets have no native PowerPoint form, so their fallback is asked for.
  const result = exportDeckPptx(source(lang), { allowFallback: true, ...options });
  expect(result.ok, 'export refused').toBe(true);
  return result as Exported & { bytes: Uint8Array };
}

const squash = (text: string): string => text.replace(/\s+/g, '');
const decode = (xml: string): string =>
  xml
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
const runs = (xml: string): string =>
  decode([...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''));
const slideXml = (entries: Map<string, Buffer>): string[] =>
  pptxReader.parts(entries, /^ppt\/slides\/slide\d+\.xml$/);

const plotOf = (xml: string): string => {
  const bar = /<c:barDir val="(\w+)"/.exec(xml)?.[1];
  if (bar) return bar === 'bar' ? 'bar' : 'column';
  return /<c:(line|area|pie|doughnut)Chart>/.exec(xml)?.[1] ?? 'unknown';
};

export async function checkPptx(lang: Lang): Promise<void> {
  const ids = [
    'export',
    'core-editable',
    'chart-data',
    'notes-policy',
    'privacy',
    'corrupt-refused',
  ];
  needs(
    'pptx',
    ids.map((id) => `pptx.${id}`),
  );
  const deck = shown(source(lang));
  const charts = objectsOf(deck).flatMap((o) => (o.type === 'chart' ? [o] : []));
  await check('pptx.export', undefined, async () => {
    const { bytes, report } = await exportPptx(lang);
    expect(pptxReader.packageProblems(bytes)).toEqual([]);
    expect(slideXml(pptxReader.unzip(bytes))).toHaveLength(deck.slides.length);
    return `${lang}: ${deck.slides.length} slides, ${bytes.length} bytes, report ${JSON.stringify(report?.summary)}`;
  });
  await check('pptx.core-editable', undefined, async () => {
    const { bytes, report } = await exportPptx(lang);
    const slides = slideXml(pptxReader.unzip(bytes));
    const core = (report?.slides ?? [])
      .flatMap((s) => s.objects)
      .filter((o) => ['text', 'table', 'chart'].includes(o.type));
    expect(core.filter((o) => o.status !== 'editable')).toEqual([]);
    const all = slides.join('');
    expect(all.match(/<a:tbl>/g)?.length ?? 0).toBe(countType(deck, 'table'));
    expect(all.match(/<c:chart [^>]*r:id=/g)?.length ?? 0).toBe(charts.length);
    deck.slides.forEach((slide, i) => {
      const text = squash(runs(slides[i] ?? ''));
      for (const object of slide.objects ?? []) {
        if (object.type !== 'text') continue;
        const wanted = object.items
          ? object.items.map((item) =>
              typeof item === 'object' && !Array.isArray(item) ? item.text : item,
            )
          : [object.text ?? ''];
        for (const value of wanted) {
          const plain = Array.isArray(value) ? value.map((v) => v.text).join('') : value;
          expect(text.includes(squash(plain)), `${slide.id}/${object.id} as text`).toBe(true);
        }
      }
    });
    return `${lang}: ${core.length} text, table and chart objects native and editable by structure`;
  });
  await check('pptx.chart-data', undefined, async () => {
    const entries = pptxReader.unzip((await exportPptx(lang)).bytes);
    const parts: string[] = pptxReader.parts(entries, /^ppt\/charts\/chart\d+\.xml$/);
    expect(parts.map(plotOf)).toEqual(charts.map((c) => c.chart));
    expect(parts.map(pptxReader.chartValues)).toEqual(
      charts.map((c) => c.series.map((s) => s.values)),
    );
    const books = [...entries].filter(([name]) => /^ppt\/embeddings\/.*\.xlsx$/.test(name));
    expect(books).toHaveLength(charts.length);
    // Numeric cells carry no type attribute; labels are inline strings.
    const numbers = (values: number[]) => [...values].sort((a, b) => a - b).join(' ');
    const sheets = books.map(([, book]) => {
      const sheet = pptxReader.unzip(book).get('xl/worksheets/sheet1.xml')?.toString('utf8') ?? '';
      return numbers([...sheet.matchAll(/<c r="\w+"><v>([^<]*)<\/v>/g)].map((m) => Number(m[1])));
    });
    const wanted = charts.map((c) => numbers(c.series.flatMap((s) => s.values)));
    expect(sheets.sort()).toEqual(wanted.sort());
    return `${lang}: ${parts.length} charts, cached values match the deck, ${books.length} workbooks`;
  });
  await check('pptx.notes-policy', undefined, async () => {
    const notes = /^ppt\/notesSlides\/notesSlide\d+\.xml$/;
    const plain = pptxReader.unzip((await exportPptx(lang)).bytes);
    expect(pptxReader.parts(plain, notes)).toEqual([]);
    const withNotes = pptxReader.unzip((await exportPptx(lang, { notes: true })).bytes);
    const expected = load(source(lang)).slides.filter((s) => !s.hidden && s.notes).length;
    const found: string[] = pptxReader.parts(withNotes, notes);
    expect(found.filter((xml) => xml.includes(CANARIES.notes))).toHaveLength(expected);
    const hidden = pptxReader.unzip((await exportPptx(lang, { includeHidden: true })).bytes);
    expect(slideXml(hidden)).toHaveLength(load(source(lang)).slides.length);
    return `${lang}: no notes by default, ${expected} notes pages on request, hidden slides on request`;
  });
  await check('pptx.privacy', undefined, async () => {
    expectNoCanary(pptxReader.packageText((await exportPptx(lang)).bytes), `${lang} PPTX`);
    const full = await exportPptx(lang, { notes: true, includeHidden: true });
    const text = pptxReader.packageText(full.bytes);
    expect(text).toContain(CANARIES.notes);
    expect(text).toContain(CANARIES.hiddenSlide);
    return `${lang}: no canary in any part of the audience package (search proven on the full one)`;
  });
  await check('pptx.corrupt-refused', undefined, async () => {
    const good = Buffer.from((await exportPptx(lang)).bytes);
    const flipped = Buffer.from(good);
    const at = flipped.indexOf('ppt/slides/slide1.xml') + 'ppt/slides/slide1.xml'.length + 40;
    flipped[at] = (flipped[at] ?? 0) ^ 0xff;
    expect(pptxReader.packageProblems(good.subarray(0, good.length >> 1))).not.toEqual([]);
    expect(pptxReader.packageProblems(flipped)).not.toEqual([]);
    return `${lang}: a truncated and a bit-flipped package are both refused`;
  });
}
