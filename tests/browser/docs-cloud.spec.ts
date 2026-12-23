/**
 * Two devices on one Cloud document in a real browser: two Docs Studios over
 * one in-process documents Worker (real routing, auth and Durable Object
 * classes, in-memory bindings). Nothing leaves the machine.
 */

import { expect, type Locator, type Page, test } from '@playwright/test';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { DocumentObject } from '../../apps/cloud/src/document-object.js';
import { DocumentOwnerObject } from '../../apps/cloud/src/document-owner-object.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { createCloudDocumentStore } from '../../src/cloud/cloud-document-store.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { createCloudBackend } from '../../src/studio/docs/docs-cloud-backend.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

const ORIGIN = 'https://render.example.test';
const TOKEN = 'browser-test-bearer';
const realFetch = globalThis.fetch;

function namespace(env: () => Env, make: typeof DocumentObject | typeof DocumentOwnerObject) {
  const objects = new Map<string, InstanceType<typeof make>>();
  return {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString(): string }) => {
      const name = id.toString();
      let object = objects.get(name);
      if (object === undefined) {
        const data = new Map<string, unknown>();
        object = new make(
          {
            storage: {
              get: async <T>(key: string) => structuredClone(data.get(key)) as T | undefined,
              put: async (key: string | Record<string, unknown>, value?: unknown) => {
                const entries = typeof key === 'string' ? { [key]: value } : key;
                for (const [name, item] of Object.entries(entries)) {
                  data.set(name, structuredClone(item));
                }
              },
              delete: async (key: string | string[]) =>
                [key].flat().filter((name) => data.delete(name)).length > 0,
              getAlarm: async () => null,
              setAlarm: async () => {},
            },
            blockConcurrencyWhile: (callback) => callback(),
          },
          env(),
        );
        objects.set(name, object);
      }
      const found = object;
      return { fetch: (request: Request) => found.fetch(request) };
    },
  };
}

function cloudEnv(): Env {
  const bodies = new Map<string, string>();
  const limit = { limit: async () => ({ success: true }) };
  // As R2 answers: a body is its own tag, and `etagDoesNotMatch: '*'` only creates.
  const entry = (key: string) => {
    const value = bodies.get(key);
    return value === undefined
      ? null
      : { key, size: value.length, etag: key, text: async () => value };
  };
  const env = {
    ENTITLEMENTS_URL: 'https://entitlements.example.test',
    DOCUMENTS_ENABLED: '1',
    DOCUMENT_BODIES: {
      head: async (key: string) => entry(key),
      get: async (key: string) => entry(key),
      put: async (key: string, value: string, options?: { onlyIf?: object }) => {
        if (options?.onlyIf !== undefined && bodies.has(key)) return null;
        bodies.set(key, value);
        return { etag: key };
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) bodies.delete(key);
      },
      list: async () => ({ objects: [], truncated: false }),
    },
    RATE_LIMIT_RENDER: limit,
    RATE_LIMIT_VALIDATE: limit,
    RATE_LIMIT_ANON_IP: limit,
    RATE_LIMIT_AUTH_IP: limit,
  } as unknown as Env;
  Object.assign(env, {
    DOCUMENTS: namespace(() => env, DocumentObject),
    DOCUMENT_OWNERS: namespace(() => env, DocumentOwnerObject),
  });
  return env;
}

let bundle: string;
test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
  globalThis.fetch = async () =>
    Response.json({
      schemaVersion: 1,
      status: 'active',
      userId: 'user-1',
      authMethod: 'license_key',
      licenseId: 'lic-1',
      activationId: 'act-1',
      entitlements: { agentkitApp: false, kits: { engineer: true, marketing: false } },
    });
});
test.afterAll(() => {
  globalThis.fetch = realFetch;
});

const spec = {
  version: 1,
  meta: { title: 'Shared notes' },
  blocks: [
    { type: 'hero', id: 'top', title: 'Shared notes' },
    { type: 'text', id: 'intro', text: 'Revenue is steady.' },
    { type: 'text', id: 'extra', text: 'A paragraph to remove.' },
    { type: 'text', id: 'last', text: 'Closing words.' },
  ],
};

