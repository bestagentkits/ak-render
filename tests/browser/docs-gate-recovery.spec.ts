/**
 * Nothing a person wrote is lost or described wrongly around drafts, restores
 * and storage that fails, and the states of the page that show it are usable.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test';
import { stringify } from 'yaml';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { browserWorkspace } from './browser-workspace.js';
import {
  diskContent,
  downloaded,
  fakeFileSystem,
  offlineContext,
  ready,
  setMode,
  useGateEngine,
} from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-recovery');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

type Locale = 'en' | 'vi';

const spec = (locale: Locale = 'en') => ({
  version: 1,
  meta: { title: 'Note', locale },
  blocks: [{ type: 'text', id: 'intro', text: 'First.' }],
});

let counter = 0;
function file(locale: Locale = 'en'): string {
  counter += 1;
  const path = join(workspace.dir(), `recovery-${counter}.html`);
  writeFileSync(path, compileEditable(spec(locale), { editorCompiler: bundle }).html, 'utf8');
  return path;
}

async function visit(target: Page, path: string): Promise<void> {
  await target.goto(`file://${path}`);
  await ready(target);
}

async function type(target: Page, words: string): Promise<void> {
  const edit = target.locator('.ak-ed-bar [data-action="edit"]');
  if ((await edit.getAttribute('aria-pressed')) !== 'true') await setMode(target, 'edit');
  await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
  await target.keyboard.press('End');
  await target.keyboard.type(words);
}

const kept = (target: Page) =>
  expect(target.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');

/** Everything this browser keeps of drafts and snapshots, as text. */
const stored = (target: Page) =>
  target.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ak-render-documents');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const all = (store: string) =>
      new Promise<unknown[]>((resolve) => {
        const request = db.transaction(store).objectStore(store).getAll();
        request.onsuccess = () => resolve(request.result);
      });
    const out = { drafts: await all('drafts'), snapshots: await all('snapshots') };
    db.close();
    return { drafts: JSON.stringify(out.drafts), snapshots: JSON.stringify(out.snapshots) };
  });

const card = (target: Page) => target.locator('.ak-ed-recover');
const restoreDraft = (target: Page) =>
  card(target).getByRole('button', { name: /Restore draft|Khôi phục bản nháp/u });

async function twoTabs(browser: Browser) {
  const path = file();
  const { context, page: first } = await offlineContext(browser);
  await visit(first, path);
  await type(first, ' EARLY.');
  await kept(first);
  const second = await context.newPage();
  await visit(second, path);
  await expect(card(second)).toBeVisible();
  return { context, path, first, second };
}

async function later(context: BrowserContext, path: string) {
  const page = await context.newPage();
  await visit(page, path);
  return page;
}

test('restoring a draft takes what its tab has typed since, and keeps its record', async ({
  browser,
}) => {
  const { context, path, first, second } = await twoTabs(browser);
  await type(first, ' LATERWORDS.');
  await expect.poll(async () => (await stored(first)).drafts).toContain('LATERWORDS');

  await restoreDraft(second).click();
  await expect(card(second)).toBeHidden();
  await expect(second.locator('.ak-ed-doc')).toContainText('LATERWORDS');
  await kept(second);
  // The first tab is still open: its record stays.
  await type(first, ' LASTWORDS.');
  await expect.poll(async () => (await stored(first)).drafts).toContain('LASTWORDS');
  first.on('dialog', (dialog) => void dialog.accept());
  await first.close({ runBeforeUnload: true });
  const third = await later(context, path);
  await expect.poll(async () => (await stored(third)).drafts).toContain('LASTWORDS');
  await context.close();
});

test('a tab whose record was removed elsewhere writes it again', async ({ browser }) => {
  const { context, first, second } = await twoTabs(browser);
  await card(second).getByRole('button', { name: 'Discard', exact: true }).click();
  await card(second)
    .getByRole('button', { name: /discard/iu })
    .click();
  await expect(card(second)).toBeHidden();
  // The status of the first tab says the draft is kept, so it has to be.
  await expect
    .poll(async () => (await stored(second)).drafts, { timeout: 8000 })
    .toContain('EARLY');
  await kept(first);
  await context.close();
});

