/**
 * The scenarios of the deck matrix, shared by the pull-request subset and the
 * scheduled full run. Each one records what it saw as a matrix row. A feature
 * that is not in the tree is recorded as blocked and its test is skipped with
 * the reason; it is never counted as a pass.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, type TestInfo, test } from '@playwright/test';
import { stringify } from 'yaml';
// @ts-expect-error -- plain ESM script without type declarations
import { FEATURES, LANDED } from '../../scripts/deck-matrix-features.mjs';
import {
  buildFixture,
  CANARIES,
  FIXTURE_SLIDES,
  fixtureUrl,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-fixtures.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import * as pptxReader from '../../scripts/deck-matrix-pptx.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { GENERATED, unmeasured, VIEWPORTS } from '../../scripts/deck-matrix-rules.mjs';
import { audienceDeck } from '../../src/deck/audience.js';
import { arrangeCards } from '../../src/deck/html/rows.js';
import {
  CHART_KINDS,
  type DeckDocument,
  type DeckObject,
  LAYOUTS,
  migrateDeck,
  OBJECT_TYPES,
  resolveDeck,
  SHAPE_KINDS,
  updateObject,
  validateDeck,
} from '../../src/deck/index.js';
import { type ChartSpec, chartData, damageChart, type Finding } from './deck-matrix-charts.js';
import {
  heightProblems,
  htmlLinkProblems,
  type Link,
  linksOf,
  pptxLinkProblems,
  runProblems,
  wrapProblems,
} from './deck-matrix-checks.js';
import { paintProblems, proveUnpaintedFails } from './deck-matrix-paint.js';
import { printProblems, proveUnprintedFails } from './deck-matrix-print.js';
import { startNetworkAudit } from './network-audit.js';

export type Lang = 'en' | 'vi';
export type ViewportName = '720p' | '1080p' | '4k' | 'mobile';

const secrets = Object.values(CANARIES as Record<string, string>);

type Feature = 'player' | 'pptx';
const declared = FEATURES as Record<Feature, { module: string; what: string }>;

export const features: Record<Feature, boolean> = {
  player: existsSync(declared.player.module),
  pptx: existsSync(declared.pptx.module),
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
  lang?: Lang,
): Promise<void> {
  const row = { id, ...(viewport ? { viewport } : {}), ...(lang ? { lang } : {}) };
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

/** Skip with the rows blocked, or fail them when the feature is declared as landed. */
export function needs(feature: Feature, ids: string[], viewport?: ViewportName): void {
  if (features[feature]) return;
  const { module, what } = declared[feature];
  if (!(LANDED as Feature[]).includes(feature)) {
    blocked(ids, viewport, `${what} is not in this tree`);
  }
  const reason = `${what} is declared as landed but ${module} is not in this tree`;
  for (const id of ids) {
    append('rows.jsonl', { id, ...(viewport ? { viewport } : {}), status: 'fail', reason });
  }
  throw new Error(reason);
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
      expect(deck.slides).toHaveLength(FIXTURE_SLIDES);
      expect([...new Set(deck.slides.map((s) => s.layout))].sort()).toEqual(
        LAYOUTS.map((l) => l.name).sort(),
      );
      expect(kinds((o) => o.type)).toEqual([...OBJECT_TYPES].sort());
      const links = linksOf(deck);
      expect(links.filter((l) => l.href.startsWith('https://'))).not.toEqual([]);
      expect(links.filter((l) => l.href.startsWith('#'))).not.toEqual([]);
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
    return `${FIXTURE_SLIDES} slides, every layout, object, chart and shape kind, hidden content and canaries`;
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

type Compiled = { html: string; bytes: number; diagnostics: Finding[] };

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

interface Wanted {
  id: string;
  texts: string[];
  chart: boolean;
  image: boolean;
  /** No text and no alternative text: a phone may leave it out. */
  decorative: boolean;
}

const spans = (value: unknown): string =>
  Array.isArray(value)
    ? value.map((v: { text: string }) => v.text).join('')
    : typeof value === 'object' && value !== null
      ? spans((value as { text: unknown }).text)
      : String(value);

/** Every string an object must put on the screen. */
export function textsOf(object: DeckObject): string[] {
  if (object.type === 'text') {
    return object.items ? object.items.map(spans) : [spans(object.text)];
  }
  if (object.type === 'shape') return object.text === undefined ? [] : [spans(object.text)];
  if (object.type === 'table') return [...object.columns, ...object.rows.flat()].map(spans);
  if (object.type === 'chart') {
    const names = object.series.length > 1 ? object.series.map((s) => s.name) : [];
    return [...object.categories, ...names].map(String);
  }
  if (object.type === 'block') {
    const block = object.block as unknown as Record<string, unknown>;
    const spec = block.spec as { components?: unknown[] } | undefined;
    const parts = [block, ...((block.items as unknown[]) ?? []), ...(spec?.components ?? [])];
    return (parts as Record<string, unknown>[]).flatMap((part) =>
      ['title', 'text', 'label', 'value'].flatMap((key) =>
        typeof part[key] === 'string' ? [part[key] as string] : [],
      ),
    );
  }
  return [];
}

const wantedOf = (objects: DeckObject[]): Wanted[] =>
  objects.map((object) => ({
    id: object.id as string,
    texts: textsOf(object),
    chart: object.type === 'chart',
    image: object.type === 'image' && object.src !== undefined,
    decorative: object.type === 'shape' && object.text === undefined && !object.alt,
  }));

/**
 * What a reader cannot see: an object or string that is hidden, transparent,
 * empty or only there for screen readers.
 */
function unshown(page: Page, wanted: Wanted[]): Promise<string[]> {
  return page.evaluate((list) => {
    const squash = (value: string) => value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    const seen = (element: Element) => {
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || node.classList.contains('ak-sr')) return false;
        opacity *= Number(style.opacity);
      }
      return getComputedStyle(element).visibility === 'visible' && opacity >= 0.2;
    };
    const sized = (rect: DOMRect, min: number) => rect.width >= 1 && rect.height >= min;
    const drawnText = (root: Element) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let text = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || !seen(parent)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (sized(range.getBoundingClientRect(), 4)) text += node.textContent;
      }
      return squash(text);
    };
    const problems: string[] = [];
    for (const { id, texts, chart, image } of list) {
      const element = document.getElementById(`ak-o-${id}`);
      if (!element || !seen(element) || !sized(element.getBoundingClientRect(), 1)) {
        problems.push(`${id}: not visible`);
        continue;
      }
      // A chart may hold one drawing per screen width; one of them must be up.
      const up = (plot: Element) => seen(plot) && sized(plot.getBoundingClientRect(), 40);
      if (chart && ![...element.querySelectorAll('svg')].some(up)) {
        problems.push(`${id}: no chart drawn`);
      }
      const pictured = (img: HTMLImageElement) =>
        seen(img) && img.naturalWidth > 0 && sized(img.getBoundingClientRect(), 1);
      if (image && ![...element.querySelectorAll('img')].some(pictured)) {
        problems.push(`${id}: no picture shown`);
      }
      const drawn = drawnText(element);
      for (const text of texts) {
        if (!drawn.includes(squash(text))) problems.push(`${id}: "${text}" is not shown`);
      }
    }
    return problems;
  }, wanted);
}