const editor = (page: Page) => page.frameLocator('#frame-host iframe');

const WORDS = {
  en: {
    path: (n: number) => `Cloud · revision ${n}`,
    title: 'Revision 2 was saved while you edited revision 1',
    question: 'A newer revision of Shared notes was saved in AK Cloud while you edited.',
    kept: /not yet in AK Cloud/,
    offline: /AK Cloud cannot be reached\. What you type is kept as a draft/,
    changed: /newer revision was saved in Cloud/,
    edit: 'Edit',
    more: 'More',
    remove: 'Delete block',
    save: 'Save',
    cancel: 'Cancel',
    overwrite: 'Overwrite',
    draft: 'Unsaved draft found',
    restoreDraft: 'Restore draft',
    what: 'What changed',
  },
  vi: {
    path: (n: number) => `Cloud · bản sửa ${n}`,
    title: 'Bản sửa 2 đã được lưu trong khi bạn sửa bản 1',
    question: 'Đã có bản sửa mới hơn của Shared notes trên AK Cloud trong khi bạn sửa.',
    kept: /chưa có trên AK Cloud/,
    offline: /Không kết nối được AK Cloud\. Phần bạn gõ được giữ làm bản nháp/,
    changed: /Đã có bản sửa mới hơn được lưu trên Cloud/,
    edit: 'Sửa',
    more: 'Thêm',
    remove: 'Xoá khối',
    save: 'Lưu',
    cancel: 'Huỷ',
    overwrite: 'Ghi đè',
    draft: 'Tìm thấy bản nháp chưa lưu',
    restoreDraft: 'Khôi phục bản nháp',
    what: 'Những thay đổi',
  },
} as const;

/** Nothing of `locator` is cut off or covered at this window size. */
async function reachable(page: Page, locator: Locator): Promise<void> {
  await expect(locator).toBeInViewport({ ratio: 1 });
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(fits).toBe(true);
}

