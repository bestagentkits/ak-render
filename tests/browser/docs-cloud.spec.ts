/**
 * Two devices on one Cloud document in a real browser: two Docs Studios over
 * one in-process documents Worker (real routing, auth and Durable Object
 * classes, in-memory bindings). Nothing leaves the machine.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, expect, type Locator, type Page, test } from '@playwright/test';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { DocumentObject } from '../../apps/cloud/src/document-object.js';
import { DocumentOwnerObject } from '../../apps/cloud/src/document-owner-object.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { createCloudDocumentStore } from '../../src/cloud/cloud-document-store.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { createCloudBackend } from '../../src/studio/docs/docs-cloud-backend.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { STUDIO_STRINGS } from '../../src/studio/docs/docs-studio-strings.js';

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

const SAID = {
  en: {
    kept: 'Draft kept in this browser',
    found: 'Unsaved draft found',
    restoreDraft: 'Restore draft',
    save: 'Save',
    newer: /newer revision/i,
    local: /changed on disk/,
    conflictTitle: 'Revision 2 was saved while you edited revision 1',
    more: 'More options',
    saveAs: 'Save as a new document',
    copy: 'Shared notes (my copy)',
    none: 'no new document was made',
    listOffline: 'your documents are not listed yet',
    offline: 'AK Cloud cannot be reached',
    deleted: 'it was deleted',
    path: (n: number) => `Cloud · revision ${n}`,
  },
  vi: {
    kept: 'Đã giữ bản nháp trong trình duyệt',
    found: 'Tìm thấy bản nháp chưa lưu',
    restoreDraft: 'Khôi phục bản nháp',
    save: 'Lưu',
    newer: /bản sửa mới hơn/i,
    local: /đã thay đổi trên đĩa/,
    conflictTitle: 'Bản sửa 2 đã được lưu trong khi bạn sửa bản 1',
    more: 'Tùy chọn khác',
    saveAs: 'Lưu thành tài liệu mới',
    copy: 'Shared notes (bản của tôi)',
    none: 'chưa tạo tài liệu mới',
    listOffline: 'chưa liệt kê được tài liệu',
    offline: 'Không kết nối được AK Cloud',
    deleted: 'tài liệu đã bị xoá',
    path: (n: number) => `Cloud · bản sửa ${n}`,
  },
} as const;
type Lang = keyof typeof SAID;
const LANGS = ['en', 'vi'] as const;

/** A person's browser: one profile, in the language and size asked for. */
async function browserFor(browser: Browser, lang: Lang, width = 1440) {
  const context = await browser.newContext({
    viewport: { width, height: width < 700 ? 844 : 900 },
    locale: lang === 'vi' ? 'vi-VN' : 'en-US',
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  return { context, page, errors };
}

/** Open the editor on what Studio shows and type at the end of one paragraph. */
async function typeInto(page: Page, lang: Lang, words: string): Promise<void> {
  await page.locator('#write').click();
  await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(` ${words}`);
  await expect(editor(page).locator('body')).toContainText(SAID[lang].kept);
}

const pressSave = (page: Page, lang: Lang) =>
  editor(page).getByRole('button', { name: SAID[lang].save, exact: true }).click();

const restoreDraft = (page: Page, lang: Lang) =>
  editor(page).getByRole('button', { name: SAID[lang].restoreDraft }).click();

/** While set, this browser refuses to store a draft, so only the journal can keep the words. */
async function refusableStorage(page: Page): Promise<(refused: boolean) => Promise<void>> {
  await page.addInitScript(() => {
    if (location.protocol !== 'http:') return;
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      if (localStorage.getItem('test:no-drafts') !== null)
        throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  return (refused) =>
    page.evaluate((on) => {
      if (on) localStorage.setItem('test:no-drafts', '1');
      else localStorage.removeItem('test:no-drafts');
    }, refused);
}

const storageKeys = (page: Page, prefix: string) =>
  page.evaluate(
    (wanted) => Object.keys(localStorage).filter((key) => key.startsWith(wanted)),
    prefix,
  );

const databases = (page: Page) =>
  page.evaluate(async () => (await indexedDB.databases()).map((db) => db.name ?? '').sort());

/** One Cloud document, and a person with a Studio on it. */
async function onOneDocument(browser: Browser, lang: Lang, width = 1440) {
  const bindings = cloudEnv();
  const network = { offline: false };
  /** The service's HTTP API, as this machine reaches it. */
  const send = async (url: string, init?: RequestInit) => {
    if (network.offline) throw new TypeError('offline');
    return handleRequest(new Request(url, init), bindings, new Date());
  };
  const device = () =>
    createCloudDocumentStore(
      createCloudDocumentsClient({ baseUrl: ORIGIN, token: TOKEN, fetch: send }),
    );
  const made = await device().create(spec);
  if (!made.ok) throw new Error(made.message);
  const id = made.document.id;
  const start = (draftScope: string, port = 0) =>
    startDocsStudio({
      backend: createCloudBackend({ draftScope, store: device(), editorCompiler: bundle }),
      port,
    });
  let studio = await start('one');
  const { context, page, errors } = await browserFor(browser, lang, width);
  const url = () => `${studio.url}#${id}`;
  return {
    network,
    send,
    device,
    id,
    page,
    errors,
    url,
    get port() {
      return studio.port;
    },
    /** The same address in the browser, now served for another account. */
    async signInAs(draftScope: string) {
      const { port } = studio;
      await page.goto('about:blank');
      await studio.close();
      studio = await start(draftScope, port);
    },
    async open(revision = 1) {
      // The same address again would not load the page afresh.
      await page.goto('about:blank');
      await page.goto(url());
      await expect(page.locator('#path')).toHaveText(SAID[lang].path(revision));
      await expect(page.locator('#write')).toBeVisible();
    },
    /** Another device saves a newer revision. */
    async elsewhere(text: string) {
      const other = device();
      const head = await other.load(id);
      if (!head.ok) throw new Error(head.message);
      const next = structuredClone(head.document.spec) as unknown as typeof spec;
      (next.blocks[3] as { text: string }).text = text;
      const saved = await other.save({
        id,
        spec: next,
        baseRevision: head.document.revision.id,
        actor: { kind: 'person' },
      });
      if (!saved.ok) throw new Error(saved.message);
    },
    async close() {
      await context.close();
      await studio.close();
    },
  };
}

/** A folder Studio, for what must hold for local files too. */
async function onOneFile(folder: string, port = 0) {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'notes.json');
  writeFileSync(file, JSON.stringify(spec, null, 2));
  const studio = await startDocsStudio({ root: folder, editorCompiler: bundle, port });
  return { file, studio };
}

/** The banner is in the page's flow: no toast, nothing under it, nothing off screen. */
async function bannerClearOfControls(page: Page): Promise<void> {
  await expect(page.locator('#banner')).toBeVisible();
  await expect(page.locator('#toast')).toBeHidden();
  const banner = await page.locator('#banner').boundingBox();
  const host = await page.locator('#frame-host').boundingBox();
  if (banner !== null && host !== null) {
    expect(banner.y + banner.height).toBeLessThanOrEqual(host.y + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  for (const control of await page.locator('header button, #banner button').all()) {
    // A disabled button offers nothing to cover.
    if ((await control.isVisible()) && (await control.isEnabled()))
      await control.click({ trial: true });
  }
}

/** Everything a person can read or hear on the page and in the editor. */
async function wording(page: Page): Promise<string> {
  const read = () => {
    const attributes = [...document.querySelectorAll<HTMLElement>('[title], [aria-label]')]
      .filter((node) => node.getClientRects().length > 0)
      .map(
        (node) => `${node.getAttribute('title') ?? ''} ${node.getAttribute('aria-label') ?? ''}`,
      );
    return `${document.body.innerText}\n${attributes.join('\n')}`;
  };
  const texts = [await page.evaluate(read)];
  const frame = await (await page.locator('#frame-host iframe').elementHandle())?.contentFrame();
  if (frame) texts.push(await frame.evaluate(read));
  return texts.join('\n');
}

for (const lang of LANGS) {
  const said = SAID[lang];
  const shell = STUDIO_STRINGS[lang];

  for (const width of [390, 768, 1440]) {
    test(`a document deleted under unsaved words hands them over, ${lang} at ${width}`, async ({
      browser,
    }, info) => {
      const it = await onOneDocument(browser, lang, width);
      try {
        await it.open();
        await typeInto(it.page, lang, 'Words to keep.');
        const gone = await it.send(`${ORIGIN}/v1/documents/${it.id.replace('doc-', 'doc_')}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${TOKEN}`, 'idempotency-key': 'delete-under-edit' },
        });
        expect(gone.status).toBe(200);
        await pressSave(it.page, lang);
        await expect(it.page.locator('#banner')).toContainText(said.deleted);
        await bannerClearOfControls(it.page);
        await it.page.screenshot({ path: info.outputPath(`gone-${lang}-${width}.png`) });
        const button = it.page.getByRole('button', { name: shell.keepText });
        await reachable(it.page, button);
        const [download] = await Promise.all([it.page.waitForEvent('download'), button.click()]);
        expect(download.suggestedFilename()).toMatch(/-unsaved\.json$/);
        const text = JSON.parse(readFileSync(await download.path(), 'utf8')) as typeof spec;
        expect(JSON.stringify(text)).toContain('Revenue is steady. Words to keep.');
        expect(JSON.stringify(text)).toContain('Closing words.');
        // Coming back to the window neither drops the words nor the way out.
        await it.page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(it.page.locator('#banner')).toContainText(said.deleted);
        await expect(button).toBeVisible();
        await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('Words to keep.');
        expect(it.errors).toEqual([]);
      } finally {
        await it.close();
      }
    });

    test(`starting offline offers Retry, ${lang} at ${width}`, async ({ browser }, info) => {
      const it = await onOneDocument(browser, lang, width);
      try {
        it.network.offline = true;
        await it.page.goto(it.url());
        await expect(it.page.locator('#banner')).toContainText(said.listOffline);
        await bannerClearOfControls(it.page);
        await it.page.screenshot({ path: info.outputPath(`start-offline-${lang}-${width}.png`) });
        const retry = it.page.getByRole('button', { name: shell.retry });
        await reachable(it.page, retry);
        it.network.offline = false;
        await retry.click();
        await expect(it.page.locator('#path')).toHaveText(said.path(1));
        await expect(it.page.locator('#banner')).toBeHidden();
        await expect(it.page.locator('#write')).toBeFocused();
        expect(it.errors).toEqual([]);
      } finally {
        await it.close();
      }
    });
  }

  test(`drafts of two accounts stay apart, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      await typeInto(it.page, lang, 'Only for the first.');
      await it.signInAs('two');
      await it.open();
      // The recovery card comes after the page is ready.
      await it.page.waitForTimeout(1500);
      await expect(editor(it.page).getByText(said.found)).toHaveCount(0);
      await expect(editor(it.page).locator('body')).not.toContainText('Only for the first.');
      await it.signInAs('one');
      await it.open();
      await expect(editor(it.page).getByText(said.found)).toBeVisible();
      expect(await databases(it.page)).toEqual(['ak-render-cloud-one', 'ak-render-cloud-two']);
    } finally {
      await it.close();
    }
  });

  test(`discarding all Cloud drafts leaves local files' drafts, ${lang}`, async ({
    browser,
  }, info) => {
    const it = await onOneDocument(browser, lang);
    const { port } = it;
    const folder = info.outputPath('local');
    try {
      await it.open();
      await typeInto(it.page, lang, 'Cloud words.');
      // A journal entry an earlier tab left, and one of a local file's.
      await it.page.evaluate(() => {
        localStorage.setItem('ak-render:cloud-journal:two:doc-other|/drafts/cloud/x|s', '{}');
        localStorage.setItem('ak-render:journal:doc-local|/drafts/y|s', '{}');
      });
      const discard = it.page.getByRole('button', { name: shell.discardDrafts });
      await reachable(it.page, discard);
      await discard.click();
      await expect(it.page.locator('#confirm-text')).toHaveText(shell.discardText);
      await it.page.locator('#confirm-dialog button[value="no"]').click();
      expect(await storageKeys(it.page, 'ak-render:cloud-journal:')).toHaveLength(1);
      await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('Cloud words.');

      await discard.click();
      await it.page.locator('#confirm-yes').click();
      await expect(it.page.locator('#toast')).toHaveText(shell.discardedDrafts);
      expect(await storageKeys(it.page, 'ak-render:cloud-journal:')).toEqual([]);
      expect(await storageKeys(it.page, 'ak-render:journal:')).toHaveLength(1);
      await expect(editor(it.page).locator('body')).not.toContainText('Cloud words.');
      await it.page.reload();
      await expect(it.page.locator('#write')).toBeVisible();
      await it.page.waitForTimeout(1500);
      await expect(editor(it.page).getByText(said.found)).toHaveCount(0);
    } finally {
      await it.close();
    }
    // The same address, serving a folder: its drafts are not Cloud drafts.
    const local = await onOneFile(folder, port);
    const person = await browserFor(browser, lang);
    let studio = local.studio;
    try {
      const { page } = person;
      await page.goto(studio.url);
      await expect(page.locator('#write')).toBeVisible();
      await typeInto(page, lang, 'Local words.');
      await page.goto('about:blank');
      await studio.close();
      const cloud = await startDocsStudio({
        backend: createCloudBackend({
          draftScope: 'one',
          store: it.device(),
          editorCompiler: bundle,
        }),
        port,
      });
      try {
        await page.goto(`${cloud.url}#${it.id}`);
        await expect(page.locator('#write')).toBeVisible();
        await page.getByRole('button', { name: shell.discardDrafts }).click();
        await page.locator('#confirm-yes').click();
        await expect(page.locator('#toast')).toHaveText(shell.discardedDrafts);
        await page.goto('about:blank');
      } finally {
        await cloud.close();
      }
      studio = await startDocsStudio({ root: folder, editorCompiler: bundle, port });
      await page.goto(studio.url);
      await expect(editor(page).getByText(said.found)).toBeVisible();
    } finally {
      await person.context.close();
      await studio.close();
    }
  });

  for (const kept of ['draft', 'journal'] as const) {
    test(`words from a ${kept} meet a newer revision as a conflict, ${lang}`, async ({
      browser,
    }) => {
      const it = await onOneDocument(browser, lang);
      try {
        const refuse = await refusableStorage(it.page);
        await it.open();
        if (kept === 'journal') {
          await refuse(true);
          await it.page.locator('#write').click();
          await editor(it.page).locator('.ak-ed-doc [data-block-id="intro"]').click();
          await it.page.keyboard.press('End');
          await it.page.keyboard.type(' Typed here.');
        } else await typeInto(it.page, lang, 'Typed here.');
        await it.elsewhere('Closing words from elsewhere.');
        if (kept === 'journal') {
          // Leaving writes what storage refused into the journal.
          await it.page.goto('about:blank');
          await it.page.goto(`${it.url().split('#')[0]}`);
          expect(await storageKeys(it.page, 'ak-render:cloud-journal:')).toHaveLength(1);
          await refuse(false);
          await it.page.goto('about:blank');
        }
        await it.open(2);
        await restoreDraft(it.page, lang);
        await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('Typed here.');
        await pressSave(it.page, lang);
        await expect(editor(it.page).getByRole('alertdialog')).toContainText(said.newer);
        const head = await it.device().load(it.id);
        if (!head.ok) throw new Error(head.message);
        expect(head.document.revision.id).toBe('2');
      } finally {
        await it.close();
      }
    });

    test(`a local file's ${kept} meets a newer file as a conflict, ${lang}`, async ({
      browser,
    }, info) => {
      const local = await onOneFile(info.outputPath('local'));
      const person = await browserFor(browser, lang);
      try {
        const { page } = person;
        const refuse = await refusableStorage(page);
        await page.goto(local.studio.url);
        await expect(page.locator('#write')).toBeVisible();
        if (kept === 'journal') {
          await refuse(true);
          await page.locator('#write').click();
          await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
          await page.keyboard.press('End');
          await page.keyboard.type(' Typed here.');
        } else await typeInto(page, lang, 'Typed here.');
        const newer = readFileSync(local.file, 'utf8').replace('Closing words.', 'From elsewhere.');
        writeFileSync(local.file, newer);
        if (kept === 'journal') {
          await page.goto('about:blank');
          await page.goto(local.studio.url.split('#')[0] as string);
          expect(await storageKeys(page, 'ak-render:journal:')).toHaveLength(1);
          await refuse(false);
          await page.goto('about:blank');
        }
        await page.goto(local.studio.url);
        await expect(page.locator('#write')).toBeVisible();
        await restoreDraft(page, lang);
        await pressSave(page, lang);
        await expect(editor(page).getByRole('alertdialog')).toContainText(said.local);
        expect(readFileSync(local.file, 'utf8')).toContain('From elsewhere.');
      } finally {
        await person.context.close();
        await local.studio.close();
      }
    });
  }

  test(`save as new asks for a title, ${lang}`, async ({ browser }, info) => {
    const it = await onOneDocument(browser, lang, 390);
    try {
      await it.open();
      await typeInto(it.page, lang, 'Mine.');
      const saveAs = async () => {
        // The menu stays open after one of its choices, so open it only when it is closed.
        const more = editor(it.page).getByRole('button', { name: said.more });
        if ((await more.getAttribute('aria-expanded')) === 'false') await more.click();
        await editor(it.page).getByRole('button', { name: said.saveAs }).click();
      };
      await saveAs();
      const title = it.page.locator('#name-dialog input[name="title"]');
      await expect(title).toHaveValue(said.copy);
      await expect(title).toBeFocused();
      await expect(it.page.locator('#name-dialog input[name="path"]')).toBeHidden();
      await reachable(it.page, it.page.locator('#name-submit'));
      await it.page.screenshot({ path: info.outputPath(`save-as-new-${lang}.png`) });
      await it.page.locator('#name-dialog [data-close]').click();
      await expect(editor(it.page).locator('body')).toContainText(said.none);
      expect(await it.device().list()).toHaveLength(1);
      await saveAs();
      await title.fill('Notes for Friday');
      await it.page.locator('#name-submit').click();
      await expect(it.page.locator('#toast')).toContainText('Notes for Friday');
      const titles = (await it.device().list()).map((item) => item.title).sort();
      expect(titles).toEqual(['Notes for Friday', 'Shared notes']);
      await it.page.locator('#toast').getByRole('button', { name: shell.open }).click();
      // The document being left still holds the typed words unsaved, so Studio asks.
      await expect(it.page.locator('#confirm-text')).toHaveText(shell.leaveText);
      await it.page.locator('#confirm-yes').click();
      await expect(it.page.locator('#title')).toHaveText('Notes for Friday');
      await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('Mine.');
    } finally {
      await it.close();
    }
  });

  test(`a refused restore offers Reload, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.elsewhere('Second.');
      await it.open(2);
      await it.page.locator('#history-toggle').click();
      await expect(it.page.locator('#revisions .rev')).toHaveCount(2);
      await it.elsewhere('Third.');
      await it.page
        .locator('#revisions .rev')
        .nth(1)
        .getByRole('button', { name: shell.restore })
        .click();
      await it.page.locator('#confirm-yes').click();
      const reload = it.page.getByRole('button', { name: shell.cloud_reload });
      await expect(reload).toBeVisible();
      await reload.click();
      await expect(it.page.locator('#path')).toHaveText(said.path(3));
    } finally {
      await it.close();
    }
  });

  test(`hiding the comparison leaves focus on Write, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      await typeInto(it.page, lang, 'Mine.');
      await it.elsewhere('Theirs.');
      await pressSave(it.page, lang);
      await expect(it.page.locator('#conflict-title')).toHaveText(said.conflictTitle);
      await it.page.locator('#conflict-hide').focus();
      await it.page.keyboard.press('Enter');
      await expect(it.page.locator('#conflict')).toBeHidden();
      await expect(it.page.locator('#write')).toBeFocused();
    } finally {
      await it.close();
    }
  });

  test(`offline, history comes back and a language change keeps the title, ${lang}`, async ({
    browser,
  }) => {
    const other: Lang = lang === 'en' ? 'vi' : 'en';
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      it.network.offline = true;
      await it.page.locator('#history-toggle').click();
      await expect(it.page.locator('#revisions')).toHaveText(shell.historyDown);
      await it.page.locator('#language').click();
      await expect(it.page.locator('#banner')).toContainText(SAID[other].offline);
      await expect(it.page.locator('#title')).toHaveText('Shared notes');
      await expect(it.page.locator('#path')).toHaveText(SAID[other].path(1));
      await expect(it.page.locator('#language')).toBeFocused();
      it.network.offline = false;
      await it.page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(it.page.locator('#revisions .rev.head')).toBeVisible();
      await expect(it.page.locator('#banner')).toBeHidden();
    } finally {
      await it.close();
    }
  });

  test(`Studio never calls a Cloud document a file, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    const never = lang === 'en' ? /\bfile\b/i : /tệp/i;
    const read: Record<string, string> = {};
    // The one command the banner quotes takes a file the person downloaded.
    const look = async (where: string) => {
      read[where] = (await wording(it.page)).replaceAll('<file>', '');
    };
    try {
      await it.open();
      await look('open');
      await typeInto(it.page, lang, 'Mine.');
      await editor(it.page).getByRole('button', { name: said.more }).click();
      await look('save menu');
      await it.page.keyboard.press('Escape');
      await it.page.locator('#history-toggle').click();
      await look('history');
      await it.page.locator('#history-close').click();
      await it.page.locator('#export').click();
      await look('export');
      await it.page.locator('#export-dialog [data-close]').click();
      it.network.offline = true;
      await pressSave(it.page, lang);
      await expect(it.page.locator('#banner')).toContainText(said.offline);
      await bannerClearOfControls(it.page);
      await look('offline');
      it.network.offline = false;
      await it.page.reload();
      await expect(editor(it.page).getByText(said.found)).toBeVisible();
      await look('recovery');
      await it.page.locator('#discard-drafts').click();
      await look('discard question');
      await it.page.locator('#confirm-dialog button[value="no"]').click();
      await restoreDraft(it.page, lang);
      await it.elsewhere('Theirs.');
      await pressSave(it.page, lang);
      await expect(it.page.locator('#conflict-title')).toHaveText(said.conflictTitle);
      await look('conflict');
      await it.page.locator('#conflict-hide').click();
      await it.page.locator('#history-toggle').click();
      const restore = it.page.getByRole('button', { name: shell.restore });
      await restore.last().click();
      await expect(it.page.locator('#confirm-dialog')).toBeVisible();
      await look('restore question');
      await it.page.locator('#confirm-dialog button[value="no"]').click();
      await it.page.locator('#history-close').click();
      const gone = await it.send(`${ORIGIN}/v1/documents/${it.id.replace('doc-', 'doc_')}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${TOKEN}`, 'idempotency-key': 'delete-for-wording' },
      });
      expect(gone.status).toBe(200);
      await it.page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(it.page.locator('#banner')).toContainText(said.deleted);
      await look('deleted');
      for (const [where, text] of Object.entries(read)) {
        const lines = text.split('\n').filter((line) => never.test(line));
        expect(lines, where).toEqual([]);
      }
    } finally {
      await it.close();
    }
  });
}
