import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';

// A long `data:` string stands for embedded media.
const PHOTO = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(200)}`;
const HTML = compile(
  {
    version: 1,
    meta: { title: 'Cleared storage', locale: 'en' },
    blocks: [
      { type: 'hero', title: 'Cleared storage' },
      { type: 'text', id: 'intro', text: 'Photos of the launch.' },
      { type: 'text', id: 'photo', text: PHOTO },
    ],
  },
  { editable: true },
).html;
// A secure origin, so the page holds Web Locks and CDP can clear its storage.
const ORIGIN = 'https://ak.test';

type Editor = {
  akEditor: {
    history: () => { ready: boolean; draft: { state: string } };
    flushDraft: () => Promise<void>;
    spec: () => { blocks: Array<{ id?: string; text?: unknown }> };
  };
};

async function open(page: Page): Promise<void> {
  await page
    .context()
    .route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: HTML }),
    );
  await page.goto(`${ORIGIN}/notes.html`);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as Editor).akEditor.history().ready))
    .toBe(true);
}

const draftState = (page: Page) =>
  page.evaluate(() => (window as unknown as Editor).akEditor.history().draft.state);

async function type(page: Page, text: string): Promise<void> {
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  if ((await edit.getAttribute('aria-pressed')) !== 'true') await edit.click();
  await page.locator('.ak-ed-doc [data-block-id="intro"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  await page.evaluate(() => (window as unknown as Editor).akEditor.flushDraft());
}

async function saveSnapshot(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'History' }).click();
  const panel = page.getByRole('dialog', { name: 'History' });
  await panel.getByRole('textbox', { name: 'Snapshot name' }).fill(name);
  await panel.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(panel.locator('.ak-ed-snaps')).toContainText(name);
  await panel.getByRole('button', { name: 'Close' }).click();
}

const clearAssetRows = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ak-render-documents');
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('assets', 'readwrite');
          tx.objectStore('assets').clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      }),
  );

test.describe('storage removed while an editable page is open', () => {
  test('a draft and a snapshot saved after the media were removed load again', async ({ page }) => {
    await open(page);
    await type(page, ' One.');
    await saveSnapshot(page, 'first');

    await clearAssetRows(page);
    await type(page, ' Two.');
    expect(await draftState(page)).toBe('saved');
    await clearAssetRows(page);
    await saveSnapshot(page, 'second');

    const next = await page.context().newPage();
    await open(next);
    await expect(next.locator('.ak-ed-recover')).toBeVisible();
    await next.getByRole('button', { name: 'History' }).click();
    const panel = next.getByRole('dialog', { name: 'History' });
    const snapshot = panel.locator('.ak-ed-snap', { hasText: 'second' });
    await snapshot.getByRole('button', { name: 'Restore' }).click();
    await snapshot.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect
      .poll(() =>
        next.evaluate(() => {
          const blocks = (window as unknown as Editor).akEditor.spec().blocks;
          return blocks.map((block) => block.text).slice(1);
        }),
      )
      .toEqual(['Photos of the launch. One. Two.', PHOTO]);
  });

  test('after the site data is cleared, the open tab does not claim a save', async ({ page }) => {
    await open(page);
    await type(page, ' One.');
    const session = await page.context().newCDPSession(page);
    await session.send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
    await type(page, ' Two.');
    await expect.poll(() => draftState(page)).toBe('failed');

    // A reload starts from empty storage and keeps drafts again.
    const next = await page.context().newPage();
    await open(next);
    await type(next, ' Three.');
    expect(await draftState(next)).toBe('saved');
  });
});