/** Break the page on purpose, so a check that cannot fail is caught out. */
async function proveUnshownFails(page: Page, deck: DeckDocument, goTo: boolean): Promise<void> {
  const cases: [slide: string, object: string, damage: 'transparent' | 'blank', part: string][] = [
    ['cover', 'cover-title', 'transparent', ''],
    ['plan-table', 'plan-table-table', 'blank', 'td'],
    ['column', 'column-chart', 'blank', 'svg text'],
  ];
  for (const [slideId, id, damage, part] of cases) {
    const object = objectsOf(deck).find((o) => o.id === id);
    if (!object) throw new Error(`fixture object ${id} is missing`);
    if (goTo) await show(page, slideId);
    await page.evaluate(
      ([target, kind, selector]) => {
        const element = document.getElementById(`ak-o-${target}`) as HTMLElement;
        if (kind === 'transparent') element.style.setProperty('opacity', '0', 'important');
        else for (const node of element.querySelectorAll(selector as string)) node.textContent = '';
      },
      [id, damage, part],
    );
    expect(await unshown(page, wantedOf([object])), `${damage} ${id} goes unnoticed`).not.toEqual(
      [],
    );
  }
}

/** Pictures that do not carry the pixels of the asset their object names. */
async function pictureProblems(
  page: Page,
  deck: DeckDocument,
  objects: DeckObject[],
): Promise<string[]> {
  const problems: string[] = [];
  for (const object of objects) {
    if (object.type !== 'image' || object.src === undefined) continue;
    const sources = await page
      .locator(`#ak-o-${object.id} img`)
      .evaluateAll((images) => images.map((image) => (image as HTMLImageElement).currentSrc));
    const want = pptxReader.pixelData(assetBytes(deck, object.src));
    const held = sources.map((uri) =>
      pptxReader.pixelData(Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64')),
    );
    if (held.length === 0 || !held.every((data) => data.equals(want))) {
      problems.push(`${object.id}: does not show its own picture`);
    }
  }
  return problems;
}

/** Break the page on purpose, so a picture check that cannot fail is caught out. */
async function provePictureSwapFails(page: Page, deck: DeckDocument): Promise<void> {
  await show(page, 'story');
  const other = assetBytes(deck, 'asset:grid').toString('base64');
  await page.evaluate((data) => {
    const image = document.querySelector('#ak-o-story-image img') as HTMLImageElement;
    image.src = `data:image/png;base64,${data}`;
  }, other);
  const story = objectsOf(deck).filter((o) => o.id === 'story-image');
  expect(await pictureProblems(page, deck, story), 'another picture goes unnoticed').not.toEqual(
    [],
  );
}

const chartsOf = (objects: DeckObject[]): ChartSpec[] =>
  objects.flatMap((o) =>
    o.type === 'chart'
      ? [{ id: o.id as string, chart: o.chart, categories: o.categories, series: o.series }]
      : [],
  );

/** Each way of spoiling a drawn figure must be reported. */
async function proveChartFails(
  page: Page,
  deck: DeckDocument,
  findings: Compiled['diagnostics'],
): Promise<void> {
  const cases = [
    ['column', 'column-chart', 'values'],
    ['column', 'column-chart', 'ticks'],
    ['column', 'column-chart', 'reversed'],
    ['bar', 'bar-chart', 'reversed'],
    ['line', 'line-chart', 'reversed'],
    ['pie', 'pie-chart', 'shares'],
  ] as const;
  for (const [slideId, id, damage] of cases) {
    await page.reload();
    await show(page, slideId);
    await settle(page);
    const charts = chartsOf(objectsOf(deck).filter((o) => o.id === id));
    expect(await chartData(page, deck, charts, findings), `${id} undamaged`).toEqual([]);
    await damageChart(page, id, damage);
    expect(
      await chartData(page, deck, charts, findings),
      `${damage} of ${id} goes unnoticed`,
    ).not.toEqual([]);
  }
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

const show = (page: Page, slideId: string) =>
  page.evaluate(
    (id) => (window as unknown as DeckWindow).akDeck.goTo(id, 'final') as boolean,
    slideId,
  );

/** Judge the finished picture, not a frame of an entrance. */
const settle = (page: Page) =>
  page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY) animation.finish();
    }
  });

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
        // Screen-reader text and scrolled tables are not clipping. Of a drawing,
        // its own box and its labels are judged, not its shapes.
        const tag = part.tagName.toLowerCase();
        const inside = part.closest('svg') !== null && tag !== 'svg' && tag !== 'text';
        if (inside || part.closest('.ak-sr, .ak-table-scroll > *')) continue;
        const style = getComputedStyle(part);
        const cuts = (overflow: string) => overflow === 'hidden' || overflow === 'clip';
        if (
          tag !== 'svg' &&
          ((cuts(style.overflowY) && part.scrollHeight > part.clientHeight + 2) ||
            (cuts(style.overflowX) && part.scrollWidth > part.clientWidth + 2))
        ) {
          out.push(`${object.id}: ${tag} hides part of its content`);
          break;
        }
        // A box of one pixel is the screen-reader pattern: it is there to be read, not seen.
        const spoken = part.getBoundingClientRect();
        if (style.clipPath !== 'none' && (spoken.width > 1.5 || spoken.height > 1.5)) {
          out.push(`${object.id}: ${tag} is cut by a clip path`);
          break;
        }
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
  const ids = deck.slides.map((slide) => slide.id as string);
  let opened: Opened | undefined;
  let compiled: Compiled | undefined;
  const findings: string[] = [];
  const missing: string[] = [];
  const measured = new Set<string>();
  const links = linksOf(deck);
  const broken: string[] = [];
  const offline = check(
    'playback.offline',
    viewport,
    async () => {
      compiled = await compile(source(lang));
      opened = await open(page, compiled.html, info);
      await page.evaluate(() => (window as unknown as DeckWindow).akDeck.ready.then(() => null));
      expect((await current(page)).count).toBe(deck.slides.length);
      let dropped = 0;
      let painting = 0;
      for (const slide of deck.slides) {
        const id = slide.id as string;
        expect(await show(page, id), id).toBe(true);
        await expect(page.locator('.ak-slide.is-current')).toHaveAttribute('data-ak-slide', id);
        await settle(page);
        const wanted = wantedOf(slide.objects ?? []);
        const hidden = viewport === 'mobile' ? wanted.filter((w) => w.decorative) : [];
        for (const { id: object } of hidden) {
          await expect(page.locator(`#ak-o-${object}`), `decoration ${object}`).toBeHidden();
        }
        dropped += hidden.length;
        const rest = wanted.filter((w) => !hidden.includes(w));
        missing.push(...(await unshown(page, rest)).map((problem) => `${id}: ${problem}`));
        missing.push(
          ...(await pictureProblems(page, deck, slide.objects ?? [])).map(
            (problem) => `${id}: ${problem}`,
          ),
        );
        missing.push(
          ...(await chartData(page, deck, chartsOf(slide.objects ?? []), compiled.diagnostics)).map(
            (problem) => `${id}: ${problem}`,
          ),
        );
        missing.push(
          ...(await htmlLinkProblems(
            page,
            links.filter((link) => link.slide === id),
          )),
        );
        broken.push(
          ...(await wrapProblems(page, slide.objects ?? [])).map((problem) => `${id}: ${problem}`),
        );
        const started = Date.now();
        const painted = rest.filter((w) => !w.decorative).map((w) => w.id);
        missing.push(...(await paintProblems(page, painted)).map((problem) => `${id}: ${problem}`));
        painting += Date.now() - started;
        findings.push(
          ...(await clipped(page))
            .filter((problem) => !hidden.some((w) => problem.startsWith(`ak-o-${w.id}:`)))
            .map((problem) => `${id}: ak ${problem}`),
        );
        measured.add(id);
      }
      await proveLinksFail(page, links);
      expect(missing, `${lang}: content not shown`).toEqual([]);
      if (viewport === 'mobile') expect(dropped, 'decorative shapes seen').toBeGreaterThan(0);
      expect(opened.problems()).toEqual([]);
      // Only the damaged run below shows that this comparison can fail.
      console.log(`paint comparison at ${viewport}: ${painting} ms`);
      return `${lang}: ${deck.slides.length} slides with their text, cells, labels and chart data; painted pixels and text contrast checked on every slide; 0 external requests`;
    },
    lang,
  );
  const failure = await offline.then(
    () => undefined,
    (error: unknown) => error,
  );
  await check(
    'playback.no-clipping',
    viewport,
    async () => {
      expect(unmeasured(ids, measured), 'slides never measured').toEqual([]);
      // Each squeeze must be reported before the deck itself is judged.
      await proveWrapFails(page, deck);
      expect([...findings, ...broken]).toEqual([]);
      const images = await page.evaluate(() =>
        [...document.images].map((image) => image.complete && image.naturalWidth > 0),
      );
      expect(images).toEqual(Array(countType(deck, 'image')).fill(true));
      await expect(page.locator('.ak-placeholder')).toHaveCount(0);
      // Squeeze one object and widen one drawing, and both must be reported.
      // Set through the CSSOM: the page's policy ignores a written style attribute.
      await show(page, 'cover');
      await page.evaluate(() => {
        const box = document.getElementById('ak-o-cover-title') as HTMLElement;
        Object.assign(box.style, { height: '4px', minHeight: '0' });
      });
      expect(await clipped(page)).not.toEqual([]);
      await show(page, 'column');
      await settle(page);
      await page.evaluate(() => {
        for (const plot of document.querySelectorAll<SVGElement>('#ak-o-column-chart svg')) {
          plot.style.setProperty('width', '300%', 'important');
          plot.style.setProperty('max-width', 'none', 'important');
        }
      });
      expect((await clipped(page)).filter((p) => p.startsWith('ak-o-column-chart:'))).not.toEqual(
        [],
      );
      await proveUnshownFails(page, deck, true);
      await provePictureSwapFails(page, deck);
      // Each damaged page starts from a fresh load.
      await proveUnpaintedFails(
        page,
        async (slideId) => {
          await page.reload();
          await page.evaluate(() =>
            (window as unknown as DeckWindow).akDeck.ready.then(() => null),
          );
          await show(page, slideId);
          await settle(page);
        },
        clipped,
      );
      await page.reload();
      await show(page, 'column');
      await settle(page);
      await page.evaluate(() => {
        const cell = document.querySelector('#ak-o-column-chart .ak-sr td') as HTMLElement;
        cell.textContent = String(Number(cell.textContent) * 7 + 1);
      });
      const column = chartsOf(objectsOf(deck).filter((o) => o.id === 'column-chart'));
      const report = (compiled as Compiled).diagnostics;
      expect(
        await chartData(page, deck, column, report),
        'a wrong value goes unnoticed',
      ).not.toEqual([]);
      await proveChartFails(page, deck, report);
      return `${lang}: no object or label overflows on any of ${measured.size} slides, ${images.length} pictures decoded`;
    },
    lang,
  );
  if (failure) throw failure;
}

