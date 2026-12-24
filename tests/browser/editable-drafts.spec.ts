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
  test('asks before leaving only while neither the file nor a draft holds the words', async ({
    page: target,
  }) => {
    const asks = () =>
      target.evaluate(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      });
    await open(target, page(notes()));
    await target.getByRole('button', { name: 'Edit', exact: true }).click();
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    expect(await asks()).toBe(false);
    await typeInto(target, 'intro', ' Ship Friday.');
    expect(await asks()).toBe(true);
    await expect.poll(async () => (await history(target)).draft.state).toBe('saved');
    expect(await asks()).toBe(false);
    await target.keyboard.type(' And Monday.');
    expect(await asks()).toBe(true);
    await expect.poll(async () => (await history(target)).draft.state).toBe('saved');
    expect(await asks()).toBe(false);
  });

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
        const request = indexedDB.open('ak-render-documents');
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
        const request = indexedDB.open('ak-render-documents');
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
      'File on disk',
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

  test('media is stored once by content: drafts and snapshots never copy it, and a snapshot brings deleted media back', async ({
    page: target,
  }) => {
    // A long `data:` string in the content stands for embedded media.
    const media = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAA'.repeat(200)}`;
    const spec = notes() as { blocks: JsonValue[] };
    spec.blocks.push({ type: 'text', id: 'media', text: media });
    const url = page(spec as unknown as JsonValue);
    await open(target, url);
    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    await panel.getByRole('textbox', { name: 'Snapshot name' }).fill('With media');
    await panel.getByRole('button', { name: 'Save snapshot' }).click();
    await expect(panel.locator('.ak-ed-panel-message')).toHaveText(/With media/);
    await panel.getByRole('button', { name: 'Close' }).click();

    // Several draft writes, then the block holding the media is deleted.
    for (const text of [' One.', ' Two.', ' Three.']) {
      await typeInto(target, 'intro', text);
      await target.evaluate(() =>
        (
          window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
        ).akEditor.flushDraft(),
      );
    }
    await target.locator('.ak-ed-doc [data-block-id="media"]').click();
    await target.keyboard.press('ControlOrMeta+Shift+Backspace');
    await expect(target.locator('.ak-ed-doc [data-block-id="media"]')).toHaveCount(0);

    const stored = await target.evaluate(async () => {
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
      return {
        drafts: JSON.stringify(await all('drafts')),
        snapshots: JSON.stringify(await all('snapshots')),
        // Bookkeeping (the media epoch, the last cleanup time) are numbers, not media.
        assets: (await all('assets')).filter((value) => typeof value === 'object').length,
      };
    });
    expect(stored.assets).toBe(1);
    expect(stored.drafts).not.toContain('iVBORw0KGgo');
    expect(stored.snapshots).not.toContain('iVBORw0KGgo');

    await target.getByRole('button', { name: 'History' }).click();
    const snapshot = panel.locator('.ak-ed-snap', { hasText: 'With media' });
    await snapshot.getByRole('button', { name: 'Restore' }).click();
    await snapshot.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect
      .poll(() =>
        target.evaluate(
          () =>
            (
              window as unknown as {
                akEditor: { spec: () => { blocks: Array<{ id?: string; text?: unknown }> } };
              }
            ).akEditor
              .spec()
              .blocks.find((block) => block.id === 'media')?.text,
        ),
      )
      .toBe(media);
  });

  test('a draft is kept while something needs a fix, and recovery says so', async ({
    page: target,
  }) => {
    const spec = notes() as { blocks: Array<Record<string, JsonValue>> };
    (spec.blocks[0] as Record<string, JsonValue>).id = 'top';
    const url = page(spec as unknown as JsonValue);
    await open(target, url);
    await target.getByRole('button', { name: 'Edit', exact: true }).click();
    await typeInto(target, 'intro', ' Unsaved idea.');
    // Empty the required hero title: the content now needs a fix.
    await target.locator('.ak-ed-doc [data-block-id="top"]').getByText('Launch notes').click();
    await target.keyboard.press('End');
    await target.keyboard.press('Shift+Home');
    await target.keyboard.press('Backspace');
    await expect(status(target)).toHaveAttribute('data-state', 'invalid');
    await expect(status(target)).toHaveText(/Needs a fix.*problem included/, { timeout: 4000 });
    await expect(target.locator('.ak-ed-download')).toBeDisabled();

    await target.reload();
    await open(target, url);
    const banner = target.getByRole('region', { name: 'Unsaved draft found' });
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute('data-invalid', 'true');
    await expect(banner).toContainText('fix that before you save or download');
    await banner.getByRole('button', { name: 'Restore draft' }).click();
    // The draft replaces the content only once what was open is kept.
    await expect(banner).toBeHidden();
    expect(await introText(target)).toBe('The importer is ready. Unsaved idea.');
    await expect(status(target)).toHaveAttribute('data-state', 'invalid');
  });

  test('a forked history (two tabs saved at once) is shown with both branches', async ({
    page: target,
  }) => {
    const documentId = 'doc-fork-test';
    const url = page(notes(), { documentId });
    // Two writers on one head with no cross-tab lock: history forks.
    const local = await import('../../src/document/local-history.js');
    const { exclusive: _none, ...memory } = local.createMemoryBackend();
    const base = notes() as { blocks: Array<Record<string, JsonValue>> };
    const variant = (text: string) => {
      const next = structuredClone(base);
      (next.blocks[1] as Record<string, JsonValue>).text = text;
      return next as unknown as JsonValue;
    };
    await Promise.all([
      local.createSnapshot(memory, {
        documentId,
        baseRevision: null,
        spec: variant('From tab one.'),
        name: 'Tab one',
        actor: { kind: 'person' },
        at: '2026-12-20T10:00:00.000Z',
      }),
      local.createSnapshot(memory, {
        documentId,
        baseRevision: null,
        spec: variant('From tab two.'),
        name: 'Tab two',
        actor: { kind: 'person' },
        at: '2026-12-20T10:00:01.000Z',
      }),
    ]);
    const records = JSON.stringify(await memory.list('snapshots', ''));
    await open(target, url);
    await target.evaluate(async (json: string) => {
      const entries = JSON.parse(json) as Array<{ key: string; value: unknown }>;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('ak-render-documents');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('snapshots', 'readwrite');
        for (const { key, value } of entries) tx.objectStore('snapshots').put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }, records);

    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    const notice = panel.getByRole('note');
    await expect(notice).toContainText('history has 2 branches');
    await expect(panel.locator('.ak-ed-snap[data-kind="branch"] .ak-ed-snap-badge')).toHaveText([
      'Newest branch',
      'Branch',
    ]);
    await notice.getByRole('button', { name: 'Compare “Tab one” with the newest branch' }).click();
    await expect(notice.locator('.ak-ed-diff-title')).toHaveText(
      'Changes from “Tab one” to “Tab two”',
    );
    await expect(notice.locator('.ak-ed-diff-row')).toHaveText([
      /Changed\s*Paragraph\s*intro\s*text/,
    ]);
    // Either branch restores.
    const older = panel.locator('.ak-ed-snap', { hasText: 'Tab one' });
    await older.getByRole('button', { name: 'Restore' }).click();
    await older.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect.poll(() => introText(target)).toBe('From tab one.');
  });

  test('two tabs saving a snapshot at the same moment do not fork history', async ({ context }) => {
    const url = page(notes());
    const tabs = [await context.newPage(), await context.newPage()];
    for (const [index, tab] of tabs.entries()) {
      await open(tab, url);
      await typeInto(tab, 'intro', ` Tab ${index + 1}.`);
      await tab.getByRole('button', { name: 'History' }).click();
      await tab.getByRole('textbox', { name: 'Snapshot name' }).fill(`Tab ${index + 1}`);
    }
    await Promise.all(
      tabs.map((tab) => tab.getByRole('button', { name: 'Save snapshot' }).click()),
    );
    for (const tab of tabs) {
      await expect(tab.locator('.ak-ed-panel-message')).toHaveText(/saved/);
    }
    const first = tabs[0] as Page;
    const heads = await first.evaluate(() =>
      (
        window as unknown as { akEditor: { snapshotHeads: () => Promise<string[]> } }
      ).akEditor.snapshotHeads(),
    );
    expect(heads).toHaveLength(1);
    await first.getByRole('button', { name: 'Close' }).click();
    await first.getByRole('button', { name: 'History' }).click();
    await expect(first.getByRole('note')).toHaveCount(0);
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