/** Hold the lock every record write waits for, until `release` runs. */
async function holdStorage(context: BrowserContext, path: string) {
  const holder = await context.newPage();
  await holder.goto(`file://${path}`);
  await ready(holder);
  await holder.evaluate(
    () =>
      new Promise<void>((taken) => {
        void navigator.locks.request('ak-render-media', () => {
          taken();
          return new Promise<void>((release) => {
            Object.assign(window, { release });
          });
        });
      }),
  );
  return () => holder.evaluate(() => (window as unknown as { release: () => void }).release());
}

for (const way of ['file', 'snapshot', 'draft'] as const) {
  test(`the editor is read-only while a ${way} restore waits for storage`, async ({ browser }) => {
    const path = file();
    const { context, page } = await offlineContext(browser);
    await visit(page, path);
    await type(page, ' Before.');
    if (way !== 'draft') {
      await page.getByRole('button', { name: 'History' }).click();
      await page.locator('.ak-ed-snap-form input').fill('One');
      await page.getByRole('button', { name: 'Save snapshot' }).click();
      await expect(page.locator('.ak-ed-panel-message')).toContainText('One');
      await page.getByRole('button', { name: 'History' }).click();
      await type(page, ' Since.');
    }
    await kept(page);
    let target = page;
    if (way === 'draft') {
      target = await context.newPage();
      await visit(target, path);
      await setMode(target, 'edit');
    }
    const release = await holdStorage(context, path);
    await target.bringToFront();
    if (way === 'draft') await restoreDraft(target).click();
    else {
      await target.getByRole('button', { name: 'History' }).click();
      const row = target.locator('.ak-ed-snap', {
        hasText: way === 'file' ? 'File on disk' : 'One',
      });
      await row.first().getByRole('button', { name: 'Restore', exact: true }).click();
      await row.first().locator('.ak-ed-confirm .ak-ed-btn--primary').click();
    }
    const doc = target.locator('.ak-ed-doc');
    await expect(doc).toHaveAttribute('contenteditable', 'false');
    await expect(target.locator('.ak-ed-status')).toContainText('Restoring');
    // The recovery card can cover the block, so the keys go in by focus.
    await doc.evaluate((element) => (element as HTMLElement).focus());
    await target.keyboard.type(' TYPED-DURING.');
    await target.keyboard.press('ControlOrMeta+Shift+Backspace');
    await expect(doc.locator('[data-block-id="intro"]')).toHaveCount(1);
    await expect(doc).not.toContainText('TYPED-DURING');
    await release();
    await expect(doc).toHaveAttribute('contenteditable', 'true');
    await expect(doc).toContainText(way === 'file' ? 'First.' : 'First. Before.');
    await context.close();
  });
}

test('not now hides the card for this visit, and History still lists the draft', async ({
  browser,
}) => {
  const path = file();
  const { context, page } = await offlineContext(browser);
  await visit(page, path);
  await type(page, ' PRECIOUS.');
  await kept(page);
  await page.reload();
  await ready(page);
  await card(page).getByRole('button', { name: 'Not now' }).click();
  await expect(card(page)).toBeHidden();
  await page.getByRole('button', { name: 'History' }).click();
  const row = page.locator('.ak-ed-snap[data-kind="draft"]');
  await expect(row).toHaveCount(1);
  await page.reload();
  await ready(page);
  await expect(card(page)).toBeVisible();
  await card(page).getByRole('button', { name: 'Not now' }).click();
  await page.getByRole('button', { name: 'History' }).click();
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await row.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
  await expect(page.locator('.ak-ed-doc')).toContainText('PRECIOUS');
  await context.close();
});