type Size = { width: number; height: number };

export async function checkKeyboard(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.keyboard']);
  await check(
    'playback.keyboard',
    undefined,
    async () => {
      const deck = shown(source(lang));
      const opened = await open(page, (await compile(source(lang))).html, info);
      // Objects built on a click, and whether each was seen waiting and then shown.
      const builds = new Map<string, Set<'waiting' | 'shown'>>(
        objectsOf(deck)
          .filter((o) => (o.step ?? 0) > 0)
          .map((o) => [o.id as string, new Set()]),
      );
      const reveals = async (slideId: string, step: number) => {
        await settle(page);
        const objects = deck.slides.find((s) => s.id === slideId)?.objects ?? [];
        for (const { id, step: at = 0 } of objects) {
          if (at === 0) continue;
          const seen = await page
            .locator(`#ak-o-${id}`)
            .evaluate((node) => node.checkVisibility({ visibilityProperty: true }));
          expect(seen, `${id} at click ${step} of ${slideId}`).toBe(at <= step);
          builds.get(id as string)?.add(seen ? 'shown' : 'waiting');
        }
      };
      /** Press one key until nothing changes, noting every position. */
      const walk = async (key: string) => {
        const positions: string[] = [];
        for (let presses = 0; presses < 200; presses += 1) {
          const { slideId, step } = await current(page);
          const at = `${slideId}/${step}`;
          if (at === positions.at(-1)) return positions;
          positions.push(at);
          await reveals(slideId, step);
          await page.keyboard.press(key);
        }
        throw new Error(`${key} never reached an end`);
      };
      await page.keyboard.press('Home');
      const forward = await walk('ArrowRight');
      const slides = (positions: string[]) => [...new Set(positions.map((p) => p.split('/')[0]))];
      expect(slides(forward)).toEqual(deck.slides.map((s) => s.id));
      expect(builds.size, 'objects built on a click').toBeGreaterThan(0);
      expect(
        [...builds].filter(([, states]) => states.size < 2).map(([id]) => id),
        'never hidden and then shown',
      ).toEqual([]);
      const back = await walk('ArrowLeft');
      expect(back.reverse(), 'ArrowLeft retraces ArrowRight').toEqual(forward);
      await page.keyboard.press('End');
      expect((await current(page)).index).toBe(deck.slides.length - 1);
      await page.keyboard.press('Home');
      expect((await current(page)).index).toBe(0);
      expect(opened.problems()).toEqual([]);
      return `${lang}: ${forward.length} positions on ${deck.slides.length} slides by ArrowRight and back by ArrowLeft, plus Home and End; ${builds.size} objects hidden until their click`;
    },
    lang,
  );
}

export async function checkStatic(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.static-no-script']);
  const run = async () => {
    const context = await page.context().browser()?.newContext({ javaScriptEnabled: false });
    if (!context) throw new Error('no browser');
    try {
      const still = await context.newPage();
      const deck = shown(source(lang));
      const { html, diagnostics } = await compile(source(lang));
      const opened = await open(still, html, info);
      expect(await unshown(still, wantedOf(objectsOf(deck)))).toEqual([]);
      expect(await chartData(still, deck, chartsOf(objectsOf(deck)), diagnostics)).toEqual([]);
      expect(opened.problems()).toEqual([]);
      await proveUnshownFails(still, deck, false);
      return `${lang}: all ${objectsOf(deck).length} objects and their text visible without script`;
    } finally {
      await context.close();
    }
  };
  await check('playback.static-no-script', undefined, run, lang);
}

export async function checkReducedMotion(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.reduced-motion']);
  const run = async () => {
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
    const deck = shown(source(lang));
    for (const slide of deck.slides) {
      await show(page, slide.id as string);
      expect(await running(), slide.id).toBe(0);
      expect(await unshown(page, wantedOf(slide.objects ?? [])), slide.id).toEqual([]);
    }
    await proveUnshownFails(page, deck, true);
    return `${lang}: no running animation over 12 advances (${moved} with motion allowed), content shown on all ${deck.slides.length} slides`;
  };
  await check('playback.reduced-motion', undefined, run, lang);
}

export async function checkEditedReopen(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['playback.edited-reopen']);
  const run = async () => {
    const edited = editedDeck(lang);
    const opened = await open(page, (await compile(edited.text)).html, info);
    for (let round = 0; round < 2; round += 1) {
      await show(page, 'agenda');
      await expect(page.locator('#ak-o-agenda-title')).toContainText(edited.hand);
      await show(page, 'lessons');
      await expect(page.locator('#ak-o-lessons-body')).toContainText(edited.agent);
      await page.reload();
    }
    expect(opened.problems()).toEqual([]);
    return `${lang}: both edits shown when presented and after reopening`;
  };
  await check('playback.edited-reopen', undefined, run, lang);
}

