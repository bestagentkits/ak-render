import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import type { JsonValue } from '../../src/json.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('editable-media-reclaim');

// Long `data:` strings in the content stand for embedded media.
const KEPT = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(200)}`;
const DROPPED = `data:image/png;base64,${'R0lGODlhAQABAIAAAAAAAP'.repeat(200)}`;

function spec(): JsonValue {
  return {
    version: 1,
    meta: { title: 'Media notes', locale: 'en' },
    blocks: [
      { type: 'hero', title: 'Media notes' },
      { type: 'text', id: 'intro', text: 'Photos of the launch.' },
      { type: 'text', id: 'kept', text: KEPT },
      { type: 'text', id: 'dropped', text: DROPPED },
    ],
  };
}

let counter = 0;

function pageUrl(): string {
  counter += 1;
  const folder = join(workspace.dir(), `case-${counter}`);
  mkdirSync(folder, { recursive: true });
  const target = join(folder, 'notes.html');
  writeFileSync(target, compile(spec(), { editable: true }).html, 'utf8');
  return `file://${target}`;
}

/** A plain page in the folder of `url`: the same file:// storage, no editor runtime. */
function plainPageNextTo(url: string): string {
  const target = join(new URL(url).pathname, '..', 'plain.html');
  writeFileSync(target, '<!doctype html><title>plain</title>', 'utf8');
  return `file://${target}`;
}

/** Forget when the cleanup on open last ran, so the next open runs it. */
const forgetLastCleanup = (target: Page) =>
  target.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ak-render-documents');
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('assets', 'readwrite');
          tx.objectStore('assets').delete('~reclaimed-at');
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        request.onerror = () => reject(request.error);
      }),
  );

type Editor = {
  akEditor: {
    history: () => { ready: boolean; backend: string | null };
    flushDraft: () => Promise<void>;
    media: () => Promise<{ files: number; unusedFiles: number } | null>;
    spec: () => { blocks: Array<{ id?: string; text?: unknown }> };
  };
};

async function open(target: Page, url: string): Promise<void> {
  await target.goto(url);
  await expect
    .poll(() => target.evaluate(() => (window as unknown as Editor).akEditor.history().ready))
    .toBe(true);
}

const flush = (target: Page) =>
  target.evaluate(() => (window as unknown as Editor).akEditor.flushDraft());
const media = (target: Page) =>
  target.evaluate(() => (window as unknown as Editor).akEditor.media());
const blockText = (target: Page, id: string) =>
  target.evaluate(
    (blockId) =>
      (window as unknown as Editor).akEditor.spec().blocks.find((block) => block.id === blockId)
        ?.text,
    id,
  );

async function deleteBlock(target: Page, id: string): Promise<void> {
  const edit = target.getByRole('button', { name: 'Edit', exact: true });
  if ((await edit.getAttribute('aria-pressed')) !== 'true') await edit.click();
  await target.locator(`.ak-ed-doc [data-block-id="${id}"]`).click();
  await target.keyboard.press('ControlOrMeta+Shift+Backspace');
  await expect(target.locator(`.ak-ed-doc [data-block-id="${id}"]`)).toHaveCount(0);
}

/**
 * Leave one media file unused: the draft drops `dropped`, and a snapshot then
 * keeps `kept` after the draft drops it too.
 */
async function leaveUnusedMedia(target: Page): Promise<void> {
  // A first draft stores both media files.
  await target.getByRole('button', { name: 'Edit', exact: true }).click();
  await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
  await target.keyboard.press('End');
  await target.keyboard.type(' More soon.');
  await flush(target);
  expect(await media(target)).toMatchObject({ files: 2, unusedFiles: 0 });
  await deleteBlock(target, 'dropped');
  await flush(target);
  await target.getByRole('button', { name: 'History' }).click();
  const panel = target.getByRole('dialog', { name: 'History' });
  await panel.getByRole('textbox', { name: 'Snapshot name' }).fill('With the photo');
  await panel.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(panel.locator('.ak-ed-snaps')).toContainText('With the photo');
  await panel.getByRole('button', { name: 'Close' }).click();
  await deleteBlock(target, 'kept');
  await flush(target);
}