test('in Docs Studio a draft set aside comes back, including one hidden before', async ({
  page,
}) => {
  const root = join(workspace.dir(), 'studio-later');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'note.yaml'), stringify(spec()));
  const studio = await startDocsStudio({ root, editorCompiler: bundle });
  try {
    page.on('dialog', (dialog) => void dialog.accept());
    await page.goto(studio.url);
    await page.locator('.doc').first().dispatchEvent('click');
    const frame = page.frameLocator('#frame-host iframe');
    await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' PRECIOUS.');
    await expect(frame.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
    await page.reload();
    await frame.locator('.ak-ed-recover').getByRole('button', { name: 'Not now' }).click();
    // What an earlier version wrote to hide a draft for good.
    await frame.locator('body').evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open('ak-render-documents');
        request.onsuccess = () => resolve(request.result);
      });
      const drafts = await new Promise<{ key: string; savedAt: string }[]>((resolve) => {
        const request = db.transaction('drafts').objectStore('drafts').getAll();
        request.onsuccess = () => resolve(request.result);
      });
      localStorage.setItem(
        'ak-render:drafts-put-off',
        JSON.stringify(drafts.map((draft) => `${draft.key}|${draft.savedAt}`)),
      );
    });
    await page.reload();
    const card = frame.locator('.ak-ed-recover');
    await card.getByRole('button', { name: 'Restore draft' }).click();
    await expect(frame.locator('.ak-ed-doc')).toContainText('PRECIOUS');
  } finally {
    await studio.close();
  }
});

/** Make every IndexedDB transaction fail once `window.broken` is set. */
async function breakable(target: Page): Promise<void> {
  await target.addInitScript(() => {
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if ((window as unknown as { broken?: boolean }).broken)
        throw new DOMException('gone', 'InvalidStateError');
      return original.apply(this, args);
    };
  });
}

const WORDS = {
  en: {
    asked: 'changed on disk',
    history: 'History cannot be read',
    overwrite: 'Overwrite',
    notStored: 'was not copied into this browser. It is still in the file',
    unverified: 'did not verify',
    inTab: 'only while this tab is open',
    saveSnapshot: 'Save snapshot',
    open: 'History',
  },
  vi: {
    asked: 'đã thay đổi trên đĩa',
    history: 'Hiện không đọc được lịch sử',
    overwrite: 'Ghi đè',
    notStored: 'chưa được chép vào trình duyệt',
    unverified: 'không xác minh được',
    inTab: 'chỉ được giữ khi thẻ này còn mở',
    saveSnapshot: 'Lưu ảnh chụp',
    open: 'Lịch sử',
  },
} as const;

/** Open a page, save it once through the picker, and change the file behind it. */
async function conflicted(browser: Browser, locale: Locale, colorScheme?: 'light' | 'dark') {
  const path = file(locale);
  const { context, page } = await offlineContext(
    browser,
    colorScheme === undefined ? {} : { colorScheme },
  );
  await fakeFileSystem(page);
  await breakable(page);
  await visit(page, path);
  await type(page, ' One.');
  const name = path.split('/').at(-1) as string;
  await page.locator('.ak-ed-save').click();
  await expect.poll(() => diskContent(page, name)).toContain('One.');
  await page.evaluate(
    ([file_, other]) => {
      (window as unknown as { gateDisk: Record<string, string> }).gateDisk[file_ as string] =
        other as string;
    },
    [name, readFileSync(path, 'utf8')],
  );
  await type(page, ' Two.');
  return { context, page };
}