for (const lang of ['en', 'vi'] as const) {
  for (const width of [390, 1440]) {
    test(`a stale save keeps both versions, ${lang} at ${width}`, async ({ browser }, info) => {
      test.setTimeout(120_000);
      const words = WORDS[lang];
      const env = cloudEnv();
      const network = { offline: false };
      const device = () =>
        createCloudDocumentStore(
          createCloudDocumentsClient({
            baseUrl: ORIGIN,
            token: TOKEN,
            fetch: async (url, init) => {
              if (network.offline) throw new TypeError('offline');
              return handleRequest(new Request(url, init), env, new Date());
            },
          }),
        );
      const made = await device().create(spec);
      if (!made.ok) throw new Error(made.message);
      const id = made.document.id;
      const studios: DocsStudio[] = [];
      const errors: string[] = [];
      const seen: string[] = [];
      const open = async () => {
        const studio = await startDocsStudio({
          backend: createCloudBackend({
            draftScope: 'tests',
            store: device(),
            editorCompiler: bundle,
          }),
        });
        studios.push(studio);
        const context = await browser.newContext({
          viewport: { width, height: width < 800 ? 844 : 900 },
          locale: lang === 'vi' ? 'vi-VN' : 'en-US',
        });
        const page = await context.newPage();
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('request', (request) => seen.push(request.url()));
        await page.goto(`${studio.url}#${id}`);
        await expect(page.locator('#path')).toHaveText(words.path(1));
        return page;
      };
      const remove = async (page: Page, block: string) => {
        const frame = editor(page);
        const edit = frame.getByRole('button', { name: words.edit, exact: true });
        if ((await edit.getAttribute('aria-pressed')) !== 'true') await edit.click();
        await frame.locator(`.ak-ed-doc [data-block-id="${block}"]`).click();
        const button = frame.getByRole('button', { name: words.remove });
        // A narrow editor keeps block actions behind its own More button.
        if (!(await button.isVisible())) {
          await frame.getByRole('button', { name: words.more, exact: true }).click();
        }
        await button.click();
      };
      const save = (page: Page) =>
        editor(page).getByRole('button', { name: words.save, exact: true }).click();
      const shot = (page: Page, name: string) =>
        page.screenshot({ path: info.outputPath(`${name}-${lang}-${width}.png`) });
      try {
        const a = await open();
        const b = await open();
        await expect(a.locator('#new, #import, #rename').filter({ visible: true })).toHaveCount(0);

        await remove(b, 'extra');
        await save(b);
        await expect(b.locator('#path')).toHaveText(words.path(2));

        await remove(a, 'last');
        await save(a);
        const question = editor(a).getByRole('alertdialog');
        await expect(question).toContainText(words.question);
        await expect(question).not.toContainText(/disk|đĩa/);
        await expect(a.locator('#conflict-title')).toHaveText(words.title);
        await shot(a, 'conflict');
        // The editor's answers and the panel's buttons are all on screen at once.
        for (const button of await question.getByRole('button').all()) await reachable(a, button);
        await reachable(a, a.locator('#conflict-show'));
        if (width < 800) await a.getByText(words.what, { exact: true }).click();
        await expect(a.locator('#conflict-theirs')).toContainText('A paragraph to remove.');
        await expect(a.locator('#conflict-mine')).toContainText('Closing words.');
        // Removing a block does not report its neighbour as moved.
        await expect(a.locator('#conflict-theirs li')).toHaveCount(1);
        await expect(a.locator('#conflict-mine li')).toHaveCount(1);
        await shot(a, 'differences');
        for (const button of await question.getByRole('button').all()) await reachable(a, button);
        await a.getByRole('button', { name: lang === 'vi' ? 'Giao diện' : 'Theme' }).click();
        await a.waitForTimeout(1500);
        await shot(a, 'dark');

        // Cancel, then show theirs by keyboard: what A did comes back as a draft.
        await question.getByRole('button', { name: words.cancel }).click();
        await a.locator('#conflict-show').focus();
        await a.keyboard.press('Enter');
        await expect(a.locator('#path')).toHaveText(words.path(2));
        await expect(editor(a).getByText(words.draft)).toBeVisible();
        await editor(a).getByRole('button', { name: words.restoreDraft }).click();

        // Cloud goes away: the page says the words are kept, and they are.
        network.offline = true;
        await save(a);
        await expect(a.locator('#banner')).toContainText(words.offline);
        await expect(editor(a).locator('body')).toContainText(words.kept);
        await expect(editor(a).locator('body')).not.toContainText(
          /file is unchanged|tệp chưa thay đổi/,
        );
        await shot(a, 'offline');
        await a.reload().catch(() => {});
        network.offline = false;
        await a.reload();
        await expect(editor(a).getByText(words.draft)).toBeVisible();
        await editor(a).getByRole('button', { name: words.restoreDraft }).click();
        await save(a);
        // The words were typed on revision 1, so revision 2 is not replaced unasked.
        await expect(question).toContainText(words.question);
        await question.getByRole('button', { name: words.overwrite }).click();
        await expect(a.locator('#path')).toHaveText(words.path(3));
        await expect(a.locator('#conflict')).toBeHidden();

        // Another device saves; A is told when it comes back to the window.
        await b.reload();
        await expect(b.locator('#path')).toHaveText(words.path(3));
        await remove(b, 'intro');
        await save(b);
        await expect(b.locator('#path')).toHaveText(words.path(4));
        await a.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(a.locator('#banner')).toBeVisible();

        // Overwrite saves A's content on top, and theirs stays in history.
        await remove(a, 'extra');
        await save(a);
        await question.getByRole('button', { name: words.overwrite }).click();
        await expect(a.locator('#path')).toHaveText(words.path(5));
        const store = device();
        const theirs = await store.load(id, { revision: '4' });
        const head = await store.load(id);
        if (!theirs.ok || !head.ok) throw new Error('a revision is missing');
        expect(JSON.stringify(theirs.document.spec)).not.toContain('Revenue is steady.');
        expect(JSON.stringify(head.document.spec)).toContain('Revenue is steady.');

        expect(errors).toEqual([]);
        expect(seen.filter((url) => url.includes(TOKEN))).toEqual([]);
        const kept = await a.evaluate(() => JSON.stringify({ ...localStorage }));
        expect(kept + (await a.content())).not.toContain(TOKEN);
      } finally {
        for (const studio of studios) await studio.close();
      }
    });
  }
}