test.describe('reclaiming storage of unused editor media', () => {
  test('shows media storage, frees only unused media, and an old snapshot still restores its media', async ({
    page: target,
  }) => {
    await open(target, pageUrl());
    await leaveUnusedMedia(target);

    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    const usage = panel.locator('.ak-ed-media-usage');
    await expect(usage).toContainText('keep 2 images or files');
    await expect(usage).toContainText('1 of them');
    await expect(panel.locator('.ak-ed-media')).toContainText(
      'removes only images and files that no draft and no snapshot uses',
    );

    await panel.getByRole('button', { name: 'Free space' }).click();
    await expect(panel.locator('.ak-ed-media-message')).toContainText(
      'Removed 1 unused image or file',
    );
    await expect(usage).toContainText('keep 1 image or file');
    await expect(usage).not.toContainText('no longer used');
    await panel.getByRole('button', { name: 'Free space' }).click();
    await expect(panel.locator('.ak-ed-media-message')).toContainText('Nothing to free');

    const snapshot = panel.locator('.ak-ed-snap', { hasText: 'With the photo' });
    await snapshot.getByRole('button', { name: 'Restore' }).click();
    await snapshot.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => blockText(target, 'kept')).toBe(KEPT);
  });

  test('two tabs: the cleanup a second tab runs on open never costs the first tab its media', async ({
    context,
  }) => {
    const url = pageUrl();
    const first = await context.newPage();
    await open(first, url);
    await leaveUnusedMedia(first);
    expect(await media(first)).toMatchObject({ files: 2, unusedFiles: 1 });

    // A second tab opens (the cleanup on open is due again): its cleanup
    // removes the media no record uses.
    await forgetLastCleanup(first);
    const second = await context.newPage();
    await open(second, url);
    await expect.poll(() => media(second)).toMatchObject({ files: 1, unusedFiles: 0 });

    // The first tab undoes both deletions; it once stored that media, but its
    // next draft stores it again instead of naming a file that is gone.
    const doc = first.locator('.ak-ed-doc');
    await doc.click();
    await first.keyboard.press('ControlOrMeta+z');
    await expect(first.locator('.ak-ed-doc [data-block-id="kept"]')).toHaveCount(1);
    await first.keyboard.press('ControlOrMeta+z');
    await expect(first.locator('.ak-ed-doc [data-block-id="dropped"]')).toHaveCount(1);
    // Undo may also take back the typing grouped with a deletion: type again.
    await first.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await first.keyboard.press('End');
    await first.keyboard.type(' Back again.');
    await flush(first);
    expect(await media(first)).toMatchObject({ files: 2, unusedFiles: 0 });

    // A third tab recovers the first tab's draft with both media intact.
    const third = await context.newPage();
    await open(third, url);
    const banner = third.locator('.ak-ed-recover');
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Restore draft' }).click();
    await expect.poll(() => blockText(third, 'dropped')).toBe(DROPPED);
    expect(await blockText(third, 'kept')).toBe(KEPT);
  });

  test('the cleanup on open runs at most once a day for the origin', async ({ context }) => {
    const url = pageUrl();
    const first = await context.newPage();
    await open(first, url);
    await leaveUnusedMedia(first);
    // The first open already ran the cleanup, so a second tab today leaves it.
    const second = await context.newPage();
    await open(second, url);
    expect(await media(second)).toMatchObject({ files: 2, unusedFiles: 1 });
    // Free space still runs whenever asked.
    await second.getByRole('button', { name: 'History' }).click();
    const panel = second.getByRole('dialog', { name: 'History' });
    await panel.getByRole('button', { name: 'Free space' }).click();
    await expect(panel.locator('.ak-ed-media-message')).toContainText(
      'Removed 1 unused image or file',
    );
  });

  test('Free space by keyboard keeps the focus on the button', async ({ page: target }) => {
    await open(target, pageUrl());
    await leaveUnusedMedia(target);
    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    const free = panel.getByRole('button', { name: 'Free space' });
    await free.focus();
    await target.keyboard.press('Enter');
    await expect(panel.locator('.ak-ed-media-message')).toContainText(
      'Removed 1 unused image or file',
    );
    await expect(free).toBeFocused();
    await expect(free).not.toHaveAttribute('aria-disabled', 'true');
  });

  test('a version 1 database is upgraded with its records, and a version 1 runtime is refused', async ({
    page: target,
  }) => {
    const url = pageUrl();
    // A page built by an older runtime made the database at version 1.
    await target.goto(plainPageNextTo(url));
    await target.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open('ak-render-documents', 1);
          request.onupgradeneeded = () => {
            for (const name of ['drafts', 'snapshots', 'assets'])
              request.result.createObjectStore(name);
          };
          request.onsuccess = () => {
            const db = request.result;
            const tx = db.transaction('drafts', 'readwrite');
            tx.objectStore('drafts').put({ format: 'ak-draft/1', spec: 'kept' }, 'old|/old.html|s');
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
          request.onerror = () => reject(request.error);
        }),
    );

    await open(target, url);
    expect(
      await target.evaluate(() => (window as unknown as Editor).akEditor.history()),
    ).toMatchObject({ backend: 'indexeddb' });
    const after = await target.evaluate(
      () =>
        new Promise<{ version: number; kept: unknown; old: string }>((resolve) => {
          const request = indexedDB.open('ak-render-documents');
          request.onsuccess = () => {
            const db = request.result;
            const get = db.transaction('drafts').objectStore('drafts').get('old|/old.html|s');
            get.onsuccess = () => {
              const version = db.version;
              db.close();
              // What an older runtime does: open at version 1.
              const old = indexedDB.open('ak-render-documents', 1);
              old.onsuccess = () => {
                old.result.close();
                resolve({ version, kept: get.result, old: 'opened' });
              };
              old.onerror = (event) => {
                event.preventDefault();
                resolve({ version, kept: get.result, old: old.error?.name ?? 'error' });
              };
            };
          };
        }),
    );
    expect(after).toEqual({
      version: 2,
      kept: { format: 'ak-draft/1', spec: 'kept' },
      old: 'VersionError',
    });
  });
});