export async function checkHtmlPrivacy(lang: Lang): Promise<void> {
  needs('player', ['privacy.html']);
  const run = async () => {
    const { html } = await compile(source(lang));
    expect(html).toContain(shown(source(lang)).meta.title);
    expectNoCanary(html, `${lang} HTML`);
    return `${lang}: none of the 3 canaries in the HTML`;
  };
  await check('privacy.html', undefined, run, lang);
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

/**
 * The print checks need poppler. Without it they are recorded as blocked and
 * skipped with that reason; a job that installs it sets
 * DECK_MATRIX_PRINT=required, and there its absence fails.
 */
function needsPoppler(ids: string[]): void {
  const missing = ['pdftotext', 'pdftoppm', 'pdfimages'].filter((tool) => !hasTool(tool));
  if (missing.length === 0) return;
  const reason = `not installed: ${missing.join(', ')}`;
  if (process.env.DECK_MATRIX_PRINT !== 'required') blocked(ids, undefined, reason);
  for (const id of ids) append('rows.jsonl', { id, status: 'fail', reason });
  throw new Error(reason);
}

const readable = (text: string): string => squash(text.normalize('NFKC')).toLowerCase();

const printPage = (page: Page) => page.pdf({ preferCSSPageSize: true, printBackground: true });

/** The text of a PDF, or of one of its pages. */
function pdfText(pdf: Buffer, info: TestInfo, number?: number): string {
  const file = info.outputPath('deck.pdf');
  writeFileSync(file, pdf);
  const range = number ? ['-f', String(number), '-l', String(number)] : [];
  return execFileSync('pdftotext', [...range, file, '-'], { encoding: 'utf8' });
}

export async function printed(page: Page, text: string, info: TestInfo): Promise<Buffer> {
  await open(page, (await compile(text)).html, info);
  return printPage(page);
}

export async function checkPageCount(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['print.page-count']);
  needsPoppler(['print.page-count']);
  const run = async () => {
    const deck = shown(source(lang));
    const pdf = await printed(page, source(lang), info);
    expect(pdfPages(pdf)).toBe(deck.slides.length);
    const { diagnostics } = await compile(source(lang));
    await page.emulateMedia({ media: 'print' });
    expect(
      await chartData(page, deck, chartsOf(objectsOf(deck)), diagnostics),
      'chart figures on paper',
    ).toEqual([]);
    await page.emulateMedia({ media: null });
    expect(await printProblems(page, deck, info), 'missing from the paper').toEqual([]);
    await proveUnprintedFails(page, deck, info);
    return `${lang}: ${deck.slides.length} pages, each with its slide's text, cells and chart names, and its charts and pictures drawn`;
  };
  await check('print.page-count', undefined, run, lang);
}

export async function checkPrintEdited(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['print.edited']);
  needsPoppler(['print.edited']);
  const run = async () => {
    const edited = editedDeck(lang);
    const before = readable(pdfText(await printed(page, source(lang), info), info));
    const after = readable(pdfText(await printed(page, edited.text, info), info));
    for (const value of [edited.hand, edited.agent]) {
      expect(before, `"${value}" before the edit`).not.toContain(readable(value));
      expect(after, `"${value}" in the PDF`).toContain(readable(value));
    }
    return `${lang}: the hand edit and the scoped update are both in the PDF`;
  };
  await check('print.edited', undefined, run, lang);
}

export async function checkPdfPrivacy(page: Page, lang: Lang, info: TestInfo): Promise<void> {
  needs('player', ['print.pdf-privacy']);
  needsPoppler(['print.pdf-privacy']);
  const run = async () => {
    const text = pdfText(await printed(page, source(lang), info), info);
    // Proof the text can be read at all, or finding no canary would mean nothing.
    const title = readable(shown(source(lang)).meta.title);
    expect(readable(text), 'the deck title in the PDF text').toContain(title);
    expect(text.length).toBeGreaterThan(500);
    expectNoCanary(text.replace(/\s+/g, ''), `${lang} PDF`);
    return `${lang}: pdftotext output (${text.length} characters) holds no canary`;
  };
  await check('print.pdf-privacy', undefined, run, lang);
}

// ---------------------------------------------------------------- PowerPoint

interface Exported {
  ok: boolean;
  bytes?: Uint8Array;
  report?: {
    summary: Record<string, number>;
    slides: {
      objects: { id: string; type: string; status: string; loss: string; fallback?: string }[];
    }[];
  };
}