for (const locale of ['en', 'vi'] as const) {
  test(`the overwrite question appears when history cannot be read, ${locale}`, async ({
    browser,
  }) => {
    const { context, page } = await conflicted(browser, locale);
    await page.evaluate(() => Object.assign(window, { broken: true }));
    await page.locator('.ak-ed-save').click();
    const question = page.locator('#ak-ed-save-confirm');
    await expect(question).toContainText(WORDS[locale].asked);
    await expect(page.locator('#ak-ed-save-menu')).toContainText(WORDS[locale].history);
    await expect(page.locator('.ak-ed-save-check')).toBeDisabled();
    await context.close();
  });

  test(`a snapshot kept in the tab only says so, ${locale}`, async ({ browser }) => {
    const { context, page } = await offlineContext(browser);
    await page.addInitScript(() => {
      for (const name of ['indexedDB', 'localStorage'])
        Object.defineProperty(window, name, {
          get() {
            throw new DOMException('denied', 'SecurityError');
          },
        });
    });
    await visit(page, file(locale));
    await type(page, ' One.');
    await page.locator('[data-action="history"]').click();
    await page.getByRole('button', { name: WORDS[locale].saveSnapshot }).click();
    await expect(page.locator('.ak-ed-panel-message')).toContainText(WORDS[locale].inTab);
    await context.close();
  });

  test(`history that could not be stored is not called damaged, ${locale}`, async ({ browser }) => {
    const path = file(locale);
    const source = await offlineContext(browser);
    await visit(source.page, path);
    await type(source.page, ' One.');
    await source.page.locator('[data-action="history"]').click();
    await source.page.getByRole('button', { name: WORDS[locale].saveSnapshot }).click();
    await expect(source.page.locator('.ak-ed-snap-hash')).toHaveCount(1);
    await source.page.locator('[data-action="history"]').click();
    await source.page.locator('.ak-ed-save-group [data-action="more"]').click();
    await source.page.locator('.ak-ed-save-check').check();
    const copy = await downloaded(source.page, () =>
      source.page.locator('#ak-ed-save-menu .ak-ed-save-item').nth(1).locator('button').click(),
    );
    await source.context.close();
    counter += 1;
    const exported = join(workspace.dir(), `exported-${counter}.html`);
    writeFileSync(exported, copy.html, 'utf8');
    const { context, page } = await offlineContext(browser);
    await page.addInitScript(() => {
      const original = IDBObjectStore.prototype.add;
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name === 'snapshots') throw new DOMException('full', 'QuotaExceededError');
        return original.apply(this, args);
      };
    });
    await visit(page, exported);
    const status = page.locator('.ak-ed-status');
    await expect(status).toContainText(WORDS[locale].notStored);
    await expect(status).not.toContainText(WORDS[locale].unverified);
    await context.close();
  });
}

/** WCAG contrast of an element's text on its own background. */
const contrast = (target: Page, selector: string) =>
  target.locator(selector).evaluate((element) => {
    const canvas = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    }) as CanvasRenderingContext2D;
    const light = (colour: string) => {
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
        const c = value / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const style = getComputedStyle(element);
    const [high, low] = [light(style.color), light(style.backgroundColor)].sort(
      (a, b) => b - a,
    ) as [number, number];
    return (high + 0.05) / (low + 0.05);
  });

for (const colorScheme of ['light', 'dark'] as const) {
  test(`Overwrite can be read, ${colorScheme}`, async ({ browser }) => {
    const { context, page } = await conflicted(browser, 'en', colorScheme);
    await page.locator('.ak-ed-save').click();
    const overwrite = '#ak-ed-save-confirm .ak-ed-btn--danger';
    await expect(page.locator(overwrite)).toBeVisible();
    expect(await contrast(page, overwrite)).toBeGreaterThanOrEqual(4.5);
    await context.close();
  });
}

for (const locale of ['en', 'vi'] as const) {
  for (const width of [768, 1024]) {
    test(`with touch the toolbar is two rows at ${width}px, ${locale}`, async ({ browser }) => {
      const { context, page } = await offlineContext(browser, {
        viewport: { width, height: 900 },
        hasTouch: true,
      });
      await visit(page, file(locale));
      await type(page, ' One.');
      await kept(page);
      const layout = await page.locator('.ak-ed-bar').evaluate((bar) => {
        const middles = [...bar.querySelectorAll('button, .ak-ed-status')]
          .map((element) => element.getBoundingClientRect())
          .filter((box) => box.width > 0)
          .map((box) => ({ y: box.top + box.height / 2, left: box.left, right: box.right }));
        const rows: number[] = [];
        for (const { y } of middles) if (!rows.some((row) => Math.abs(row - y) < 20)) rows.push(y);
        return {
          rows: rows.length,
          outside: middles.filter((box) => box.left < 0 || box.right > window.innerWidth).length,
        };
      });
      expect(layout).toEqual({ rows: 2, outside: 0 });
      await page.locator('[data-action="history"]').click();
      const save = await page
        .getByRole('button', { name: WORDS[locale].saveSnapshot })
        .boundingBox();
      expect(save?.height).toBeGreaterThanOrEqual(44);
      await context.close();
    });
  }
}
