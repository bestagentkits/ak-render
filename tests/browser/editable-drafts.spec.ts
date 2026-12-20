import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import type { JsonValue } from '../../src/json.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('editable-drafts');

function notes(text = 'The importer is ready.', title = 'Launch notes'): JsonValue {
  return {
    version: 1,
    meta: { title, locale: 'en' },
    blocks: [
      { type: 'hero', title },
      { type: 'text', id: 'intro', text },
      { type: 'text', id: 'outro', text: 'Questions go to the channel.' },
      {
        type: 'kpi',
        id: 'numbers',
        items: [
          { label: 'Imports', value: '1,204' },
          { label: 'Errors', value: '3' },
        ],
      },
    ],
  };
}

let counter = 0;

/** Write an editable page at `<workspace>/<folder>/<file>` and return its URL. */
function page(
  spec: JsonValue,
  options: { folder?: string; file?: string; documentId?: string } = {},
) {
  counter += 1;
  const folder = join(workspace.dir(), options.folder ?? `case-${counter}`);
  mkdirSync(folder, { recursive: true });
  const target = join(folder, options.file ?? 'notes.html');
  const html = compile(spec, {
    editable: true,
    ...(options.documentId === undefined ? {} : { documentId: options.documentId }),
  }).html;
  writeFileSync(target, html, 'utf8');
  return `file://${target}`;
}

async function open(target: Page, url: string): Promise<void> {
  await target.goto(url);
  await expect
    .poll(() =>
      target.evaluate(
        () =>
          (
            window as unknown as { akEditor: { history: () => { ready: boolean } } }
          ).akEditor.history().ready,
      ),
    )
    .toBe(true);
}

async function history(target: Page) {
  return target.evaluate(() =>
    (
      window as unknown as {
        akEditor: {
          history: () => {
            backend: string | null;
            draft: { state: string; otherTabs: number; conflict: boolean };
          };
        };
      }
    ).akEditor.history(),
  );
}

async function typeInto(target: Page, id: string, text: string): Promise<void> {
  if (
    (await target
      .getByRole('button', { name: 'Edit', exact: true })
      .getAttribute('aria-pressed')) !== 'true'
  ) {
    await target.getByRole('button', { name: 'Edit', exact: true }).click();
  }
  await target.locator(`.ak-ed-doc [data-block-id="${id}"]`).click();
  await target.keyboard.press('End');
  await target.keyboard.type(text);
}

async function introText(target: Page): Promise<unknown> {
  return target.evaluate(() => {
    const spec = (
      window as unknown as {
        akEditor: { spec: () => { blocks: Array<{ id?: string; text?: unknown }> } };
      }
    ).akEditor.spec();
    return spec.blocks.find((block) => block.id === 'intro')?.text;
  });
}

const status = (target: Page) => target.locator('.ak-ed-status');

function offline(context: BrowserContext, requests: string[]): void {
  context.on('request', (request) => {
    if (!request.url().startsWith('file://')) requests.push(request.url());
  });
}