export async function exportPptx(
  lang: Lang,
  options: { notes?: boolean; includeHidden?: boolean } = {},
  text = source(lang),
): Promise<Exported & { bytes: Uint8Array }> {
  const path = '../../src/deck/pptx/index.js';
  const { exportDeckPptx } = (await import(path)) as {
    exportDeckPptx(input: string, options: object): Exported;
  };
  // Widgets have no native PowerPoint form, so their fallback is asked for.
  const result = exportDeckPptx(text, { allowFallback: true, ...options });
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
/** The XML of each slide, in the order the slides are shown. */
const slideXml = (entries: Map<string, Buffer>): string[] =>
  (pptxReader.slideParts(entries) as string[]).map(
    (part) => entries.get(part)?.toString('utf8') ?? '',
  );

const plotOf = (xml: string): string => {
  const bar = /<c:barDir val="(\w+)"/.exec(xml)?.[1];
  if (bar) return bar === 'bar' ? 'bar' : 'column';
  return /<c:(line|area|pie|doughnut)Chart>/.exec(xml)?.[1] ?? 'unknown';
};

/** Parts a real XML parser refuses. */
const malformed = (page: Page, parts: [string, string][]): Promise<string[]> =>
  page.evaluate((list) => {
    const parser = new DOMParser();
    return list
      .filter(([, xml]) => {
        const parsed = parser.parseFromString(xml, 'application/xml');
        return parsed.getElementsByTagName('parsererror').length > 0;
      })
      .map(([name]) => name);
  }, parts);

const BROKEN_XML = [
  '<a>R & D</a>',
  '<a/><b/>',
  '<a b=1 c></a>',
  'junk<a></a>junk',
  '<a>1 < 2</a>',
  '<a><b></a>',
];

const EMU = 9525;
const emu = (frame: { x: number; y: number; w: number; h: number }) => ({
  x: Math.round(frame.x * EMU),
  y: Math.round(frame.y * EMU),
  w: Math.round(frame.w * EMU),
  h: Math.round(frame.h * EMU),
});
type Box = ReturnType<typeof emu>;
interface Drawn {
  tag: string;
  name: string;
  box?: Box;
  reference?: string;
  hidden?: boolean;
}
const near = (a: number, b: number) => Math.abs(a - b) <= 2;
const sameBox = (a: Box | undefined, b: Box) =>
  a !== undefined && near(a.x, b.x) && near(a.y, b.y) && near(a.w, b.w) && near(a.h, b.h);
/** Inside the frame, about its centre, and as large as one of its sides. */
const contained = (a: Box | undefined, b: Box) =>
  a !== undefined &&
  near(a.x + a.w / 2, b.x + b.w / 2) &&
  near(a.y + a.h / 2, b.y + b.h / 2) &&
  a.w <= b.w + 2 &&
  a.h <= b.h + 2 &&
  (near(a.w, b.w) || near(a.h, b.h));

/** What the export report says it did with each object it could not write. */
type Reported = NonNullable<Exported['report']>;

/** The slide parts in show order, one for each slide of the deck. */
function orderProblems(entries: Map<string, Buffer>, deck: DeckDocument): string[] {
  const listed: string[] = pptxReader.slideParts(entries);
  const stored = pptxReader.parts(entries, /^ppt\/slides\/slide\d+\.xml$/).length;
  const once = new Set(listed).size;
  return listed.length === deck.slides.length && once === listed.length && stored === once
    ? []
    : [
        `${listed.length} slides listed (${once} different, ${stored} stored), ${deck.slides.length} in the deck`,
      ];
}

/** How many elements of a slide an object is written as. */
function elementsOf(object: DeckObject, reported: Reported | undefined): number {
  const written = reported?.slides.flatMap((s) => s.objects).find((o) => o.id === object.id);
  // What the report says was left out has no element; a placeholder has one.
  if (written?.status === 'unsupported') return written.fallback ? 1 : 0;
  // A line holds no text, so its label is a second shape.
  const line = object.type === 'shape' && ['line', 'arrow'].includes(object.shape);
  return line && object.type === 'shape' && object.text !== undefined ? 2 : 1;
}

/**
 * Every object of each slide, in show order, against the source deck: how many
 * elements, that none is hidden, grouped, empty or off the slide, its place,
 * and that a picture leads to the pixels of its own asset.
 */
export function drawingProblems(
  entries: Map<string, Buffer>,
  deck: DeckDocument,
  reported?: Reported,
): string[] {
  // Cards in a row are placed by their content, on the web and in PowerPoint alike.
  const resolved = resolveDeck(deck);
  const frames = resolved.slides.map((slide, i) => ({
    objects: arrangeCards(deck.slides[i]?.layout ?? '', slide.objects, resolved.theme.heading),
  }));
  const order: string[] = pptxReader.slideParts(entries);
  const presentation = entries.get('ppt/presentation.xml')?.toString('utf8') ?? '';
  const size = /<p:sldSz cx="(\d+)" cy="(\d+)"/.exec(presentation);
  const [right, bottom] = [Number(size?.[1]), Number(size?.[2])];
  const problems = orderProblems(entries, deck);
  deck.slides.forEach((slide, i) => {
    const part = order[i] ?? '';
    const xml = entries.get(part)?.toString('utf8') ?? '';
    const drawn: Drawn[] = pptxReader.slideShapes(xml);
    const rels = pptxReader.relationships(entries, part);
    if (/<p:sld\b[^>]*\sshow="(0|false)"/.test(xml) && !slide.hidden) {
      problems.push(`${slide.id}: the slide is hidden`);
    }
    // The exporter writes no groups; one could move or hide what it holds.
    if (xml.includes('<p:grpSp>')) problems.push(`${slide.id}: holds a group`);
    const ids = new Set((slide.objects ?? []).map((o) => o.id));
    for (const { name, box, hidden } of drawn) {
      const where = `${slide.id}/${name}`;
      if (hidden) problems.push(`${where}: is hidden`);
      if (!box) continue;
      // The theme's decorations bleed over the edge, but never leave the slide.
      const bleeds = name.startsWith('Decoration ') && !ids.has(name);
      const off = bleeds
        ? box.x >= right || box.y >= bottom || box.x + box.w <= 0 || box.y + box.h <= 0
        : box.x < -2 || box.y < -2 || box.x + box.w > right + 2 || box.y + box.h > bottom + 2;
      if (off) problems.push(`${where}: off the slide at ${JSON.stringify(box)}`);
    }
    const objects = (slide.objects ?? []).filter((o) => !o.hidden);
    const pictures = objects.filter((o) => o.type === 'image' && o.src !== undefined);
    const found = drawn.filter((shape) => shape.tag === 'pic').length;
    if (found !== pictures.length) {
      problems.push(`${slide.id}: ${found} pictures, ${pictures.length} in the deck`);
    }
    for (const object of objects) {
      const where = `${slide.id}/${object.id}`;
      const frame = frames[i]?.objects.find((o) => o.id === object.id)?.frame;
      if (!frame) {
        problems.push(`${where}: no frame`);
        continue;
      }
      const mine = drawn.filter((shape) => shape.name === object.id);
      const expected = elementsOf(object, reported);
      if (mine.length !== expected) {
        problems.push(`${where}: ${mine.length} elements, expected ${expected}`);
        continue;
      }
      if (expected === 0) continue;
      const line = object.type === 'shape' && ['line', 'arrow'].includes(object.shape);
      const flat = { ...frame, y: frame.y + frame.h / 2, h: 0 };
      const box = mine[0]?.box;
      if (!box || box.w <= 0 || (!line && box.h <= 0)) problems.push(`${where}: has no size`);
      const contain = object.type === 'image' && object.fit === 'contain';
      // A table is as tall as its rows, inside its frame.
      const want = emu(line ? flat : frame);
      const rows = object.type === 'table' && box !== undefined && box.h <= want.h + 2;
      const fits = contain
        ? contained(box, emu(frame))
        : sameBox(box, rows ? { ...want, h: box.h } : want);
      if (!fits) problems.push(`${where}: at ${JSON.stringify(box)}`);
      if (object.type === 'image' && object.src !== undefined) {
        const media = entries.get(rels.get(mine[0]?.reference)?.target ?? '');
        const want = pptxReader.pixelData(assetBytes(deck, object.src));
        if (!media || !pptxReader.pixelData(media).equals(want)) {
          problems.push(`${where}: does not lead to its picture`);
        }
      }
    }
  });
  return problems;
}

const assetBytes = (deck: DeckDocument, src: string): Buffer => {
  const asset = deck.assets?.[src.replace(/^asset:/, '')] as { data: string };
  return Buffer.from(asset.data, 'base64');
};

/** Each notes page holds the notes of the slide that leads to it. */
export function notesProblems(entries: Map<string, Buffer>, deck: DeckDocument): string[] {
  const order: string[] = pptxReader.slideParts(entries);
  const linked = (part: string, type: string): string | undefined =>
    (
      [...pptxReader.relationships(entries, part).values()] as { type: string; target: string }[]
    ).find((r) => r.type.endsWith(`/${type}`))?.target;
  return deck.slides.flatMap((slide, i) => {
    const part = order[i] ?? '';
    const page = linked(part, 'notesSlide');
    if (!slide.notes) return page ? [`${slide.id}: has a notes page and no notes`] : [];
    if (!page) return [`${slide.id}: has no notes page`];
    const problems: string[] = [];
    if (linked(page, 'slide') !== part)
      problems.push(`${slide.id}: its notes page leads elsewhere`);
    const text = squash(runs(entries.get(page)?.toString('utf8') ?? ''));
    if (!text.includes(squash(slide.notes))) {
      problems.push(`${slide.id}: its notes page holds other notes`);
    }
    return problems;
  });
}

const OPAQUE = 100_000;
/** An area fill under a fifth opaque cannot be told from the plot behind it. */
const AREA_FILL_FLOOR = 20_000;

/**
 * Each label line runs through its area's cells, follows the areas in index and
 * order, has no markers, is stroked in its area's colour and shares one legend
 * entry with it.
 */
function labelLinesMatch(xml: string, overlay: string, series: object[]): boolean {
  const bodies = (part: string) => part.match(/<c:ser>[\s\S]*?<\/c:ser>/g) ?? [];
  const colour = (body: string, within: RegExp) =>
    within.exec(body)?.[1]?.replace(/<a:alpha val="\d+"\/>/, '');
  // Opacity in thousandths of a percent; a colour without one is opaque.
  const alpha = (body: string, within: RegExp) =>
    Number(/<a:alpha val="(\d+)"\/>/.exec(within.exec(body)?.[1] ?? '')?.[1] ?? OPAQUE);
  const areas = bodies(xml.replace(overlay, ''));
  const lines = bodies(overlay);
  const deleted = [...xml.matchAll(/<c:legendEntry><c:idx val="(\d+)"\/><c:delete val="1"/g)].map(
    (match) => Number(match[1]),
  );
  return (
    JSON.stringify(pptxReader.chartSeries(overlay)) === JSON.stringify(series) &&
    areas.length === lines.length &&
    lines.every((line, n) => {
      const place = lines.length + n;
      const filled = /<c:spPr><a:solidFill>([\s\S]*?)<\/a:solidFill>/;
      const stroked = /<c:spPr><a:ln w="\d+"><a:solidFill>([\s\S]*?)<\/a:solidFill>/;
      const fill = colour(areas[n] ?? '', filled);
      const stroke = colour(line, stroked);
      return (
        line.includes(`<c:idx val="${place}"/><c:order val="${place}"/>`) &&
        line.includes('<c:marker><c:symbol val="none"/></c:marker>') &&
        fill !== undefined &&
        stroke === fill &&
        alpha(line, stroked) === OPAQUE &&
        alpha(areas[n] ?? '', filled) >= AREA_FILL_FLOOR &&
        (!xml.includes('<c:legend>') || deleted.includes(n) !== deleted.includes(place))
      );
    })
  );
}

/** Each slide's charts, followed to their part and workbook. */
export function chartProblems(
  entries: Map<string, Buffer>,
  deck: DeckDocument,
): { problems: string[]; charts: number } {
  const problems: string[] = [];
  let charts = 0;
  const text = (name: string | undefined) => entries.get(name ?? '')?.toString('utf8') ?? '';
  const order: string[] = pptxReader.slideParts(entries);
  deck.slides.forEach((slide, i) => {
    const part = order[i] ?? '';
    const drawn: Drawn[] = pptxReader.slideShapes(text(part));
    const rels = pptxReader.relationships(entries, part);
    for (const object of slide.objects ?? []) {
      if (object.type !== 'chart') continue;
      charts += 1;
      const where = `${slide.id}/${object.id}`;
      const frame = drawn.find((shape) => shape.tag === 'graphicFrame' && shape.name === object.id);
      const chart: string = rels.get(frame?.reference)?.target ?? '';
      const xml = text(chart);
      if (plotOf(xml) !== object.chart) problems.push(`${where}: plot is ${plotOf(xml)}`);
      const categories = object.categories.map(String);
      const last = categories.length + 1;
      const column = (s: number) => String.fromCharCode(66 + s);
      const series = object.series.map((s, n) => ({
        nameCells: `Sheet1!$${column(n)}$1`,
        name: s.name,
        categoryCells: `Sheet1!$A$2:$A$${last}`,
        categories,
        valueCells: `Sheet1!$${column(n)}$2:$${column(n)}$${last}`,
        values: s.values,
      }));
      // An area chart's labels sit on lines through the same cells, over the fills.
      const overlay =
        object.chart === 'area' ? (/<c:lineChart>[\s\S]*<\/c:lineChart>/.exec(xml)?.[0] ?? '') : '';
      if (overlay && !labelLinesMatch(xml, overlay, series)) {
        problems.push(`${where}: its label lines differ from its areas`);
      }
      const cached = pptxReader.chartSeries(xml.replace(overlay, ''));
      if (JSON.stringify(cached) !== JSON.stringify(series)) {
        problems.push(`${where}: chart cache is ${JSON.stringify(cached)}`);
      }
      const cells = Object.fromEntries([
        ...object.series.map((s, n) => [`${column(n)}1`, s.name]),
        ...categories.flatMap((category, r) => [
          [`A${r + 2}`, category],
          ...object.series.map((s, n) => [`${column(n)}${r + 2}`, s.values[r]]),
        ]),
      ]);
      const links = [...pptxReader.relationships(entries, chart).values()] as { target: string }[];
      const book = entries.get(links.find((l) => l.target.endsWith('.xlsx'))?.target ?? '');
      const sheet = book
        ? pptxReader.unzip(book).get('xl/worksheets/sheet1.xml')?.toString('utf8')
        : '';
      const stored = pptxReader.sheetCells(sheet ?? '');
      const sorted = (map: object) => JSON.stringify(Object.entries(map).sort());
      if (sorted(stored) !== sorted(cells)) {
        problems.push(`${where}: workbook holds ${JSON.stringify(stored)}`);
      }
    }
  });
  const parts = pptxReader.parts(entries, /^ppt\/charts\/chart\d+\.xml$/).length;
  if (parts !== charts) problems.push(`${parts} chart parts for ${charts} charts`);
  return { problems, charts };
}

const seriesNames = (deck: DeckDocument, slideId: string): string[] =>
  (deck.slides.find((slide) => slide.id === slideId)?.objects ?? []).flatMap((object) =>
    object.type === 'chart' ? object.series.map((series) => series.name) : [],
  );

/** Damage copies of the export, and each comparison must report it. */
function proveDamageFails(
  entries: Map<string, Buffer>,
  deck: DeckDocument,
  reported: Reported | undefined,
): void {
  const order: string[] = pptxReader.slideParts(entries);
  const slide = (id: string) => order[deck.slides.findIndex((s) => s.id === id)] as string;
  const rels = (part: string) => part.replace(/([^/]*)$/, '_rels/$1.rels');
  const chartOf = (id: string): string => {
    const drawn: Drawn[] = pptxReader.slideShapes(String(entries.get(slide(id))));
    const frame = drawn.find((shape) => shape.tag === 'graphicFrame');
    return pptxReader.relationships(entries, slide(id)).get(frame?.reference)?.target;
  };
  const damage = (
    report: (copy: Map<string, Buffer>) => unknown[],
    what: string,
    part: string,
    from: RegExp,
    to: string,
  ) => {
    const before = String(entries.get(part));
    const after = before.replace(from, to);
    expect(after, `${what}: nothing to damage`).not.toBe(before);
    expect(report(new Map(entries).set(part, Buffer.from(after))), what).not.toEqual([]);
  };
  const drawing = (copy: Map<string, Buffer>) => drawingProblems(copy, deck, reported);
  const charting = (copy: Map<string, Buffer>) => chartProblems(copy, deck).problems;
  const named = (id: string) => new RegExp(`(<p:cNvPr id="\\d+" name="${id}")`);
  const moved = (id: string) =>
    new RegExp(`(<p:cNvPr id="\\d+" name="${id}"[\\s\\S]*?<a:off x=")\\d+`);
  damage(drawing, 'a missing picture', slide('story'), /<p:pic>[\s\S]*?<\/p:pic>/, '');
  damage(drawing, 'a moved picture', slide('story'), moved('story-image'), '$10');
  damage(drawing, 'another picture', rels(slide('story')), /media\/image\d+/, 'media/image2');
  damage(drawing, 'a missing shape', slide('shapes'), /<p:cxnSp>[\s\S]*?<\/p:cxnSp>/, '');
  damage(drawing, 'a hidden text box', slide('cover'), named('cover-title'), '$1 hidden="1"');
  damage(drawing, 'a text box off the slide', slide('cover'), moved('cover-title'), '$199999999');
  damage(drawing, 'a moved text box', slide('cover'), moved('cover-title'), '$112345');
  damage(
    drawing,
    'a hidden table',
    slide('plan-table'),
    named('plan-table-table'),
    '$1 hidden="1"',
  );
  damage(drawing, 'a chart off the slide', slide('column'), moved('column-chart'), '$199999999');
  damage(drawing, 'a hidden slide', slide('cover'), /<p:sld /, '<p:sld show="0" ');
  const [first, second] = [
    ...String(entries.get('ppt/presentation.xml')).matchAll(/<p:sldId id="\d+" r:id="(rId\d+)"/g),
  ].map((m) => m[1] as string);
  const swap = new RegExp(`r:id="${first}"([\\s\\S]*?)r:id="${second}"`);
  damage(
    drawing,
    'two slides swapped',
    'ppt/presentation.xml',
    swap,
    `r:id="${second}"$1r:id="${first}"`,
  );
  const entry = new RegExp(`<p:sldId id="\\d+" r:id="${second}"/>`);
  damage(drawing, 'a slide left out of the list', 'ppt/presentation.xml', entry, '');
  damage(charting, 'a wrong cached value', chartOf('column'), /<c:v>12<\/c:v>/, '<c:v>85</c:v>');
  // The second series is named after a word that differs by language.
  const series = new RegExp(`<c:v>${seriesNames(deck, 'column')[1]}</c:v>`);
  damage(charting, 'another series name', chartOf('column'), series, '<c:v>x</c:v>');
  // The pie's workbook in place of the column chart's: the cache stays right.
  const book = String(entries.get(rels(chartOf('pie')))).match(/Target="([^"]+\.xlsx)"/)?.[1] ?? '';
  damage(charting, 'another workbook', rels(chartOf('column')), /[^"]+\.xlsx/, book);
  const area = chartOf('area');
  const inLines = (rest: string) => new RegExp(`(<c:lineChart>[\\s\\S]*?${rest}`);
  const line = (what: string, from: RegExp, to: string) => damage(charting, what, area, from, to);
  line('a wrong label line value', inLines('<c:v>)12<'), '$185<');
  line('a label line out of order', inLines('<c:order val=")2"'), '$13"');
  line('a label line in another colour', inLines('<a:schemeClr val=")accent1'), '$1accent2');
  line(
    'an unseen label line',
    inLines('<a:ln w="\\d+">)<a:solidFill>'),
    '$1<a:noFill/><a:solidFill>',
  );
  line('a clear label line', inLines('<a:schemeClr val="accent1">)'), '$1<a:alpha val="0"/>');
  const fillAlpha = /(<c:areaChart>[\s\S]*?<a:alpha val=")\d+/;
  line('a clear area fill', fillAlpha, '$10');
  line('a barely filled area', fillAlpha, '$115000');
  line('a name twice in the legend', /<c:legendEntry>[\s\S]*?<\/c:legendEntry>/, '');
  const layout = /<Relationship [^>]*slideLayout[^>]*\/>/;
  const lacking = (copy: Map<string, Buffer>) => pptxReader.missingRelationships(copy) as string[];
  expect(lacking(entries)).toEqual([]);
  damage(lacking, 'a slide without its layout', rels(slide('cover')), layout, '');
}

/** A link, a run or a box of text spoiled in any of these ways is reported. */
function proveTextDamageFails(
  entries: Map<string, Buffer>,
  deck: DeckDocument,
  links: Link[],
): void {
  const order: string[] = pptxReader.slideParts(entries);
  const slide = (id: string) => order[deck.slides.findIndex((s) => s.id === id)] as string;
  const rels = (part: string) => part.replace(/([^/]*)$/, '_rels/$1.rels');
  const damage = (
    report: (copy: Map<string, Buffer>) => string[],
    what: string,
    part: string,
    from: RegExp,
    to: string,
  ) => {
    const before = String(entries.get(part));
    const after = before.replace(from, to);
    expect(after, `${what}: nothing to damage`).not.toBe(before);
    const fresh = report(new Map(entries).set(part, Buffer.from(after)));
    const known = report(entries);
    expect(
      fresh.filter((problem) => !known.includes(problem)),
      what,
    ).not.toEqual([]);
  };
  const linked = (copy: Map<string, Buffer>) => pptxLinkProblems(copy, deck, links);
  const sources = slide('sources');
  const click = /<a:hlinkClick [^>]*\/>/g;
  damage(linked, 'links removed', sources, click, '');
  damage(linked, 'another address', rels(sources), /example\.com\/method/, 'example.org/method');
  damage(
    linked,
    'another slide',
    rels(sources),
    /Target="(?:\.\.\/slides\/)?slide2\.xml"/,
    'Target="slide1.xml"',
  );
  damage(linked, 'a jump that is no jump', sources, / action="ppaction:\/\/hlinksldjump"/, '');
  const runs = (copy: Map<string, Buffer>) => runProblems(copy, deck);
  const cover = slide('cover');
  const fill = /(<a:rPr [^>]*>)<a:solidFill>[\s\S]*?<\/a:solidFill>/;
  damage(runs, 'a run without fill', cover, fill, '$1<a:noFill/>');
  damage(runs, 'a run with no colour', cover, fill, '$1');
  damage(
    runs,
    'a clear run',
    cover,
    fill,
    '$1<a:solidFill><a:srgbClr val="000000"><a:alpha val="0"/></a:srgbClr></a:solidFill>',
  );
  damage(runs, 'a run too small to read', cover, /(<a:rPr [^>]*?sz=")\d+/, '$1100');
  const table = slide('plan-table');
  damage(runs, 'a table run too small', table, /(<a:tbl>[\s\S]*?<a:rPr [^>]*?sz=")\d+/, '$11000');
  const heights = (copy: Map<string, Buffer>) => heightProblems(copy, deck);
  const breaks = '<a:br/>'.repeat(60);
  damage(heights, 'a text box overfilled', cover, /<a:r>/, `${breaks}<a:r>`);
  damage(heights, 'a table overfilled', table, /(<a:tbl>[\s\S]*?)<a:r>/, `$1${breaks}<a:r>`);
}

/** A link taken away, or pointed elsewhere, on the page must be reported. */
async function proveLinksFail(page: Page, links: Link[]): Promise<void> {
  for (const link of links) {
    expect(await show(page, link.slide)).toBe(true);
    for (const href of [null, '#s-cover']) {
      await page.evaluate(
        ([object, words, to]) => {
          const anchor = [...document.querySelectorAll(`#ak-o-${object} a`)].find(
            (a) => a.textContent === words,
          );
          if (!anchor) return;
          anchor.setAttribute('data-dm-was', anchor.getAttribute('href') ?? '');
          if (to === null) anchor.removeAttribute('href');
          else anchor.setAttribute('href', to as string);
        },
        [link.object, link.words, href] as const,
      );
      expect(await htmlLinkProblems(page, [link]), `${link.words} -> ${href}`).not.toEqual([]);
      await page.evaluate(() => {
        for (const anchor of document.querySelectorAll('[data-dm-was]')) {
          anchor.setAttribute('href', anchor.getAttribute('data-dm-was') ?? '');
          anchor.removeAttribute('data-dm-was');
        }
      });
    }
  }
}

/** A column too narrow for a word, and a figure too narrow for its unit. */
async function proveWrapFails(page: Page, deck: DeckDocument): Promise<void> {
  // Give one element, the box of an object or the holder of a figure, room for
  // its words on one line and then almost none, so a deck that already wraps
  // there cannot hide whether the narrowing is seen.
  const squeeze = async (slideId: string, object: string, text: string | null) => {
    const objects = deck.slides.find((s) => s.id === slideId)?.objects ?? [];
    expect(await show(page, slideId)).toBe(true);
    const resize = (width: string, wrap: string) =>
      page.evaluate(
        ([id, value, to, space]) => {
          const box = document.getElementById(id as string) as HTMLElement;
          const held = value
            ? [...box.querySelectorAll<HTMLElement>('*')]
                .reverse()
                .find((element) => element.textContent?.trim() === value)
            : box;
          if (!held) return undefined;
          const was = held.style.cssText;
          Object.assign(held.style, { width: to, whiteSpace: space, display: 'block' });
          return was;
        },
        [`ak-o-${object}`, text, width, wrap] as const,
      );
    const was = await resize('60em', 'nowrap');
    const roomy = await wrapProblems(page, objects);
    await resize('1.5em', 'normal');
    const found = (await wrapProblems(page, objects)).filter((p) => !roomy.includes(p));
    await page.evaluate(
      ([id, value, css]) => {
        const box = document.getElementById(id as string) as HTMLElement;
        const held = value
          ? [...box.querySelectorAll<HTMLElement>('*')]
              .reverse()
              .find((element) => element.textContent?.trim() === value)
          : box;
        if (held) held.style.cssText = css as string;
      },
      [`ak-o-${object}`, text, was ?? ''] as const,
    );
    return found;
  };
  expect(await squeeze('cover', 'cover-title', null), 'cut words go unnoticed').not.toEqual([]);
  expect(
    (await squeeze('half-stats', 'half-stats-block', '40 ms')).filter((p) => p.includes('figure')),
    'a wrapped figure goes unnoticed',
  ).not.toEqual([]);
}

/** Two notes pages given to each other's slides must both be reported. */
function proveNotesDamageFails(entries: Map<string, Buffer>, deck: DeckDocument): void {
  const order: string[] = pptxReader.slideParts(entries);
  const noted = deck.slides.flatMap((s, i) => (s.notes ? [order[i] as string] : []));
  const [one, other] = noted.map((part) => part.replace(/([^/]*)$/, '_rels/$1.rels'));
  expect(other, 'two slides with notes are needed to swap them').toBeDefined();
  const page = /notesSlide\d+\.xml/;
  const [a, b] = [one, other].map((part) => String(entries.get(part as string)));
  const copy = new Map(entries)
    .set(one as string, Buffer.from((a as string).replace(page, page.exec(b as string)?.[0] ?? '')))
    .set(
      other as string,
      Buffer.from((b as string).replace(page, page.exec(a as string)?.[0] ?? '')),
    );
  expect(notesProblems(copy, deck), 'swapped notes go unnoticed').not.toEqual([]);
}

export async function checkPptx(lang: Lang, page: Page): Promise<void> {
  const ids = ['export', 'core-editable', 'chart-data', 'edited', 'notes-policy', 'privacy'];
  needs(
    'pptx',
    ids.map((id) => `pptx.${id}`),
  );
  const deck = shown(source(lang));
  const charts = objectsOf(deck).flatMap((o) => (o.type === 'chart' ? [o] : []));
  const row = (name: string, run: () => Promise<string>) =>
    check(`pptx.${name}`, undefined, run, lang);
  await row('export', async () => {
    const { bytes, report } = await exportPptx(lang);
    expect(pptxReader.packageProblems(bytes)).toEqual([]);
    const parts: [string, string][] = pptxReader.xmlParts(bytes);
    expect(await malformed(page, parts)).toEqual([]);
    const broken = BROKEN_XML.map((xml): [string, string] => [xml, xml]);
    expect(await malformed(page, broken), 'the parser accepts damage').toEqual(BROKEN_XML);
    const entries: Map<string, Buffer> = pptxReader.unzip(bytes);
    expect(drawingProblems(entries, deck, report), 'slides and objects').toEqual([]);
    const links = linksOf(deck);
    expect(pptxLinkProblems(entries, deck, links), 'links').toEqual([]);
    expect(runProblems(entries, deck), 'text runs').toEqual([]);
    proveDamageFails(entries, deck, report);
    proveTextDamageFails(entries, deck, links);
    expect(heightProblems(entries, deck), 'text taller than its box').toEqual([]);
    return `${lang}: ${deck.slides.length} slides, ${parts.length} XML parts parsed, ${bytes.length} bytes, report ${JSON.stringify(report?.summary)}`;
  });
  await row('core-editable', async () => {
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
        if (object.type !== 'text' && object.type !== 'table') continue;
        for (const value of textsOf(object)) {
          expect(text.includes(squash(value)), `${slide.id}/${object.id} as text`).toBe(true);
        }
      }
    });
    return `${lang}: ${core.length} text, table and chart objects native and editable by structure`;
  });
  await row('chart-data', async () => {
    const entries: Map<string, Buffer> = pptxReader.unzip((await exportPptx(lang)).bytes);
    const count = chartProblems(entries, deck);
    expect(count.problems).toEqual([]);
    return `${lang}: ${count.charts} charts, each on its slide with its categories, series names and values in order, in the chart cache and cell by cell in its workbook`;
  });
  await row('edited', async () => {
    const edited = editedDeck(lang);
    const all = async (text: string) => {
      const { bytes } = await exportPptx(lang, {}, text);
      return squash(slideXml(pptxReader.unzip(bytes)).map(runs).join(''));
    };
    const before = await all(source(lang));
    const after = await all(edited.text);
    for (const value of [edited.hand, edited.agent]) {
      expect(before, `"${value}" before the edit`).not.toContain(squash(value));
      expect(after, `"${value}" in the export`).toContain(squash(value));
    }
    return `${lang}: the hand edit and the scoped update are both in the slide text`;
  });
  await row('notes-policy', async () => {
    const notes = /^ppt\/notesSlides\/notesSlide\d+\.xml$/;
    const plain = pptxReader.unzip((await exportPptx(lang)).bytes);
    expect(pptxReader.parts(plain, notes)).toEqual([]);
    const withNotes = pptxReader.unzip((await exportPptx(lang, { notes: true })).bytes);
    // The audience deck holds no notes, so they are read from the source.
    const whole = load(source(lang));
    const visible = { ...whole, slides: whole.slides.filter((s) => !s.hidden) };
    const expected = visible.slides.filter((s) => s.notes).length;
    const found: string[] = pptxReader.parts(withNotes, notes);
    expect(expected, 'the deck has speaker notes').toBeGreaterThan(1);
    expect(found).toHaveLength(expected);
    expect(notesProblems(withNotes, visible)).toEqual([]);
    proveNotesDamageFails(withNotes, visible);
    const hidden = pptxReader.unzip(
      (await exportPptx(lang, { notes: true, includeHidden: true })).bytes,
    );
    expect(orderProblems(hidden, whole)).toEqual([]);
    expect(notesProblems(hidden, whole)).toEqual([]);
    return `${lang}: no notes by default, ${expected} notes pages on request, each with its own slide's notes, hidden slides on request`;
  });
  await row('privacy', async () => {
    expectNoCanary(pptxReader.packageText((await exportPptx(lang)).bytes), `${lang} PPTX`);
    const full = await exportPptx(lang, { notes: true, includeHidden: true });
    const text = pptxReader.packageText(full.bytes);
    expect(text).toContain(CANARIES.notes);
    expect(text).toContain(CANARIES.hiddenSlide);
    return `${lang}: no canary in any part of the audience package (search proven on the full one)`;
  });
}

// ---------------------------------------------------------------- files to sign

/** Every file a person is asked to test, for the features in this tree. */
async function signable(): Promise<[string, Buffer][]> {
  const files: [string, Buffer][] = [];
  for (const [kind, names] of Object.entries(GENERATED as Record<string, string[]>)) {
    if (!features[kind === 'html' ? 'player' : 'pptx']) continue;
    for (const name of names) {
      const lang = name.startsWith('matrix-vi') ? 'vi' : 'en';
      const bytes =
        kind === 'html'
          ? Buffer.from((await compile(source(lang))).html)
          : Buffer.from((await exportPptx(lang, { notes: name.includes('-notes') })).bytes);
      files.push([name, bytes]);
    }
  }
  return files;
}

/**
 * Write the files a person signs and record their hashes, so a signature names
 * the bytes it was made with. Files that differ between two runs get no hash.
 */
export async function checkOutput(): Promise<void> {
  const first = await signable();
  const again = await signable();
  const differing = first.filter(([, bytes], i) => !bytes.equals(again[i]?.[1] as Buffer));
  const dir = process.env.DECK_MATRIX_FILES;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    for (const [name, bytes] of first) {
      if (differing.some(([other]) => other === name)) continue;
      // A link or file already there is refused, not written through.
      writeFileSync(join(dir, name), bytes, { flag: 'wx' });
      append('files.jsonl', { name, sha256: createHash('sha256').update(bytes).digest('hex') });
    }
  }
  needs('player', ['output.deterministic']);
  needs('pptx', ['output.deterministic']);
  await check('output.deterministic', undefined, () => {
    expect(differing.map(([name]) => name)).toEqual([]);
    return `${first.length} files byte-equal when generated twice`;
  });
}