test.describe('editable drafts and history', () => {
  test('keeps a draft about a second after typing, and recovers it after a reload', async ({
    page: target,
    context,
  }) => {
    const requests: string[] = [];
    offline(context, requests);
    const url = page(notes());
    await open(target, url);
    expect((await history(target)).backend).toBe('indexeddb');
    await typeInto(target, 'intro', ' Ship Friday.');
    await expect(status(target)).toHaveText(/saving a draft in this browser/);
    await expect(status(target)).toHaveText(
      /Draft kept in this browser at .* the file is unchanged/,
      { timeout: 4000 },
    );
    await expect(status(target)).not.toHaveText(/file (was )?(saved|updated)/i);

    await target.reload();
    await open(target, url);
    const banner = target.getByRole('region', { name: 'Unsaved draft found' });
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('The file itself was not changed.');
    await expect(banner).toContainText('1 block differs from this file');
    await banner.getByRole('button', { name: 'Compare' }).click();
    await expect(banner.locator('.ak-ed-diff-row')).toHaveText([
      /Changed\s*Paragraph\s*intro\s*text/,
    ]);
    await banner.getByRole('button', { name: 'Restore draft' }).click();
    await expect(banner).toBeHidden();
    expect(await introText(target)).toBe('The importer is ready. Ship Friday.');
    // The recovered work is written under this tab's own draft, and the old record goes.
    await expect(status(target)).toHaveText(/Draft kept in this browser/, { timeout: 4000 });
    await target.reload();
    await open(target, url);
    await expect(
      target.locator('.ak-ed-recover-actions button', { hasText: /^Next draft/ }),
    ).toHaveCount(0);
    await expect(target.getByRole('region', { name: 'Unsaved draft found' })).toBeVisible();
    expect(requests).toEqual([]);
  });

  test('discarding a draft asks twice and removes only that draft', async ({ page: target }) => {
    const url = page(notes());
    await open(target, url);
    await typeInto(target, 'intro', ' Temporary.');
    await target.evaluate(() =>
      (
        window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
      ).akEditor.flushDraft(),
    );
    await target.reload();
    await open(target, url);
    const banner = target.getByRole('region', { name: 'Unsaved draft found' });
    await banner.getByRole('button', { name: 'Discard' }).click();
    await expect(banner).toBeVisible();
    await banner.getByRole('button', { name: 'Discard for good' }).click();
    await expect(banner).toBeHidden();
    await target.reload();
    await open(target, url);
    await expect(target.getByRole('region', { name: 'Unsaved draft found' })).toBeHidden();
  });

  test('says drafts are unavailable when the browser blocks storage', async ({ page: target }) => {
    await target.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', {
        get() {
          throw new DOMException('blocked', 'SecurityError');
        },
      });
    });
    await open(target, page(notes()));
    expect((await history(target)).backend).toBe('memory');
    await typeInto(target, 'intro', ' x');
    await expect(status(target)).toHaveText(/keeps no drafts here.*Download a copy/);
    await expect(status(target)).toHaveAttribute('data-state', 'warning');
    await target.getByRole('button', { name: 'History' }).click();
    await expect(target.locator('.ak-ed-storage')).toHaveText(/kept in this tab only/);
  });

  test('reports a quota error instead of claiming a save', async ({ page: target }) => {
    await target.addInitScript(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function put(...args: Parameters<typeof original>) {
        if ((window as unknown as { failQuota?: boolean }).failQuota === true) {
          throw new DOMException('full', 'QuotaExceededError');
        }
        return original.apply(this, args);
      };
    });
    await open(target, page(notes()));
    await target.evaluate(() => {
      (window as unknown as { failQuota: boolean }).failQuota = true;
    });
    await typeInto(target, 'intro', ' x');
    await expect(status(target)).toHaveText(/out of storage space/, { timeout: 4000 });
    expect((await history(target)).draft.state).toBe('failed');
  });

  test('leaves a corrupt draft untouched and loads nothing from it', async ({ page: target }) => {
    const url = page(notes());
    await open(target, url);
    const documentId = await target.evaluate(
      () =>
        JSON.parse(document.getElementById('ak-edit-document')?.textContent ?? '{}').id as string,
    );
    await target.evaluate(async (id) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('ak-render-documents', 1);
        request.onsuccess = () => {
          const tx = request.result.transaction('drafts', 'readwrite');
          tx.objectStore('drafts').put(
            { format: 'ak-draft/1', spec: 'torn' },
            `${id}|${location.pathname}|torn`,
          );
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
      });
    }, documentId);
    await target.reload();
    await open(target, url);
    await expect(target.getByRole('region', { name: 'Unsaved draft found' })).toBeHidden();
    await expect(status(target)).toHaveText(/could not be read and was left untouched/);
    const kept = await target.evaluate(async (id) => {
      return new Promise((resolve) => {
        const request = indexedDB.open('ak-render-documents', 1);
        request.onsuccess = () => {
          const get = request.result
            .transaction('drafts')
            .objectStore('drafts')
            .get(`${id}|${location.pathname}|torn`);
          get.onsuccess = () => resolve(get.result !== undefined);
        };
      });
    }, documentId);
    expect(kept).toBe(true);
  });

  test('same-name files never share a draft; a duplicate copy offers its draft as another copy', async ({
    page: target,
  }) => {
    const first = page(notes('Alpha report.', 'Alpha'), {
      folder: 'same-name/a',
      file: 'report.html',
    });
    const other = page(notes('Beta report.', 'Beta'), {
      folder: 'same-name/b',
      file: 'report.html',
    });
    const copy = page(notes('Alpha report.', 'Alpha'), {
      folder: 'same-name/c',
      file: 'report.html',
    });
    await open(target, first);
    await typeInto(target, 'intro', ' Edited in A.');
    await target.evaluate(() =>
      (
        window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
      ).akEditor.flushDraft(),
    );

    await open(target, other);
    await expect(target.getByRole('region', { name: 'Unsaved draft found' })).toBeHidden();

    await open(target, copy);
    const banner = target.getByRole('region', { name: 'Unsaved draft found' });
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-relation', 'other-copy');
    await expect(banner).toContainText('another copy of this document (a/report.html)');
  });

  test('flags a draft made on an older version of the file (stale base hash)', async ({
    page: target,
  }) => {
    const url = page(notes('Version one.'), { folder: 'stale', documentId: 'doc-stale-test' });
    await open(target, url);
    await typeInto(target, 'intro', ' Draft on v1.');
    await target.evaluate(() =>
      (
        window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
      ).akEditor.flushDraft(),
    );
    // The file is replaced by a newer version of the same document.
    page(notes('Version two.'), { folder: 'stale', documentId: 'doc-stale-test' });
    await target.reload();
    await open(target, url);
    const banner = target.getByRole('region', { name: 'Unsaved draft found' });
    await expect(banner).toHaveAttribute('data-relation', 'stale');
    await expect(banner).toContainText('on an older version of this file');
    // Nothing is applied until the person chooses.
    expect(await introText(target)).toBe('Version two.');
  });

  test('two tabs on one file keep separate drafts and say so', async ({ context }) => {
    const url = page(notes());
    const one = await context.newPage();
    const two = await context.newPage();
    await open(one, url);
    await open(two, url);
    await expect.poll(async () => (await history(one)).draft.otherTabs).toBe(1);
    await typeInto(one, 'intro', ' From tab one.');
    await typeInto(two, 'outro', ' From tab two.');
    await expect(one.locator('.ak-ed-status')).toHaveText(/Also being edited in another tab/, {
      timeout: 4000,
    });
    await expect(two.locator('.ak-ed-status')).toHaveText(/Also being edited in another tab/, {
      timeout: 4000,
    });
    for (const tab of [one, two]) {
      await tab.evaluate(() =>
        (
          window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
        ).akEditor.flushDraft(),
      );
    }
    await two.close();
    await one.close();
    const fresh = await context.newPage();
    await open(fresh, url);
    const banner = fresh.getByRole('region', { name: 'Unsaved draft found' });
    await expect(banner.getByRole('button', { name: /Next draft \(1 of 2\)/ })).toBeVisible();
  });

  test('named snapshots: save, compare by block, restore keeps the work in progress', async ({
    page: target,
  }) => {
    const url = page(notes());
    await open(target, url);
    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('never changed or removed automatically');
    await expect(panel.locator('.ak-ed-storage')).toHaveText(/Using .* of about/);
    await panel.getByRole('textbox', { name: 'Snapshot name' }).fill('Before edits');
    await panel.getByRole('button', { name: 'Save snapshot' }).click();
    await expect(panel.locator('.ak-ed-panel-message')).toHaveText(
      'Snapshot “Before edits” saved in this browser',
    );
    await panel.getByRole('button', { name: 'Close' }).click();

    await typeInto(target, 'intro', ' Changed later.');
    await target.getByRole('button', { name: 'History' }).click();
    const snapshot = panel.locator('.ak-ed-snap', { hasText: 'Before edits' });
    await snapshot.getByRole('button', { name: 'Compare' }).click();
    await expect(snapshot.locator('.ak-ed-diff-row')).toHaveText([
      /Changed\s*Paragraph\s*intro\s*text/,
    ]);
    await snapshot.getByRole('button', { name: 'Restore' }).click();
    await expect(snapshot).toContainText('is kept as a snapshot first');
    await snapshot.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect(panel.locator('.ak-ed-panel-message')).toHaveText(/Restored “Before edits”/);
    expect(await introText(target)).toBe('The importer is ready.');
    await expect(panel.locator('.ak-ed-snap-name-label')).toHaveText([
      'Restored “Before edits”',
      'Work before restoring “Before edits”',
      'Before edits',
      'File as opened',
    ]);

    // History survives a reload, and the kept work restores too.
    await target.reload();
    await open(target, url);
    await target.getByRole('button', { name: 'History' }).click();
    const kept = panel.locator('.ak-ed-snap', { hasText: 'Work before restoring' });
    await kept.getByRole('button', { name: 'Restore' }).click();
    await kept.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => introText(target)).toBe('The importer is ready. Changed later.');
    await expect(panel.locator('.ak-ed-snap-name-label').first()).toHaveText(
      'Restored “Work before restoring “Before edits””',
    );
  });

  test('history keyboard: Escape closes the panel and returns focus', async ({ page: target }) => {
    await open(target, page(notes()));
    const toggle = target.getByRole('button', { name: 'History' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await target.keyboard.press('Escape');
    await expect(target.getByRole('dialog', { name: 'History' })).toBeHidden();
    await expect(toggle).toBeFocused();
  });
});
