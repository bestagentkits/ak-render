/**
 * Two devices on one Cloud document in a real browser: two Docs Studios over
 * one in-process documents Worker (real routing, auth and Durable Object
 * classes, in-memory bindings). Nothing leaves the machine.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type Browser,
  expect,
  type Locator,
  type Page,
  type TestInfo,
  test,
} from '@playwright/test';
import type { Env } from '../../apps/cloud/src/bindings.js';
import { DocumentObject } from '../../apps/cloud/src/document-object.js';
import { DocumentOwnerObject } from '../../apps/cloud/src/document-owner-object.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import {
  buildDeckEditorCompiler,
  buildEditorCompiler,
} from '../../scripts/editor-compiler-bundle.mjs';
import { createCloudDocumentStore } from '../../src/cloud/cloud-document-store.js';
import { createCloudDocumentsClient } from '../../src/cloud/cloud-documents-client.js';
import { createCloudBackend } from '../../src/studio/docs/docs-cloud-backend.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { STUDIO_STRINGS } from '../../src/studio/docs/docs-studio-strings.js';
import { cloudDeck, PRIVATE_DOT, PUBLIC_DOT } from '../unit/support/cloud-deck.js';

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
  globalThis.fetch = async (_url, init) =>
    Response.json({
      schemaVersion: 1,
      status: 'active',
      userId:
        new Headers(init?.headers).get('authorization') === `Bearer ${TOKEN}-reader`
          ? 'reader'
          : 'user-1',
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

// A choice still loading has a frame of its own, out of sight.
const editor = (page: Page) => page.frameLocator('#frame-host iframe:not(.loading)');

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

/** Studio lists once to choose and again when the document is on screen. */
async function openCloudPage(page: Page, url: string) {
  let lists = 0;
  const listed = page.waitForResponse(
    (response) => /api\/documents\?/.test(response.url()) && ++lists === 2,
  );
  await page.goto(url);
  await (await listed).finished();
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
        await openCloudPage(page, `${studio.url}#${id}`);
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
        await expect(
          a.locator('#new, #import, #rename, #duplicate').filter({ visible: true }),
        ).toHaveCount(0);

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
  const network: {
    offline: boolean;
    /** When set, may answer a request itself, as a refusing service would. */
    answer?: ((url: string, init?: RequestInit) => Response | undefined) | undefined;
  } = { offline: false };
  /** The service's HTTP API, as this machine reaches it. */
  const send = async (url: string, init?: RequestInit) => {
    if (network.offline) throw new TypeError('offline');
    const own = network.answer?.(url, init);
    if (own !== undefined) return own;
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
      backend: createCloudBackend({
        draftScope,
        store: device(),
        editorCompiler: bundle,
        commandSuffix: ' --workspace ws-9',
      }),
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
      await openCloudPage(page, url());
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
async function bannerClearOfControls(page: Page, box = '#banner', overlay = false): Promise<void> {
  await expect(page.locator(box)).toBeVisible();
  await expect(page.locator('#toast')).toBeHidden();
  const banner = await page.locator(box).boundingBox();
  const host = await page.locator('#frame-host').boundingBox();
  if (banner !== null && host !== null) {
    // What overlays starts where the page does, below every control of the shell.
    if (overlay) expect(banner.y).toBeGreaterThanOrEqual(host.y - 1);
    else expect(banner.y + banner.height).toBeLessThanOrEqual(host.y + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  for (const control of await page.locator('header button, #banner button, #said button').all()) {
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

/** A refusal in the service's own shape. */
const refusing = (status: number, code: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ ok: false, code, message: 'refused' }), { status, headers });

/** Coming back to the window looks at Cloud again; wait for that look to land. */
async function lookedAgain(page: Page): Promise<void> {
  const answered = page.waitForResponse((response) => /api\/documents?\?/.test(response.url()));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await answered;
  await page.waitForTimeout(400);
}

/** A changed banner at a phone and a desktop width, clear of the controls. */
async function pictured(page: Page, info: TestInfo, name: string, box = '#banner'): Promise<void> {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
    await bannerClearOfControls(page, box);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`) });
  }
  // Back to the desktop layout for what follows.
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function deleteDocument(
  send: (url: string, init?: RequestInit) => Promise<Response>,
  id: string,
): Promise<void> {
  const gone = await send(`${ORIGIN}/v1/documents/${id.replace('doc-', 'doc_')}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${TOKEN}`, 'idempotency-key': `delete-${id}` },
  });
  expect(gone.status).toBe(200);
}

/** History is not offered inside Studio, so the panel is shown by hand. */
const showHistoryPanel = (page: Page) =>
  editor(page)
    .locator('.ak-ed-panel')
    .evaluate((panel) => {
      (panel as HTMLElement).hidden = false;
    });

async function keepVersion(page: Page, name: string): Promise<void> {
  await showHistoryPanel(page);
  await editor(page).locator('.ak-ed-snap-name').fill(name);
  await editor(page).locator('.ak-ed-snap-name').press('Enter');
  await expect(editor(page).locator('.ak-ed-snaps')).toContainText(name);
}

for (const lang of LANGS) {
  const said = SAID[lang];
  const shell = STUDIO_STRINGS[lang];
  const signIn = lang === 'vi' ? /bản nháp.*kh(oá|óa) cũ/i : /drafts.*old key/i;

  for (const raised of ['failed open', 'refused export', 'refused save'] as const) {
    test(`a ${raised} does not hide a newer revision, ${lang}`, async ({ browser }, info) => {
      const it = await onOneDocument(browser, lang);
      try {
        const second = await it.device().create({ ...spec, meta: { title: 'Second notes' } });
        if (!second.ok) throw new Error(second.message);
        await it.open();
        const said = it.page
          .getByRole('alert')
          .filter({ hasText: raised === 'failed open' ? 'Second notes' : shell.errorNotAllowed });
        if (raised === 'failed open') {
          await deleteDocument(it.send, second.document.id);
          await it.page.locator('.doc', { hasText: 'Second notes' }).click();
        } else if (raised === 'refused export') {
          await it.page.locator('#export').click();
          it.network.answer = () => refusing(403, 'DOC_FORBIDDEN');
          await it.page.locator('#export-form [type="submit"]').click();
        } else {
          await typeInto(it.page, lang, 'Refused once.');
          it.network.answer = (_url, init) =>
            (init?.method ?? 'GET') === 'GET' ? undefined : refusing(403, 'DOC_FORBIDDEN');
          await pressSave(it.page, lang);
        }
        await expect(said).toBeVisible();
        it.network.answer = undefined;
        await it.elsewhere('Saved on the other machine.');
        await lookedAgain(it.page);
        await expect(it.page.locator('#reload')).toBeVisible();
        await expect(said).toBeVisible();
        await pictured(it.page, info, `both-${raised.replace(' ', '-')}-${lang}`);
        const close = it.page.locator('#said-close');
        await close.focus();
        await it.page.keyboard.press('Enter');
        await expect(said).toBeHidden();
        await expect(it.page.locator('#write')).toBeFocused();
        await expect(it.page.locator('#reload')).toBeVisible();
      } finally {
        await it.close();
      }
    });
  }

  test(`a failed open gives the open document its controls back, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      const second = await it.device().create({ ...spec, meta: { title: 'Second notes' } });
      if (!second.ok) throw new Error(second.message);
      await it.open();
      await deleteDocument(it.send, second.document.id);
      await it.page.locator('.doc', { hasText: 'Second notes' }).click();
      await expect(it.page.locator('#said')).toContainText('Second notes');
      await expect(it.page.locator('#path')).toHaveText(said.path(1));
      for (const control of ['#write', '#history-toggle', '#export']) {
        await expect(it.page.locator(control)).toBeVisible();
        await expect(it.page.locator(control)).toBeEnabled();
      }
      await it.page.locator('#write').click();
      await it.page.keyboard.press('End');
      await it.page.keyboard.type(' still here');
      await expect(editor(it.page).locator('body')).toContainText('still here');
    } finally {
      await it.close();
    }
  });

  test(`a refused restore stays said across looks, ${lang}`, async ({ browser }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.elsewhere('Second.');
      await it.open(2);
      await it.page.locator('#history-toggle').click();
      await expect(it.page.locator('#revisions .rev')).toHaveCount(2);
      it.network.answer = (_url, init) =>
        (init?.method ?? 'GET') === 'GET' ? undefined : refusing(403, 'DOC_FORBIDDEN');
      await it.page
        .locator('#revisions .rev')
        .nth(1)
        .getByRole('button', { name: shell.restore })
        .click();
      await it.page.locator('#confirm-yes').click();
      const said = it.page.getByRole('alert').filter({ hasText: shell.errorNotAllowed });
      await expect(said).toBeVisible();
      it.network.answer = undefined;
      await lookedAgain(it.page);
      await expect(said).toBeVisible();
      // The history panel covers the toolbar on a phone.
      await it.page.locator('#history-close').click();
      await pictured(it.page, info, `restore-refused-${lang}`, '#said');
      await it.elsewhere('Third.');
      await lookedAgain(it.page);
      await expect(it.page.locator('#reload')).toBeVisible();
      await expect(said).toBeVisible();
    } finally {
      await it.close();
    }
  });

  test(`focus is not lost when Retry succeeds, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      it.network.answer = () => refusing(429, 'RATE_LIMITED', { 'retry-after': '2' });
      await it.page.locator('#q').fill('Shared');
      const retry = it.page.locator('#retry');
      await expect(retry).toBeVisible();
      it.network.answer = undefined;
      await expect(retry).toBeEnabled({ timeout: 10_000 });
      await retry.focus();
      await it.page.keyboard.press('Enter');
      await expect(retry).toBeHidden();
      await expect(it.page.locator('#write')).toBeFocused();
    } finally {
      await it.close();
    }
  });

  test(`a document that fails to open is named and stays said, ${lang}`, async ({
    browser,
  }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      const second = await it.device().create({ ...spec, meta: { title: 'Second notes' } });
      if (!second.ok) throw new Error(second.message);
      await it.open();
      await deleteDocument(it.send, second.document.id);
      await it.page.locator('.doc', { hasText: 'Second notes' }).click();
      const banner = it.page.locator('#said');
      await expect(banner).toContainText('Second notes');
      await expect(it.page.locator('#said-text')).not.toContainText(said.deleted);
      await expect(it.page.locator('#keep-text')).toBeHidden();
      await lookedAgain(it.page);
      await expect(banner).toBeVisible();
      await expect(banner).toContainText('Second notes');
      await pictured(it.page, info, `open-failed-${lang}`, '#said');
    } finally {
      await it.close();
    }
  });

  test(`a refused save stays said until a save works, ${lang}`, async ({ browser }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      await typeInto(it.page, lang, 'Refused once.');
      it.network.answer = (_url, init) =>
        (init?.method ?? 'GET') === 'GET' ? undefined : refusing(403, 'DOC_FORBIDDEN');
      await pressSave(it.page, lang);
      const banner = it.page.locator('#said');
      await expect(banner).toContainText(shell.errorNotAllowed);
      await lookedAgain(it.page);
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(shell.errorNotAllowed);
      await pictured(it.page, info, `save-refused-${lang}`, '#said');
      it.network.answer = undefined;
      await pressSave(it.page, lang);
      await expect(banner).toBeHidden();
    } finally {
      await it.close();
    }
  });

  test(`a failed export stays said until an export works, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      await it.page.locator('#export').click();
      await expect(it.page.locator('#export-dialog')).toBeVisible();
      it.network.answer = () => refusing(403, 'DOC_FORBIDDEN');
      await it.page.locator('#export-form [type="submit"]').click();
      const banner = it.page.locator('#said');
      await expect(banner).toContainText(shell.errorNotAllowed);
      it.network.answer = undefined;
      await lookedAgain(it.page);
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(shell.errorNotAllowed);
      await it.page.locator('#export').click();
      await Promise.all([
        it.page.waitForEvent('download'),
        it.page.locator('#export-form [type="submit"]').click(),
      ]);
      await expect(banner).toBeHidden();
    } finally {
      await it.close();
    }
  });

  test(`a blocked discard stays said until one works, ${lang}`, async ({ browser }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      // Another tab that holds the drafts open and will not let go.
      const holder = await it.page.context().newPage();
      await holder.goto(it.url().split('#')[0] as string);
      await holder.evaluate(
        () =>
          new Promise<void>((resolve) => {
            const request = indexedDB.open('ak-render-cloud-one');
            request.onsuccess = () => {
              (window as unknown as { held: IDBDatabase }).held = request.result;
              resolve();
            };
          }),
      );
      await it.page.bringToFront();
      const discard = it.page.getByRole('button', { name: shell.discardDrafts });
      await discard.click();
      await expect(it.page.locator('#confirm-text')).toHaveText(shell.discardText);
      expect(shell.discardText).toContain(lang === 'vi' ? 'địa chỉ này' : 'at this address');
      await it.page.locator('#confirm-yes').click();
      const banner = it.page.locator('#said');
      await expect(banner).toContainText(shell.discardBlocked);
      await lookedAgain(it.page);
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(shell.discardBlocked);
      await pictured(it.page, info, `discard-blocked-${lang}`, '#said');
      await holder.close();
      await discard.click();
      await it.page.locator('#confirm-yes').click();
      await expect(it.page.locator('#toast')).toHaveText(shell.discardedDrafts);
      await expect(banner).toBeHidden();
    } finally {
      await it.close();
    }
  });

  test(`a rate-limited first list offers Retry after the wait, ${lang}`, async ({
    browser,
  }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      it.network.answer = () => refusing(429, 'RATE_LIMITED', { 'retry-after': '6' });
      await it.page.goto(it.url());
      const retry = it.page.locator('#retry');
      await expect(retry).toBeVisible();
      await expect(retry).toBeDisabled();
      await expect(it.page.locator('#banner')).toContainText('6');
      await pictured(it.page, info, `list-busy-${lang}`);
      it.network.answer = undefined;
      await expect(retry).toBeEnabled({ timeout: 15_000 });
      await retry.click();
      await expect(it.page.locator('#path')).toHaveText(said.path(1));
      await expect(it.page.locator('#banner')).toBeHidden();
    } finally {
      await it.close();
    }
  });

  test(`the deleted banner offers only what is there, ${lang}`, async ({ browser }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.page.goto(`${it.url().split('#')[0]}#doc-${'0'.repeat(26)}`);
      const refusal = it.page.locator('#said');
      await expect(refusal).toBeVisible();
      await expect(it.page.locator('#said-text')).not.toContainText(shell.keepText);
      await expect(it.page.locator('#keep-text')).toBeHidden();
      const banner = it.page.locator('#banner');
      await it.open();
      await typeInto(it.page, lang, 'Words to keep.');
      await deleteDocument(it.send, it.id);
      await pressSave(it.page, lang);
      await expect(banner).toContainText('push <file> --new --workspace ws-9');
      const [download] = await Promise.all([
        it.page.waitForEvent('download'),
        it.page.locator('#keep-text').click(),
      ]);
      expect(download.suggestedFilename()).toBe('shared-notes-unsaved.json');
      await pictured(it.page, info, `deleted-${lang}`);
    } finally {
      await it.close();
    }
  });

  test(`a list that already loaded is not called missing, ${lang}`, async ({ browser }, info) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      it.network.offline = true;
      await it.page.locator('#q').fill('Shared');
      const banner = it.page.locator('#banner');
      await expect(banner).toContainText(said.offline);
      await expect(banner).not.toContainText(said.listOffline);
      await expect(it.page.locator('.doc')).toHaveCount(1);
      await pictured(it.page, info, `list-held-${lang}`);
    } finally {
      await it.close();
    }
  });

  for (const moment of ['a save', 'a look at Cloud'] as const) {
    test(`a sign-in refused at ${moment} hands the words over, ${lang}`, async ({
      browser,
    }, info) => {
      const it = await onOneDocument(browser, lang);
      try {
        await it.open();
        await typeInto(it.page, lang, 'Signed out words.');
        it.network.answer = () => refusing(401, 'UNAUTHENTICATED');
        if (moment === 'a save') await pressSave(it.page, lang);
        else await it.page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(it.page.locator('#banner')).toContainText(signIn);
        const [download] = await Promise.all([
          it.page.waitForEvent('download'),
          it.page.locator('#keep-text').click(),
        ]);
        expect(readFileSync(await download.path(), 'utf8')).toContain('Signed out words.');
        await pictured(it.page, info, `signed-out-${lang}`);
      } finally {
        await it.close();
      }
    });
  }

  for (const known of [true, false]) {
    test(`discard with no way to list databases, names ${known ? 'known' : 'unknown'}, ${lang}`, async ({
      browser,
    }, info) => {
      const it = await onOneDocument(browser, lang);
      try {
        await it.page.addInitScript(() => {
          Object.defineProperty(IDBFactory.prototype, 'databases', {
            configurable: true,
            value: undefined,
          });
        });
        const discard = it.page.getByRole('button', { name: shell.discardDrafts });
        if (known) {
          await it.open();
          await typeInto(it.page, lang, 'To be discarded.');
        } else {
          it.network.offline = true;
          await it.page.goto(it.url());
          await expect(it.page.locator('#banner')).toBeVisible();
        }
        await discard.click();
        await it.page.locator('#confirm-yes').click();
        if (known) {
          await expect(it.page.locator('#toast')).toHaveText(shell.discardedDrafts);
          await it.page.reload();
          await expect(it.page.locator('#write')).toBeVisible();
          await it.page.waitForTimeout(1500);
          await expect(editor(it.page).getByText(said.found)).toHaveCount(0);
        } else {
          await expect(it.page.locator('#said')).toContainText(
            lang === 'vi' ? 'Không bỏ được' : 'could not be discarded',
          );
          await expect(it.page.locator('#toast')).toBeHidden();
          await pictured(it.page, info, `discard-unknown-${lang}`, '#said');
        }
      } finally {
        await it.close();
      }
    });
  }

  for (const where of ['a Cloud document', 'a local file'] as const) {
    test(`a kept version of ${where} restored over newer text is a conflict, ${lang}`, async ({
      browser,
    }, info) => {
      const cloud = where === 'a Cloud document';
      const it = cloud ? await onOneDocument(browser, lang) : undefined;
      const local = cloud ? undefined : await onOneFile(info.outputPath('local'));
      const person = cloud ? undefined : await browserFor(browser, lang);
      const page = (it?.page ?? person?.page) as Page;
      let revision = 1;
      const load = async () => {
        if (it) return it.open(revision);
        await page.goto('about:blank');
        await page.goto(local?.studio.url as string);
        await expect(page.locator('#write')).toBeVisible();
      };
      try {
        await load();
        await typeInto(page, lang, 'Kept version.');
        await keepVersion(page, 'Mine');
        if (it) {
          await it.elsewhere('Closing words from elsewhere.');
          revision = 2;
        } else {
          const text = readFileSync(local?.file as string, 'utf8');
          writeFileSync(local?.file as string, text.replace('Closing words.', 'From elsewhere.'));
        }
        await load();
        // Keeping another version lists the earlier ones again.
        await keepVersion(page, 'As opened');
        const mine = editor(page).locator('.ak-ed-snaps li', { hasText: 'Mine' }).first();
        await mine.getByRole('button', { name: lang === 'vi' ? /Khôi phục/ : /Restore/ }).click();
        const confirm = mine.getByRole('button', {
          name: lang === 'vi' ? /Khôi phục/ : /Restore/,
        });
        if ((await confirm.count()) > 0) await confirm.last().click();
        await expect(editor(page).locator('.ak-ed-doc')).toContainText('Kept version.');
        await pressSave(page, lang);
        await expect(editor(page).getByRole('alertdialog')).toContainText(
          it ? said.newer : said.local,
        );
      } finally {
        await it?.close();
        await person?.context.close();
        await local?.studio.close();
      }
    });
  }
}

/** Hold matching requests of the page until released. */
async function held(page: Page, url: RegExp): Promise<() => void> {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(url, async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

for (const lang of LANGS) {
  const said = SAID[lang];

  test(`a late comparison does not bring back a resolved conflict, ${lang}`, async ({
    browser,
  }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.open();
      await typeInto(it.page, lang, 'Mine.');
      await it.elsewhere('Theirs.');
      const release = await held(it.page, /api\/conflict/);
      const asked = it.page.waitForRequest(/api\/conflict/);
      await pressSave(it.page, lang);
      await asked;
      await editor(it.page)
        .getByRole('alertdialog')
        .getByRole('button', { name: lang === 'vi' ? 'Ghi đè' : 'Overwrite' })
        .click();
      await expect(it.page.locator('#path')).toHaveText(said.path(3));
      const answered = it.page.waitForResponse(/api\/conflict/);
      release();
      await (await answered).finished();
      await it.page.waitForTimeout(400);
      await expect(it.page.locator('#conflict')).toBeHidden();
      await it.elsewhere('Later.');
      await lookedAgain(it.page);
      await expect(it.page.locator('#reload')).toBeVisible();
    } finally {
      await it.close();
    }
  });

  test(`a save that lands while another document fails to open is kept, ${lang}`, async ({
    browser,
  }) => {
    const it = await onOneDocument(browser, lang);
    try {
      const second = await it.device().create({ ...spec, meta: { title: 'Second notes' } });
      if (!second.ok) throw new Error(second.message);
      await it.open();
      await typeInto(it.page, lang, 'Saved on the way out.');
      const saving = await held(it.page, /api\/save/);
      const opening = await held(it.page, new RegExp(`api/document\\?id=${second.document.id}`));
      const asked = it.page.waitForRequest(/api\/save/);
      await pressSave(it.page, lang);
      await asked;
      await it.page.locator('.doc', { hasText: 'Second notes' }).click();
      const wanted = it.page.waitForRequest(new RegExp(`api/document\\?id=${second.document.id}`));
      await it.page.locator('#confirm-yes').click();
      await wanted;
      const saved = it.page.waitForResponse(/api\/save/);
      saving();
      await (await saved).finished();
      await it.page.waitForTimeout(400);
      await deleteDocument(it.send, second.document.id);
      opening();
      await expect(it.page.locator('#said')).toContainText('Second notes');
      await expect(it.page.locator('#path')).toHaveText(said.path(2));
      await lookedAgain(it.page);
      await expect(it.page.locator('#banner')).toBeHidden();
    } finally {
      await it.close();
    }
  });
}

const titled = (title: string) => ({
  ...spec,
  meta: { ...spec.meta, title },
  blocks: spec.blocks.map((block) => (block.type === 'hero' ? { ...block, title } : block)),
});

/** Every part of the shell names one document, and it is the one being watched. */
async function allName(page: Page, lang: Lang, title: string, revision = 1): Promise<void> {
  await expect(page.locator('#title')).toHaveText(title);
  await expect(page.locator('#path')).toHaveText(SAID[lang].path(revision));
  await expect(editor(page).locator('h1').first()).toHaveText(title);
  await expect(page.locator('.doc[aria-current="true"] b')).toHaveText(title);
  await expect(page.locator('#write')).toBeVisible();
}

/** Studio with three documents, the first open, and requests for two more held. */
async function choosing(browser: Browser, lang: Lang) {
  const it = await onOneDocument(browser, lang);
  const make = async (title: string) => {
    const made = await it.device().create(titled(title));
    if (!made.ok) throw new Error(made.message);
    return made.document.id;
  };
  const a = await make('Doc A');
  const b = await make('Doc B');
  await it.open();
  const about = (id: string) => new RegExp(`api/document\\?id=${id}`);
  // Holds every request after the first `passing` ones.
  const hold = async (id: string, passing: number) => {
    let release = () => {};
    let seen = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = () => {};
    const waiting = new Promise<void>((resolve) => {
      reached = resolve;
    });
    await it.page.route(about(id), async (route) => {
      seen += 1;
      if (seen > passing) {
        reached();
        await gate;
      }
      await route.continue();
    });
    return { release, waiting };
  };
  const choose = (title: string) => it.page.locator('.doc', { hasText: title }).click();
  const answered = (id: string) => it.page.waitForResponse(about(id));
  const busyFor = (id: string) => {
    it.network.answer = (url) =>
      url.includes(id.replace('doc-', 'doc_'))
        ? refusing(429, 'RATE_LIMITED', { 'retry-after': '1' })
        : undefined;
  };
  return { it, a, b, hold, choose, answered, busyFor };
}

for (const lang of LANGS) {
  const shell = STUDIO_STRINGS[lang];

  // The latest choice wins: once it fails, what was on screen stays, whether the
  // abandoned first one answers before the failure, alongside it or after it.
  for (const when of ['before', 'with', 'after'] as const) {
    test(`a failed second choice keeps the open document, first answering ${when}, ${lang}`, async ({
      browser,
    }) => {
      const { it, a, b, hold, choose, busyFor } = await choosing(browser, lang);
      try {
        const first = await hold(a, 1);
        const second = await hold(b, 0);
        await choose('Doc A');
        await first.waiting;
        await choose('Doc B');
        await second.waiting;
        await allName(it.page, lang, 'Shared notes').catch(async (error) => {
          // Write waits for the choice to settle; everything else already holds.
          if (await it.page.locator('#write').isVisible()) throw error;
        });
        if (when === 'before') await deleteDocument(it.send, b);
        else busyFor(b);
        if (when === 'before') first.release();
        second.release();
        if (when === 'with') first.release();
        await expect(it.page.locator('#said')).toContainText('Doc B');
        first.release();
        await it.page.waitForTimeout(1000);
        await allName(it.page, lang, 'Shared notes');
        await expect(it.page.locator('#frame-host iframe')).toHaveCount(1);
        it.network.answer = undefined;
        // What is shown is what a save writes to, and what is watched.
        await typeInto(it.page, lang, 'Into the open one.');
        await pressSave(it.page, lang);
        await allName(it.page, lang, 'Shared notes', 2);
        const head = await it.device().load(it.id);
        if (!head.ok) throw new Error(head.message);
        expect(JSON.stringify(head.document.spec)).toContain('Into the open one.');
        await it.elsewhere('Else.');
        await lookedAgain(it.page);
        await expect(it.page.locator('#reload')).toBeVisible();
      } finally {
        await it.close();
      }
    });
  }

  test(`a second choice that opens is the one shown, ${lang}`, async ({ browser }) => {
    const { it, a, hold, choose } = await choosing(browser, lang);
    try {
      const first = await hold(a, 1);
      await choose('Doc A');
      await first.waiting;
      await choose('Doc B');
      await allName(it.page, lang, 'Doc B');
      first.release();
      await it.page.waitForTimeout(1000);
      await allName(it.page, lang, 'Doc B');
      await expect(it.page.locator('#frame-host iframe')).toHaveCount(1);
    } finally {
      await it.close();
    }
  });

  test(`a third choice is the one shown, ${lang}`, async ({ browser }) => {
    const { it, a, b, hold, choose } = await choosing(browser, lang);
    try {
      const first = await hold(a, 1);
      const second = await hold(b, 0);
      await choose('Doc A');
      await first.waiting;
      await choose('Doc B');
      await second.waiting;
      await choose('Shared notes');
      await allName(it.page, lang, 'Shared notes');
      second.release();
      first.release();
      await it.page.waitForTimeout(1000);
      await allName(it.page, lang, 'Shared notes');
      await expect(it.page.locator('#frame-host iframe')).toHaveCount(1);
    } finally {
      await it.close();
    }
  });

  test(`a save in flight stays with its document when another opens, ${lang}`, async ({
    browser,
  }) => {
    const { it, choose } = await choosing(browser, lang);
    try {
      const release = await held(it.page, /api\/save/);
      await typeInto(it.page, lang, 'Kept words.');
      await pressSave(it.page, lang);
      await choose('Doc A');
      await it.page.locator('#confirm-yes').click();
      await allName(it.page, lang, 'Doc A');
      release();
      await expect
        .poll(async () => {
          const head = await it.device().load(it.id);
          return head.ok ? JSON.stringify(head.document.spec) : '';
        })
        .toContain('Kept words.');
      await lookedAgain(it.page);
      await allName(it.page, lang, 'Doc A');
      await expect(it.page.locator('#banner')).toBeHidden();
    } finally {
      await it.close();
    }
  });

  test(`a failed choice with nothing open yet names nothing, ${lang}`, async ({ browser }) => {
    const { it, a, b, hold, choose } = await choosing(browser, lang);
    try {
      const first = await hold(a, 1);
      // Three documents and no name in the address: nothing opens by itself.
      await it.page.goto('about:blank');
      await it.page.goto(it.url().split('#')[0] as string);
      await choose('Doc A');
      await first.waiting;
      await deleteDocument(it.send, b);
      await choose('Doc B');
      await expect(it.page.locator('#said')).toContainText('Doc B');
      first.release();
      await it.page.waitForTimeout(1000);
      await expect(it.page.locator('#title')).toHaveText(shell.noDocumentOpen);
      await expect(it.page.locator('#frame-host iframe')).toHaveCount(0);
      await expect(it.page.locator('.doc[aria-current="true"]')).toHaveCount(0);
      for (const id of ['#history-toggle', '#export']) {
        await expect(it.page.locator(id)).toBeDisabled();
      }
    } finally {
      await it.close();
    }
  });

  test(`a restore refused as stale says nothing was restored, ${lang}`, async ({ browser }) => {
    const it = await onOneDocument(browser, lang);
    try {
      await it.elsewhere('Second.');
      await it.open(2);
      await it.elsewhere('Third.');
      await lookedAgain(it.page);
      await expect(it.page.locator('#reload')).toBeVisible();
      await it.page.locator('#history-toggle').click();
      await it.page
        .locator('#revisions .rev')
        .filter({ has: it.page.getByRole('button', { name: shell.restore }) })
        .last()
        .getByRole('button', { name: shell.restore })
        .click();
      await it.page.locator('#confirm-yes').click();
      await expect(it.page.locator('#said')).toContainText(
        lang === 'vi' ? 'Chưa khôi phục gì' : 'Nothing was restored',
      );
      await expect(it.page.locator('#reload')).toBeVisible();
    } finally {
      await it.close();
    }
  });
}

/** Holds the first request that matches, for a test to let through later. */
async function gate(page: Page, url: RegExp) {
  let release = () => {};
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let used = false;
  await page.route(url, async (route) => {
    if (used) {
      await route.fallback();
      return;
    }
    used = true;
    reached();
    await open;
    await route.fallback();
  });
  const answered = () => page.waitForResponse(url);
  return { release, waiting, answered };
}

/**
 * Shared notes open at revision 2 with History shown, and Doc B at revision 2
 * too, so that revision ids alone cannot tell the two apart.
 */
async function twoDocuments(browser: Browser, lang: Lang, width = 1440) {
  const it = await onOneDocument(browser, lang, width);
  const made = await it.device().create(titled('Doc B'));
  if (!made.ok) throw new Error(made.message);
  const b = made.document.id;
  const write = async (id: string, text: string) => {
    const other = it.device();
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
  };
  await write(b, 'B second words.');
  await it.elsewhere('X second words.');
  await it.open(2);
  const head = async (id: string) => {
    const found = await it.device().load(id);
    if (!found.ok) throw new Error(found.message);
    return { revision: found.document.revision.id, text: JSON.stringify(found.document.spec) };
  };
  const choose = (title: string) => it.page.locator('.doc', { hasText: title }).click();
  const loadingB = () => gate(it.page, new RegExp(`api/document\\?id=${b}`));
  const history = async () => {
    await it.page.locator('#history-toggle').click();
    await expect(it.page.locator('#revisions .rev')).toHaveCount(2);
  };
  const pressRestore = () =>
    it.page
      .locator('#revisions .rev')
      .last()
      .getByRole('button', { name: STUDIO_STRINGS[lang].restore })
      .click();
  const onB = async () => {
    await expect(it.page.locator('#title')).toHaveText('Doc B');
    await expect(it.page.locator('#path')).toHaveText(SAID[lang].path(2));
    await expect(it.page.locator('.doc[aria-current="true"] b')).toHaveText('Doc B');
    await expect(it.page.locator('#frame-host iframe')).toHaveCount(1);
    await expect(editor(it.page).locator('h1').first()).toHaveText('Doc B');
  };
  const untouched = async () => {
    const found = await head(b);
    expect(found.revision).toBe('2');
    expect(found.text).toContain('B second words.');
  };
  return { it, b, write, head, choose, loadingB, history, pressRestore, onB, untouched };
}

type Two = Awaited<ReturnType<typeof twoDocuments>>;

async function askSaveAsNew(two: Awaited<ReturnType<typeof twoDocuments>>, lang: Lang) {
  const more = editor(two.it.page).getByRole('button', { name: SAID[lang].more });
  if ((await more.getAttribute('aria-expanded')) === 'false') await more.click();
  await editor(two.it.page).getByRole('button', { name: SAID[lang].saveAs }).click();
}

/** One action on the open document: what sends its request, and what it must leave. */
interface Action {
  name: string;
  request: RegExp;
  /** It keeps a dialog open, so the other document is chosen before it is pressed. */
  chosenFirst?: boolean;
  /** Presses up to the point where the request is sent. */
  press: (two: Two, lang: Lang) => Promise<void>;
  /** Looked at once the other document is on screen. */
  after: (two: Two, lang: Lang) => Promise<void>;
}

const saidOf = (page: Page) => page.locator('#toast, #said').filter({ hasText: 'Shared notes' });

const ACTIONS: Action[] = [
  {
    name: 'restore',
    request: /api\/restore/,
    press: async (two) => {
      await two.history();
      await two.pressRestore();
      await two.it.page.locator('#confirm-yes').click();
    },
    after: async (two) => {
      expect((await two.head(two.it.id)).revision).toBe('3');
      await expect(saidOf(two.it.page)).toBeVisible();
    },
  },
  {
    name: 'save',
    request: /api\/save/,
    press: async (two, lang) => {
      await typeInto(two.it.page, lang, 'Kept words.');
      await pressSave(two.it.page, lang);
    },
    after: async (two) => {
      await expect.poll(async () => (await two.head(two.it.id)).text).toContain('Kept words.');
      await expect(saidOf(two.it.page)).toBeVisible();
    },
  },
  {
    name: 'save as new',
    request: /api\/copy/,
    press: async (two, lang) => {
      await typeInto(two.it.page, lang, 'Mine.');
      await askSaveAsNew(two, lang);
      await two.it.page.locator('#name-submit').click();
    },
    after: async (two) => {
      await expect(saidOf(two.it.page)).toBeVisible();
      await expect(two.it.page.locator('#toast button')).toBeVisible();
    },
  },
  {
    name: 'export',
    request: /api\/export/,
    chosenFirst: true,
    press: async (two) => {
      await two.it.page.locator('#export').click();
      await two.it.page.locator('#export-form button[type="submit"]').click();
    },
    after: async (two) => {
      await expect(two.it.page.locator('#export-dialog')).toBeHidden();
      await expect(saidOf(two.it.page)).toBeVisible();
    },
  },
  {
    name: 'history list',
    request: /api\/history/,
    press: async (two) => {
      await two.it.page.locator('#history-toggle').click();
    },
    after: async (two) => {
      // B's own two revisions, and a restore of one acts on B alone.
      await expect(two.it.page.locator('#revisions .rev')).toHaveCount(2);
      expect((await two.head(two.it.id)).revision).toBe('2');
    },
  },
  {
    name: 'compare',
    request: /api\/diff/,
    press: async (two, lang) => {
      await two.history();
      await two.it.page
        .locator('#revisions .rev')
        .first()
        .getByRole('button', { name: STUDIO_STRINGS[lang].changes })
        .click();
    },
    after: async (two) => {
      await expect(two.it.page.locator('#revisions .changes')).toHaveCount(0);
      await expect(two.it.page.locator('#said')).toBeHidden();
    },
  },
  {
    name: 'preview',
    request: /api\/view/,
    chosenFirst: true,
    press: async (two, lang) => {
      await two.it.page
        .locator('#revisions .rev')
        .last()
        .getByRole('button', { name: STUDIO_STRINGS[lang].preview })
        .click();
    },
    after: async (two) => {
      await expect(two.it.page.locator('#preview-dialog')).toBeHidden();
    },
  },
  {
    name: 'comparison of a conflict',
    request: /api\/conflict/,
    press: async (two, lang) => {
      await typeInto(two.it.page, lang, 'Mine.');
      await two.write(two.it.id, 'Theirs.');
      await pressSave(two.it.page, lang);
    },
    after: async (two) => {
      await expect(two.it.page.locator('#conflict')).toBeHidden();
      expect((await two.head(two.it.id)).text).toContain('Theirs.');
    },
  },
  {
    name: 'poll',
    request: /api\/document\?id=(?!.*never)/,
    press: async (two) => {
      await two.write(two.it.id, 'Elsewhere.');
      await two.it.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    },
    after: async (two) => {
      await expect(two.it.page.locator('#banner')).toBeHidden();
    },
  },
];

for (const lang of LANGS) {
  const shell = STUDIO_STRINGS[lang];

  for (const action of ACTIONS) {
    for (const first of ['reply', 'arrival'] as const) {
      test(`${action.name} in flight while another document opens, ${first} first, ${lang}`, async ({
        browser,
      }) => {
        const two = await twoDocuments(browser, lang);
        const { it } = two;
        try {
          const request =
            action.name === 'poll'
              ? await gate(it.page, new RegExp(`api/document\\?id=${it.id}`))
              : await gate(it.page, action.request);
          const loading = await two.loadingB();
          const pickB = async () => {
            await two.choose('Doc B');
            // A save makes the page unsaved, so leaving it is asked first.
            if (['save', 'save as new', 'comparison of a conflict'].includes(action.name)) {
              await it.page.locator('#confirm-yes').click();
            }
            await loading.waiting;
          };
          // Listing the history first, so that only the pressed request is held.
          if (action.chosenFirst) {
            if (action.name === 'preview') await two.history();
            await pickB();
          }
          await action.press(two, lang);
          await request.waiting;
          if (!action.chosenFirst) await pickB();
          const answered = request.answered();
          if (first === 'reply') {
            request.release();
            await (await answered).finished();
            loading.release();
          } else {
            loading.release();
            await two.onB();
            request.release();
            await (await answered).finished();
          }
          await it.page.waitForTimeout(600);
          await two.onB();
          await action.after(two, lang);
          await two.untouched();
          await expect(it.page.locator('dialog[open]')).toHaveCount(0);
          await expect(it.page.locator('#conflict')).toBeHidden();
          expect(it.errors).toEqual([]);
        } finally {
          await it.close();
        }
      });
    }
  }

  // Dialogs opened while the next document loads belong to the one on screen.
  const DIALOGS: { name: string; open: (two: Two) => Promise<void>; dialog: string }[] = [
    {
      name: 'restore question',
      dialog: '#confirm-dialog',
      open: async (two) => {
        await two.pressRestore();
      },
    },
    {
      name: 'export',
      dialog: '#export-dialog',
      open: async (two) => {
        await two.it.page.locator('#export').click();
      },
    },
    {
      name: 'preview',
      dialog: '#preview-dialog',
      open: async (two) => {
        await two.it.page
          .locator('#revisions .rev')
          .last()
          .getByRole('button', { name: shell.preview })
          .click();
      },
    },
  ];
  for (const { name, open, dialog } of DIALOGS) {
    test(`a ${name} open when another document arrives closes, ${lang}`, async ({ browser }) => {
      const two = await twoDocuments(browser, lang);
      const { it } = two;
      try {
        await two.history();
        const loading = await two.loadingB();
        await two.choose('Doc B');
        await loading.waiting;
        await open(two);
        await expect(it.page.locator(dialog)).toBeVisible();
        loading.release();
        await expect(it.page.locator(dialog)).toBeHidden();
        if (name !== 'preview') {
          await expect(it.page.locator('#toast')).toHaveText(shell.nothingDone);
        }
        await two.onB();
        await two.untouched();
        expect((await two.head(it.id)).revision).toBe('2');
      } finally {
        await it.close();
      }
    });
  }

  test(`the History list goes with its document, ${lang}`, async ({ browser }) => {
    const two = await twoDocuments(browser, lang);
    const { it, b } = two;
    try {
      await two.history();
      const list = await gate(it.page, new RegExp(`api/history\\?id=${b}`));
      await two.choose('Doc B');
      await list.waiting;
      await two.onB();
      await expect(it.page.locator('#revisions .rev')).toHaveCount(0);
      list.release();
      await expect(it.page.locator('#revisions .rev')).toHaveCount(2);
    } finally {
      await it.close();
    }
  });

  test(`a late restore leaves the words being typed elsewhere, ${lang}`, async ({ browser }) => {
    const two = await twoDocuments(browser, lang);
    const { it } = two;
    try {
      await two.history();
      const request = await gate(it.page, /api\/restore/);
      await two.pressRestore();
      await it.page.locator('#confirm-yes').click();
      await request.waiting;
      await two.choose('Doc B');
      await two.onB();
      await typeInto(it.page, lang, 'TYPEDINB');
      const answered = request.answered();
      request.release();
      await (await answered).finished();
      await expect(saidOf(it.page)).toBeVisible();
      await it.page.waitForTimeout(600);
      await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('TYPEDINB');
      await two.onB();
    } finally {
      await it.close();
    }
  });

  test(`a reload a failed choice interrupts is finished, ${lang}`, async ({ browser }) => {
    const two = await twoDocuments(browser, lang);
    const { it, b } = two;
    try {
      await it.elsewhere('X third words.');
      await lookedAgain(it.page);
      const page = await gate(it.page, /\/page\//);
      await it.page.locator('#reload').click();
      await page.waiting;
      await deleteDocument(it.send, b);
      await two.choose('Doc B');
      await expect(it.page.locator('#said')).toContainText('Doc B');
      page.release();
      await expect(it.page.locator('#path')).toHaveText(SAID[lang].path(3));
      await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('X third words.');
      await expect(it.page.locator('#banner')).toBeHidden();
      await expect(it.page.locator('#write')).toBeVisible();
      await expect(
        editor(it.page).getByRole('button', { name: lang === 'vi' ? 'Sửa' : 'Edit', exact: true }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(it.page.locator('#said')).toContainText('Doc B');
    } finally {
      await it.close();
    }
  });

  for (const width of [390, 768, 1440]) {
    test(`a slow choice says what is opening and can be left, ${width}, ${lang}`, async ({
      browser,
    }, info) => {
      const two = await twoDocuments(browser, lang, width);
      const { it } = two;
      try {
        const page = await gate(it.page, /\/page\/doc-/);
        // On a narrow screen the list is behind its button.
        if (width <= 800) await it.page.locator('#list-toggle').click();
        await two.choose('Doc B');
        await page.waiting;
        const opening = it.page.locator('#opening');
        await expect(opening).toContainText(shell.opening.replace('{0}', 'Doc B'));
        await expect(it.page.getByRole('status').filter({ has: opening })).toHaveCount(1);
        await expect(it.page.locator('.doc[aria-busy="true"] b')).toHaveText('Doc B');
        expect(await it.page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
        // Longer than any passing message.
        await it.page.waitForTimeout(6000);
        await expect(opening).toBeVisible();
        for (const scheme of ['light', 'dark'] as const) {
          await it.page.emulateMedia({ colorScheme: scheme });
          await bannerClearOfControls(it.page, '#opening', true);
          await it.page.screenshot({ path: info.outputPath(`opening-${scheme}.png`) });
        }
        await it.page.getByRole('button', { name: shell.stayHere }).click();
        await expect(opening).toBeHidden();
        await expect(it.page.locator('.doc[aria-busy="true"]')).toHaveCount(0);
        await expect(it.page.locator('#title')).toHaveText('Shared notes');
        await expect(it.page.locator('#write')).toBeVisible();
        expect(await it.page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
        page.release();
        await it.page.waitForTimeout(800);
        await expect(it.page.locator('#title')).toHaveText('Shared notes');
        await expect(it.page.locator('#frame-host iframe')).toHaveCount(1);
        await typeInto(it.page, lang, 'Still here.');
        await expect(editor(it.page).locator('.ak-ed-doc')).toContainText('Still here.');
      } finally {
        await it.close();
      }
    });
  }

  test(`a page that arrives takes the theme and language of now, ${lang}`, async ({ browser }) => {
    const two = await twoDocuments(browser, lang);
    const { it, b } = two;
    try {
      const other = lang === 'vi' ? 'en' : 'vi';
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached = () => {};
      const waiting = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let seen = 0;
      // The second look at the document comes after its page has loaded.
      await it.page.route(new RegExp(`api/document\\?id=${b}`), async (route) => {
        seen += 1;
        if (seen === 2) {
          reached();
          await held;
        }
        await route.continue();
      });
      await two.choose('Doc B');
      await waiting;
      await it.page.locator('#language').click();
      await it.page.locator('#theme').click();
      release();
      await expect(it.page.locator('#title')).toHaveText('Doc B');
      const scheme = (await it.page.locator('html').getAttribute('data-theme')) ?? '';
      await expect(editor(it.page).locator('html')).toHaveAttribute('data-theme', scheme);
      await expect(
        editor(it.page).getByRole('button', { name: other === 'vi' ? 'Sửa' : 'Edit', exact: true }),
      ).toBeVisible();
    } finally {
      await it.close();
    }
  });
}

/** Shared notes, Doc B, and a browser whose draft storage can be made to refuse. */
async function twoWithStorage(browser: Browser, refusing: boolean) {
  const two = await twoDocuments(browser, 'en');
  const refuse = await refusableStorage(two.it.page);
  await two.it.open(2);
  return { ...two, refuseNow: () => (refusing ? refuse(true) : Promise.resolve()) };
}

/** A folder holding Shared notes and Doc B, with Shared notes open. */
async function twoFiles(browser: Browser, folder: string) {
  const local = await onOneFile(folder);
  const beta = join(folder, 'beta.json');
  writeFileSync(beta, JSON.stringify(titled('Doc B'), null, 2));
  const person = await browserFor(browser, 'en');
  const { page, errors } = person;
  const refuse = await refusableStorage(page);
  await page.goto(local.studio.url);
  const choose = (title: string) => page.locator('.doc', { hasText: title }).click();
  await choose('Shared notes');
  await expect(page.locator('#write')).toBeVisible();
  const betaId = (await page
    .locator('.doc', { hasText: 'Doc B' })
    .getAttribute('data-id')) as string;
  return {
    page,
    errors,
    folder,
    beta,
    notes: local.file,
    refuse,
    choose,
    loadingB: () => gate(page, new RegExp(`api/document\\?id=${betaId}`)),
    onB: async () => {
      await expect(page.locator('#title')).toHaveText('Doc B');
      await expect(page.locator('#frame-host iframe')).toHaveCount(1);
      await expect(editor(page).locator('h1').first()).toHaveText('Doc B');
    },
    async close() {
      await person.context.close();
      await local.studio.close();
    },
  };
}

/** Counts the requests sent to one route. */
function sent(page: Page, url: RegExp): () => number {
  let count = 0;
  page.on('request', (request) => {
    if (url.test(request.url())) count += 1;
  });
  return () => count;
}

/** Releases a held request and waits for the page to have had its answer. */
async function answer(page: Page, held: Awaited<ReturnType<typeof gate>>): Promise<void> {
  const answered = held.answered();
  held.release();
  await (await answered).finished();
  await page.evaluate(() => new Promise((done) => setTimeout(done)));
}

const english = STUDIO_STRINGS.en;

/** Words typed once storage refuses, so no stored draft holds them. */
async function typeUnstored(page: Page): Promise<void> {
  await page.keyboard.type(' Unstored.');
  await expect(editor(page).locator('.ak-ed-doc')).toContainText('Unstored.');
}

/** Shared notes with a restore on its way and words typed since it was asked for. */
async function restoringWhileTyping(browser: Browser, refusing: boolean) {
  const two = await twoWithStorage(browser, refusing);
  const { page } = two.it;
  const restore = await gate(page, /api\/restore/);
  await two.history();
  await two.pressRestore();
  await page.locator('#confirm-yes').click();
  await restore.waiting;
  await typeInto(page, 'en', 'TYPED.');
  await two.refuseNow();
  if (refusing) await typeUnstored(page);
  return { ...two, restore };
}

for (const refusing of [false, true]) {
  const storage = refusing ? 'storage refusing' : 'storage working';

  test(`a restore reply leaves the discard question as it was, ${storage}`, async ({ browser }) => {
    const two = await restoringWhileTyping(browser, refusing);
    const { page } = two.it;
    try {
      await page.getByRole('button', { name: english.discardDrafts }).click();
      await expect(page.locator('#confirm-title')).toHaveText(english.discardTitle);
      await answer(page, two.restore);
      await expect(page.locator('#confirm-title')).toHaveText(english.discardTitle);
      await expect(page.locator('#confirm-yes')).toHaveText(english.discardYes);
      await page.locator('#confirm-dialog [value="no"]').click();
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      // Nothing was discarded or reloaded; the newer revision is offered.
      await expect(editor(page).locator('body')).toContainText('TYPED.');
      await expect(page.locator('#reload')).toBeVisible();
      await expect(page.locator('#toast')).not.toHaveText(english.discardedDrafts);
      expect(two.it.errors).toEqual([]);
    } finally {
      await two.it.close();
    }
  });

  test(`a restore reply leaves the leave question as it was, ${storage}`, async ({ browser }) => {
    const two = await restoringWhileTyping(browser, refusing);
    const { page } = two.it;
    try {
      await two.choose('Doc B');
      await expect(page.locator('#confirm-title')).toHaveText(english.leaveTitle);
      const yes = refusing ? english.leaveLose : english.leave;
      await answer(page, two.restore);
      await expect(page.locator('#confirm-title')).toHaveText(english.leaveTitle);
      await expect(page.locator('#confirm-yes')).toHaveText(yes);
      await page.locator('#confirm-yes').click();
      await two.onB();
      await two.untouched();
      expect(two.it.errors).toEqual([]);
    } finally {
      await two.it.close();
    }
  });

  for (const reply of ['leave', 'stay'] as const) {
    test(`a rename answered under the leave question waits for it: ${reply}, ${storage}`, async ({
      browser,
    }, info) => {
      const it = await twoFiles(browser, info.outputPath('docs'));
      const { page } = it;
      try {
        const rename = await gate(page, /api\/rename/);
        await page.locator('#rename').click();
        await page.locator('#name-form input[name="path"]').fill('gamma.json');
        await page.locator('#name-submit').click();
        await rename.waiting;
        await page.keyboard.press('Escape');
        await typeInto(page, 'en', 'TYPED.');
        if (refusing) {
          await it.refuse(true);
          await typeUnstored(page);
        }
        await it.choose('Doc B');
        await expect(page.locator('#confirm-title')).toHaveText(english.leaveTitle);
        await answer(page, rename);
        await expect(page.locator('#confirm-title')).toHaveText(english.leaveTitle);
        await expect(page.locator('#frame-host iframe')).toHaveCount(1);
        if (reply === 'leave') {
          await page.locator('#confirm-yes').click();
          await it.onB();
          await expect(page.locator('#path')).toHaveText('beta.json');
        } else {
          await page.locator('#confirm-dialog [value="no"]').click();
          await expect(page.locator('#path')).toHaveText('gamma.json');
          await expect(editor(page).locator('body')).toContainText('TYPED.');
          await it.refuse(false);
          await pressSave(page, 'en');
          await expect
            .poll(() => readFileSync(join(it.folder, 'gamma.json'), 'utf8'))
            .toContain('TYPED.');
        }
        expect(it.errors).toEqual([]);
      } finally {
        await it.close();
      }
    });
  }

  for (const second of ['clean', 'typed into'] as const) {
    test(`a save answered after leaving and coming back, page ${second}, ${storage}`, async ({
      browser,
    }) => {
      const two = await twoWithStorage(browser, refusing);
      const { page } = two.it;
      try {
        await typeInto(page, 'en', 'Slowwords.');
        const save = await gate(page, /api\/save/);
        await pressSave(page, 'en');
        await save.waiting;
        await two.refuseNow();
        await two.choose('Doc B');
        await page.locator('#confirm-yes').click();
        await two.onB();
        await two.choose('Shared notes');
        await expect(page.locator('#path')).toHaveText(SAID.en.path(2));
        await expect(page.locator('#write')).toBeVisible();
        if (second === 'typed into') {
          await page.locator('#write').click();
          await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
          await page.keyboard.press('End');
          await page.keyboard.type(' Again.');
          await expect(editor(page).locator('body')).toContainText('Again.');
        }
        await answer(page, save);
        await expect(page.locator('#toast, #said').filter({ hasText: 'Saved' })).toBeVisible();
        if (second === 'clean') {
          await expect(page.locator('#path')).toHaveText(SAID.en.path(3));
          await expect(editor(page).locator('.ak-ed-doc')).toContainText('Slowwords.');
          await expect(page.locator('#banner')).toBeHidden();
        } else {
          // The head line stays true to the page on screen, and Reload is offered.
          await expect(page.locator('#reload')).toBeVisible();
          await expect(page.locator('#path')).toHaveText(SAID.en.path(2));
          await expect(editor(page).locator('.ak-ed-doc')).toContainText('Again.');
        }
        expect((await two.head(two.it.id)).text).toContain('Slowwords.');
        expect(two.it.errors).toEqual([]);
      } finally {
        await two.it.close();
      }
    });
  }

  for (const chosen of ['arrives', 'fails'] as const) {
    test(`discarding drafts keeps the choice on its way, which ${chosen}, ${storage}`, async ({
      browser,
    }) => {
      const two = await twoWithStorage(browser, refusing);
      const { page } = two.it;
      try {
        await two.refuseNow();
        const loading = await two.loadingB();
        await two.choose('Doc B');
        await loading.waiting;
        await page.getByRole('button', { name: english.discardDrafts }).click();
        if (chosen === 'fails') await deleteDocument(two.it.send, two.b);
        await page.locator('#confirm-yes').click();
        // The old page is gone while the chosen one is asked for again.
        loading.release();
        if (chosen === 'arrives') await two.onB();
        else {
          await expect(page.locator('#said')).toContainText('Doc B');
          await expect(page.locator('#title')).toHaveText('Shared notes');
          await expect(editor(page).locator('h1').first()).toHaveText('Shared notes');
        }
        await expect(page.locator('#frame-host iframe')).toHaveCount(1);
        expect(two.it.errors).toEqual([]);
      } finally {
        await two.it.close();
      }
    });
  }

  test(`a new file made while words were typed is offered, not asked about, ${storage}`, async ({
    browser,
  }, info) => {
    const it = await twoFiles(browser, info.outputPath('docs'));
    const { page } = it;
    try {
      const create = await gate(page, /api\/create/);
      await page.locator('#new').click();
      await page.locator('#name-form input[name="title"]').fill('Gamma');
      await page.locator('#name-submit').click();
      await create.waiting;
      await page.keyboard.press('Escape');
      await typeInto(page, 'en', 'TYPED.');
      if (refusing) await it.refuse(true);
      await answer(page, create);
      await expect(page.locator('#toast button')).toHaveText(english.open);
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expect(editor(page).locator('body')).toContainText('TYPED.');
      await expect(page.locator('#title')).toHaveText('Shared notes');
      expect(it.errors).toEqual([]);
    } finally {
      await it.close();
    }
  });
}

test('a second Enter sends no second rename or new file', async ({ browser }, info) => {
  const it = await twoFiles(browser, info.outputPath('docs'));
  const { page } = it;
  try {
    for (const [button, field, value, route, made] of [
      ['#rename', 'path', 'other.json', /api\/rename/, 'other.json'],
      ['#new', 'title', 'Gamma', /api\/create/, 'gamma.yaml'],
    ] as const) {
      const requests = sent(page, route);
      const held = await gate(page, route);
      await page.locator(button).click();
      await page.locator(`#name-form input[name="${field}"]`).fill(value);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await held.waiting;
      await answer(page, held);
      await expect(page.locator('#path')).toHaveText(made);
      await expect(page.locator('#write')).toBeVisible();
      expect(requests()).toBe(1);
      await expect(page.locator('#said')).toBeHidden();
    }
    expect(it.errors).toEqual([]);
  } finally {
    await it.close();
  }
});

test('a page chosen while an import runs is not imported twice', async ({ browser }, info) => {
  const it = await twoFiles(browser, info.outputPath('docs'));
  const { page } = it;
  try {
    const requests = sent(page, /api\/import/);
    const held = await gate(page, /api\/import/);
    const file = { name: 'in.html', mimeType: 'text/html', buffer: Buffer.from('<p>x</p>') };
    await page.locator('#import-file').setInputFiles(file);
    await held.waiting;
    await expect(page.locator('#import')).toBeDisabled();
    await page.locator('#import-file').setInputFiles(file);
    await answer(page, held);
    await expect(page.locator('#import')).toBeEnabled();
    expect(requests()).toBe(1);
  } finally {
    await it.close();
  }
});

test('a second submit sends no second export', async ({ browser }) => {
  const two = await twoDocuments(browser, 'en');
  const { page } = two.it;
  try {
    const requests = sent(page, /api\/export/);
    const held = await gate(page, /api\/export/);
    await page.locator('#export').click();
    const submit = page.locator('#export-form button[type="submit"]');
    await submit.click();
    await held.waiting;
    await submit.click();
    await answer(page, held);
    await expect(page.locator('#export-dialog')).toBeHidden();
    expect(requests()).toBe(1);
  } finally {
    await two.it.close();
  }
});

test('a second Enter sends no second save as new', async ({ browser }) => {
  const two = await twoDocuments(browser, 'en');
  const { page } = two.it;
  try {
    await typeInto(page, 'en', 'Mine.');
    const requests = sent(page, /api\/copy/);
    const held = await gate(page, /api\/copy/);
    await askSaveAsNew(two, 'en');
    await expect(page.locator('#name-dialog')).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await held.waiting;
    await answer(page, held);
    await expect(page.locator('#toast button')).toBeVisible();
    expect(requests()).toBe(1);
  } finally {
    await two.it.close();
  }
});

test('a refused name followed by another file says nothing more was done', async ({
  browser,
}, info) => {
  const it = await twoFiles(browser, info.outputPath('docs'));
  const { page } = it;
  try {
    const loading = await it.loadingB();
    await it.choose('Doc B');
    await loading.waiting;
    await page.locator('#rename').click();
    await page.locator('#name-form input[name="path"]').fill('beta.json');
    await page.locator('#name-submit').click();
    await expect(page.locator('#name-error')).not.toBeEmpty();
    loading.release();
    await it.onB();
    await expect(page.locator('#name-dialog')).toBeHidden();
    await expect(page.locator('#toast')).toHaveText(english.nothingDone);
  } finally {
    await it.close();
  }
});

test('the look at a broken file does not undo a choice made meanwhile', async ({
  browser,
}, info) => {
  const it = await twoFiles(browser, info.outputPath('docs'));
  const { page } = it;
  try {
    const bad = join(it.folder, 'bad.json');
    writeFileSync(bad, '{"version": 1, "meta": {"title": "Bad"}, "blocks": [{"type": "nope"}]}');
    await page.reload();
    await page.locator('.doc', { hasText: 'bad.json' }).click();
    await expect(page.locator('#problem')).toBeVisible();
    const stamp = await gate(page, /api\/stamp/);
    await stamp.waiting;
    const loading = await it.loadingB();
    await it.choose('Doc B');
    await loading.waiting;
    writeFileSync(bad, '{"version": 1, "meta": {"title": "Bad two"}, "blocks": [{"type": "no"}]}');
    await answer(page, stamp);
    loading.release();
    await it.onB();
  } finally {
    await it.close();
  }
});

test('the export dialog does not open over a question', async ({ browser }) => {
  const two = await twoDocuments(browser, 'en');
  const { page } = two.it;
  try {
    await typeInto(page, 'en', 'Mine.');
    const held = await gate(page, /api\/history/);
    await page.locator('#export').click();
    await held.waiting;
    await two.choose('Doc B');
    await expect(page.locator('#confirm-dialog')).toBeVisible();
    await answer(page, held);
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await page.locator('#confirm-yes').click();
    await two.onB();
  } finally {
    await two.it.close();
  }
});

for (const width of [390, 1440]) {
  test(`focus on Stay goes to the arrived document, ${width}`, async ({ browser }) => {
    const two = await twoDocuments(browser, 'en', width);
    const { page } = two.it;
    try {
      // Its page is what is slow, so focus is on Stay while the page loads.
      const loading = await gate(page, /\/page\/doc-/);
      if (width < 800) await page.locator('#list-toggle').click();
      await two.choose('Doc B');
      await loading.waiting;
      // A hidden button cannot take focus.
      await expect(page.locator('#stay')).toBeVisible();
      await page.locator('#stay').focus();
      await expect(page.locator('#stay')).toBeFocused();
      loading.release();
      await two.onB();
      await expect(page.locator('#write')).toBeFocused();
    } finally {
      await two.it.close();
    }
  });
}

const notSavedFor = (lang: Lang, why: string) =>
  STUDIO_STRINGS[lang].notSavedDoc
    .replace('{0}', 'Shared notes')
    .replace('{1}', why.replace(/\.$/, ''));

for (const lang of LANGS) {
  const words = STUDIO_STRINGS[lang];
  const retry = words.notSavedRetry.replace('{0}', 'Shared notes');
  const room = words.notSavedRoom.replace('{0}', 'Shared notes');
  for (const [status, code, why, next] of [
    [401, 'UNAUTHENTICATED', words.errorSignIn, ''],
    [403, 'DOC_FORBIDDEN', words.errorNotAllowed, ''],
    [413, 'DOC_QUOTA', words.errorQuota, ` ${room}`],
    [503, 'DOC_UNAVAILABLE', words.errorUnavailable, ` ${retry}`],
    // A document that is gone cannot be opened again: no step is given.
    [404, 'DOC_NOT_FOUND', words.cloud_errorGone, ''],
  ] as const) {
    test(`a save refused behind another document says why, ${code}, ${lang}`, async ({
      browser,
    }) => {
      const two = await twoDocuments(browser, lang);
      const { page } = two.it;
      try {
        const save = await gate(page, /api\/save/);
        await typeInto(page, lang, 'Mine.');
        await pressSave(page, lang);
        await save.waiting;
        await two.choose('Doc B');
        await page.locator('#confirm-yes').click();
        await two.onB();
        two.it.network.answer = () => refusing(status, code);
        await answer(page, save);
        await expect(page.locator('#said-text')).toHaveText(`${notSavedFor(lang, why)}${next}`);
      } finally {
        await two.it.close();
      }
    });
  }

  for (const width of [390, 768, 1440]) {
    test(`the opening bar leaves the banners and their buttons clear, ${width}, ${lang}`, async ({
      browser,
    }) => {
      const two = await twoDocuments(browser, lang, width);
      const { page } = two.it;
      try {
        await two.write(two.it.id, 'Theirs.');
        await lookedAgain(page);
        await expect(page.locator('#reload')).toBeVisible();
        const save = await gate(page, /api\/save/);
        await typeInto(page, lang, 'Mine.');
        await pressSave(page, lang);
        await save.waiting;
        await gate(page, /\/page\/doc-/);
        if (width < 800) await page.locator('#list-toggle').click();
        await two.choose('Doc B');
        await page.locator('#confirm-yes').click();
        await expect(page.locator('#opening')).toBeVisible();
        const host = await page.locator('#frame-host').boundingBox();
        await answer(page, save);
        await expect(page.locator('#said')).toBeVisible();
        await expect(page.locator('#opening')).toBeVisible();
        const bar = await page.locator('#opening').boundingBox();
        for (const box of ['#banner', '#said']) {
          const above = await page.locator(box).boundingBox();
          if (!above || !bar) throw new Error('not shown');
          expect(above.y + above.height).toBeLessThanOrEqual(bar.y + 1);
        }
        await page.locator('#reload').click({ trial: true });
        await page.locator('#said-close').click({ trial: true });
        // The bar takes no room: the page starts where the banners end.
        const now = await page.locator('#frame-host').boundingBox();
        expect(bar?.y).toBeCloseTo(now?.y ?? 0, 0);
        expect((now?.y ?? 0) + (now?.height ?? 0)).toBeCloseTo(
          (host?.y ?? 0) + (host?.height ?? 0),
          0,
        );
      } finally {
        await two.it.close();
      }
    });
  }

  for (const why of ['conflict', 'no answer'] as const) {
    test(`a save refused behind another document says it was not saved, ${why}, ${lang}`, async ({
      browser,
    }) => {
      const two = await twoDocuments(browser, lang);
      const { page } = two.it;
      try {
        let release = () => {};
        const open = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(/api\/save/, async (route) => {
          await open;
          if (why === 'conflict') await route.continue();
          else await route.abort();
        });
        await typeInto(page, lang, 'Mine.');
        const asked = page.waitForRequest(/api\/save/);
        await pressSave(page, lang);
        await asked;
        if (why === 'conflict') await two.write(two.it.id, 'Theirs.');
        await two.choose('Doc B');
        await page.locator('#confirm-yes').click();
        await two.onB();
        release();
        const words = STUDIO_STRINGS[lang];
        await expect(page.locator('#said-text')).toHaveText(
          why === 'conflict'
            ? words.notSavedConflict.replace('{0}', 'Shared notes')
            : `${notSavedFor(lang, words.notRunning)} ${words.notSavedStopped.replace('{0}', 'Shared notes')}`,
        );
      } finally {
        await two.it.close();
      }
    });
  }
}

for (const width of [390, 768, 1440]) {
  test(`the opening bar moves nothing and stays long enough to read, ${width}`, async ({
    browser,
  }) => {
    const two = await twoDocuments(browser, 'en', width);
    const { page } = two.it;
    try {
      const loading = await two.loadingB();
      if (width < 800) await page.locator('#list-toggle').click();
      // No bar from the first load is still on its way out on the real clock.
      await expect(page.locator('#opening')).toBeHidden();
      // Time stands still from here on unless the test moves it.
      await page.clock.install();
      await page.clock.pauseAt(Date.now() + 60_000);
      await two.choose('Doc B');
      await loading.waiting;
      const before = await page.locator('#frame-host').boundingBox();
      await page.clock.runFor(300);
      await expect(page.locator('#opening')).toBeVisible();
      expect(await page.locator('#frame-host').boundingBox()).toEqual(before);
      loading.release();
      // The page is usable while the bar is still up; its frames are asked for by hand.
      await expect
        .poll(async () => {
          await page.clock.runFor(20);
          return page.locator('#frame-host iframe').count();
        })
        .toBe(1);
      await expect(page.locator('#title')).toHaveText('Doc B');
      await expect(page.locator('#stay')).toBeHidden();
      await page.clock.runFor(1000);
      await expect(page.locator('#opening')).toBeHidden();
    } finally {
      await two.it.close();
    }
  });
}

test('an opening bar that was up is still read after a quick arrival', async ({ browser }) => {
  const two = await twoDocuments(browser, 'en');
  const { page } = two.it;
  try {
    const loading = await two.loadingB();
    // No bar from the first load is still on its way out on the real clock.
    await expect(page.locator('#opening')).toBeHidden();
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 60_000);
    await two.choose('Doc B');
    await loading.waiting;
    await page.clock.runFor(300);
    await expect(page.locator('#opening')).toBeVisible();
    loading.release();
    // No time passes for the page: only what the network delivers moves it on.
    await expect(page.locator('#title')).toHaveText('Doc B');
    await expect(page.locator('#opening')).toBeVisible();
    await page.clock.runFor(500);
    await expect(page.locator('#opening')).toBeHidden();
  } finally {
    await two.it.close();
  }
});

test('the reload offered after a restore says so, and the typed words come back', async ({
  browser,
}) => {
  const two = await restoringWhileTyping(browser, false);
  const { page } = two.it;
  try {
    await answer(page, two.restore);
    await expect(page.locator('#banner-text')).toHaveText(
      english.bannerDone.replace('{0}', 'Shared notes'),
    );
    // Later looks at Cloud leave the offer as it is.
    await lookedAgain(page);
    await expect(page.locator('#banner-text')).toHaveText(
      english.bannerDone.replace('{0}', 'Shared notes'),
    );
    await page.locator('#reload').click();
    await expect(page.locator('#banner')).toBeHidden();
    await restoreDraft(page, 'en');
    await expect(editor(page).locator('.ak-ed-doc')).toContainText('TYPED.');
  } finally {
    await two.it.close();
  }
});

test('a newer revision from elsewhere is what an owed reload then says', async ({ browser }) => {
  const two = await restoringWhileTyping(browser, false);
  const { page } = two.it;
  try {
    await answer(page, two.restore);
    await expect(page.locator('#reload')).toBeVisible();
    await two.write(two.it.id, 'Theirs.');
    await lookedAgain(page);
    await expect(page.locator('#banner-text')).toHaveText(english.cloud_bannerChanged);
    await expect(editor(page).locator('.ak-ed-doc')).toContainText('TYPED.');
  } finally {
    await two.it.close();
  }
});

test('a newer revision once said stays said through a dialog', async ({ browser }) => {
  const two = await restoringWhileTyping(browser, false);
  const { page } = two.it;
  try {
    await answer(page, two.restore);
    await expect(page.locator('#reload')).toBeVisible();
    await two.write(two.it.id, 'Theirs.');
    await lookedAgain(page);
    await expect(page.locator('#banner-text')).toHaveText(english.cloud_bannerChanged);
    // Every change of the banner is announced, so there must be none.
    await page.evaluate(() => {
      const said: string[] = [];
      Object.assign(window, { said });
      const node = document.getElementById('banner-text') as HTMLElement;
      new MutationObserver(() => said.push(node.textContent ?? '')).observe(node, {
        childList: true,
      });
    });
    await page.locator('#export').click();
    await expect(page.locator('#export-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await lookedAgain(page);
    expect(await page.evaluate(() => (window as unknown as { said: string[] }).said)).toEqual([]);
    await expect(page.locator('#banner-text')).toHaveText(english.cloud_bannerChanged);
  } finally {
    await two.it.close();
  }
});

/** Requests stay few, and the deletion is said, over more than one look. */
async function saysGoneQuietly(page: Page, narrow: boolean, act: () => Promise<unknown>) {
  let count = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/')) count += 1;
  });
  await act();
  await lookedAgain(page);
  await expect(page.locator('#banner-text')).toContainText('not available to you');
  if (narrow) await page.locator('#list-toggle').click();
  await page.waitForTimeout(2000);
  expect(count).toBeLessThan(12);
  if (narrow) {
    await expect(page.locator('#list-toggle')).toHaveAttribute('aria-expanded', 'true');
  }
}

for (const width of [1440, 390]) {
  test(`a document deleted while a dialog holds the reload back is asked for little, ${width}`, async ({
    browser,
  }) => {
    const two = await twoDocuments(browser, 'en', width);
    const { page } = two.it;
    try {
      const restore = await gate(page, /api\/restore/);
      await two.history();
      await two.pressRestore();
      await page.locator('#confirm-yes').click();
      await restore.waiting;
      // On a phone History is a sheet over the toolbar.
      if (width < 800) await page.getByRole('button', { name: english.close }).first().click();
      await page.locator('#export').click();
      await expect(page.locator('#export-dialog')).toBeVisible();
      await answer(page, restore);
      await deleteDocument(two.it.send, two.it.id);
      await saysGoneQuietly(page, width < 800, () => page.keyboard.press('Escape'));
    } finally {
      await two.it.close();
    }
  });
}

test('a document deleted before the typed words are undone is asked for little', async ({
  browser,
}) => {
  const two = await restoringWhileTyping(browser, false);
  const { page } = two.it;
  try {
    await answer(page, two.restore);
    await expect(page.locator('#reload')).toBeVisible();
    await deleteDocument(two.it.send, two.it.id);
    const words = editor(page).locator('.ak-ed-doc');
    await saysGoneQuietly(page, false, async () => {
      await expect(async () => {
        await page.keyboard.press('Control+z');
        await expect(words).not.toContainText('TYPED', { timeout: 100 });
      }).toPass();
    });
  } finally {
    await two.it.close();
  }
});

/**
 * A reload is owed behind Export. The look that will start it is answered but
 * not yet delivered.
 */
async function lookAboutToReload(browser: Browser, width: number) {
  const two = await twoDocuments(browser, 'en', width);
  const { page } = two.it;
  // Lets a test stop the page looking when its window takes focus back.
  await page.addInitScript(() => {
    const real = window.addEventListener.bind(window);
    window.addEventListener = ((type: string, listener: EventListener) =>
      real(type, (event) => {
        if (type !== 'focus' || !('noFocusLooks' in window)) listener(event);
      })) as typeof window.addEventListener;
  });
  await page.reload();
  await expect(page.locator('#write')).toBeVisible();
  const restore = await gate(page, /api\/restore/);
  await two.history();
  await two.pressRestore();
  await page.locator('#confirm-yes').click();
  await restore.waiting;
  // An open History would say on its own that the document is gone.
  await page.locator('#history-close').click();
  await page.locator('#export').click();
  await expect(page.locator('#export-dialog')).toBeVisible();
  let deliver = () => {};
  const held = new Promise<void>((resolve) => {
    deliver = resolve;
  });
  let reached = () => {};
  const answered = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let used = false;
  await page.route(/api\/document\?/, async (route) => {
    if (used) return route.fallback();
    used = true;
    const response = await route.fetch();
    reached();
    await held;
    await route.fulfill({ response }).catch(() => {});
  });
  // The restore's own look is the one held.
  await answer(page, restore);
  await answered;
  await page.keyboard.press('Escape');
  return { ...two, deliver: () => deliver() };
}

const lookedFor = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });

for (const width of [1440, 390]) {
  test(`a look queued behind a reload that fails is still sent, ${width}`, async ({ browser }) => {
    const two = await lookAboutToReload(browser, width);
    const { page } = two.it;
    try {
      await deleteDocument(two.it.send, two.it.id);
      await lookedFor(page);
      two.deliver();
      // Cloud is otherwise looked at every half minute.
      await expect(page.locator('#banner-text')).toContainText('not available to you', {
        timeout: 10_000,
      });
    } finally {
      await two.it.close();
    }
  });
}

test('a look queued behind a reload that succeeds is sent after it', async ({ browser }) => {
  const two = await lookAboutToReload(browser, 1440);
  const { page } = two.it;
  try {
    let looks = 0;
    page.on('request', (request) => {
      if (/api\/document\?/.test(request.url())) looks += 1;
    });
    await lookedFor(page);
    // The editor taking focus after the reload would look on its own.
    await page.evaluate(() => Object.assign(window, { noFocusLooks: true }));
    two.deliver();
    // The reload asks twice; the queued look is the third.
    await expect.poll(() => looks, { timeout: 10_000 }).toBe(3);
    await page.waitForTimeout(2000);
    expect(looks).toBe(3);
  } finally {
    await two.it.close();
  }
});

test('a look answered while a reload is on its way is asked again', async ({ browser }) => {
  const two = await lookAboutToReload(browser, 1440);
  const { page } = two.it;
  try {
    let fail = () => {};
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    let reached = () => {};
    const reloading = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let used = false;
    // The first question the reload asks is held, then meets a deleted document.
    await page.route(/api\/document\?/, async (route) => {
      if (used) return route.fallback();
      used = true;
      reached();
      await held;
      await route.fallback();
    });
    two.deliver();
    await reloading;
    const other = page.waitForResponse(/api\/document\?/);
    await lookedFor(page);
    await (await other).finished();
    await deleteDocument(two.it.send, two.it.id);
    fail();
    await expect(page.locator('#banner-text')).toContainText('not available to you', {
      timeout: 10_000,
    });
  } finally {
    await two.it.close();
  }
});

test('a restore is shown at once while an earlier look is unanswered', async ({ browser }) => {
  const two = await twoDocuments(browser, 'en');
  const { page } = two.it;
  try {
    const silent = await gate(page, /api\/document\?/);
    await lookedFor(page);
    await silent.waiting;
    await two.history();
    await two.pressRestore();
    await page.locator('#confirm-yes').click();
    await expect(editor(page).locator('.ak-ed-doc')).not.toContainText('X second words.', {
      timeout: 10_000,
    });
    silent.release();
  } finally {
    await two.it.close();
  }
});

test.describe('Cloud slide decks', () => {
  let deckCompiler: string;
  test.beforeAll(async () => {
    deckCompiler = await buildDeckEditorCompiler();
  });

  async function fixture(browser: Browser) {
    const env = cloudEnv();
    const network = { offline: false };
    const send = (url: string, init: RequestInit) => {
      if (network.offline) throw new TypeError('offline');
      return handleRequest(new Request(url, init), env, new Date());
    };
    const device = (token = TOKEN) =>
      createCloudDocumentStore(createCloudDocumentsClient({ baseUrl: ORIGIN, token, fetch: send }));
    const owner = device();
    const made = await owner.create(cloudDeck());
    if (!made.ok) throw new Error(made.message);
    const id = made.document.id;
    const { context, page, errors } = await browserFor(browser, 'en');
    let server: DocsStudio | undefined;
    const open = async (scope = 'one', token = TOKEN) => {
      const port = server?.port ?? 0;
      await page.goto('about:blank');
      await server?.close();
      server = await startDocsStudio({
        port,
        backend: createCloudBackend({
          draftScope: scope,
          store: device(token),
          deckCompiler,
        }),
      });
      await page.goto(`${server.url}#${id}`);
      await expect(page.locator('#review-toggle')).toBeVisible({ timeout: 30_000 });
    };
    const revoke = async () => {
      const response = await send(
        `${ORIGIN}/v1/documents/${id.replace('doc-', 'doc_')}/grants/reader`,
        {
          method: 'DELETE',
          headers: { authorization: `Bearer ${TOKEN}` },
        },
      );
      expect(response.ok).toBe(true);
    };
    const grant = async (role: string) => {
      const response = await send(`${ORIGIN}/v1/documents/${id.replace('doc-', 'doc_')}/grants`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ role, userId: 'reader', confirm: true }),
      });
      expect(response.ok).toBe(true);
    };
    const close = async () => {
      await context.close();
      await server?.close();
    };
    return { open, page, owner, network, errors, id, close, grant, revoke };
  }

  test('the narrowest phone keeps a deck header at two rows with Review', async ({ browser }) => {
    test.setTimeout(120_000);
    const it = await fixture(browser);
    const { page } = it;
    try {
      await page.setViewportSize({ width: 320, height: 640 });
      await it.open();
      await expect(page.locator('#opening')).toBeHidden({ timeout: 30_000 });
      for (const language of ['en', 'vi']) {
        if (language === 'vi') {
          await page.evaluate(() => document.getElementById('language')?.click());
          await expect(page.locator('#review-toggle')).toHaveText('Nhận xét');
        }
        const header = await page.evaluate(() => {
          const shown = [...document.querySelectorAll('.toolbar .btn')]
            .map((node) => ({ id: node.id, box: node.getBoundingClientRect() }))
            .filter(({ box }) => box.width > 0);
          return {
            buttons: shown.map(({ id, box }) => `${id}@${Math.round(box.top)}`),
            rows: new Set(shown.map(({ box }) => Math.round(box.top))).size,
            clipped: shown.filter(({ id }) => {
              const node = document.getElementById(id) as HTMLElement;
              return id !== 'theme' && node.scrollWidth > node.clientWidth;
            }).length,
            small: shown.filter(({ box }) => box.width < 44 || box.height < 44).length,
            inside: shown.every(({ box }) => box.left >= 0 && box.right <= window.innerWidth),
          };
        });
        expect(header.rows, `${language}: ${header.buttons.join(' ')}`).toBe(2);
        expect(header, language).toMatchObject({ clipped: 0, small: 0, inside: true });
      }
    } finally {
      await it.close();
    }
  });

  test('review follows the current slide and a viewer cannot post or restore', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const it = await fixture(browser);
    const { page, owner, id } = it;
    try {
      await it.grant('reviewer');
      await it.open('reader', `${TOKEN}-reader`);
      await expect(page.locator('#path')).toContainText('Reviewer');
      await expect(editor(page).getByLabel('Speaker notes')).toHaveCount(0);
      await expect(page.locator('#duplicate')).toBeHidden();
      await page.locator('#review-toggle').click();
      await expect(page.locator('#review-slide')).toContainText('start');
      await page.locator('#review-text').fill('PRIVATE-COMMENT <b>here</b>');
      await page.locator('#review-form button').click();
      await expect(page.locator('#review-list')).toContainText('PRIVATE-COMMENT <b>here</b>');
      await expect(page.locator('#review-list b')).toHaveCount(0);
      await editor(page)
        .locator('body')
        .evaluate(() => {
          const deck = (window as Window & typeof globalThis & { akDeck: { next(): boolean } })
            .akDeck;
          return deck.next();
        });
      await expect(page.locator('#review-slide')).toContainText('end');
      await expect(page.locator('#review-list')).toBeEmpty();
      await it.revoke();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.locator('#review-toggle')).toBeHidden();
      await expect(page.locator('#history-toggle')).toBeDisabled();
      await expect(page.locator('#export')).toBeDisabled();
      await it.grant('reviewer');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.locator('#review-toggle')).toBeVisible();
      await expect(page.locator('#history-toggle')).toBeEnabled();
      await expect(page.locator('#export')).toBeEnabled();
      expect(await owner.find(id)).toMatchObject({ head: 1 });
      await it.grant('editor');
      await it.open('reader', `${TOKEN}-reader`);
      await expect(page.locator('#path')).toContainText('Editor');
      await expect(page.locator('#docs button')).toHaveCount(0);
      await page.locator('#review-toggle').click();
      await expect(page.locator('#review-list')).toContainText('PRIVATE-COMMENT');
      await expect(editor(page).getByLabel('Speaker notes')).toHaveValue('PRIVATE-SPEAKER-NOTES');
      await editor(page).getByLabel('Speaker notes').fill('New notes');
      await pressSave(page, 'en');
      await expect(page.locator('#path')).toContainText('revision 2');
      await it.grant('viewer');
      await it.open('reader', `${TOKEN}-reader`);
      await expect(page.locator('#path')).toContainText('Viewer');
      await page.locator('#review-toggle').click();
      await expect(page.locator('#review-form')).toBeHidden();
      await page.locator('#history-toggle').click();
      await expect(page.locator('#revisions li')).toHaveCount(2);
      await expect(page.locator('#revisions').getByRole('button', { name: 'Restore' })).toHaveCount(
        0,
      );
      expect(it.errors).toEqual([]);
    } finally {
      await it.close();
    }
  });

  test('reconnect restores only this account’s draft and asks before overwriting a newer revision', async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const it = await fixture(browser);
    const { page, owner, id } = it;
    const notes = editor(page).getByLabel('Speaker notes');
    try {
      await it.open();
      await notes.fill('Work kept offline');
      it.network.offline = true;
      await pressSave(page, 'en');
      await expect(page.locator('#banner')).toContainText('AK Cloud cannot be reached');
      await expect(editor(page).locator('.ak-de-head .ak-ed-status')).toHaveAttribute(
        'data-draft',
        'saved',
      );
      it.network.offline = false;
      expect(
        await owner.save({
          id,
          baseRevision: '1',
          spec: cloudDeck('Saved elsewhere'),
          actor: { kind: 'person' },
        }),
      ).toMatchObject({ ok: true });
      await it.open('two');
      await expect(notes).toHaveValue('Saved elsewhere');
      await expect(editor(page).getByText('Unsaved draft found')).toHaveCount(0);
      await it.open();
      await restoreDraft(page, 'en');
      await expect(notes).toHaveValue('Work kept offline');
      await pressSave(page, 'en');
      const question = editor(page).getByRole('alertdialog');
      await expect(question).toContainText('newer revision');
      await expect(page.locator('#conflict-mine')).toContainText('Work kept offline');
      await expect(page.locator('#conflict-theirs')).toContainText('Saved elsewhere');
      expect(await owner.find(id)).toMatchObject({ head: 2 });
      await question.getByRole('button', { name: 'Overwrite' }).click();
      await expect(page.locator('#path')).toContainText('revision 3');
      await page.locator('#history-toggle').click();
      const prior = page.locator('#revisions > li').nth(1);
      await prior.getByRole('button', { name: 'Changes' }).click();
      await expect(prior.locator('.changes')).toContainText('Work kept offline');
      await prior.getByRole('button', { name: 'Restore' }).click();
      await page.locator('#confirm-yes').click();
      await expect(page.locator('#path')).toContainText('revision 4', { timeout: 15_000 });
      await expect(notes).toHaveValue('Saved elsewhere');
      expect(it.errors).toEqual([]);
    } finally {
      await it.close();
    }
  });

  test('editable and public downloads reopen without a network, source or assets from another deck', async ({
    browser,
  }, info) => {
    test.setTimeout(120_000);
    const it = await fixture(browser);
    const { page, owner, id } = it;
    try {
      await owner.review(id, '1', 'start', 'PRIVATE-COMMENT');
      const other = cloudDeck('OTHER-DECK-NOTES');
      const otherDot =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      other.assets.dot.data = otherDot;
      const second = await owner.create(other);
      if (!second.ok) throw new Error(second.message);
      expect(second.document.id).not.toBe(id);
      await it.open();
      const copies: string[] = [];
      for (const kind of ['editable', 'published']) {
        await page.locator('#export').click();
        await page.locator(`#export-form [value="${kind}"]`).check();
        await expect(page.locator('#history-choice')).toBeHidden();
        const [download] = await Promise.all([
          page.waitForEvent('download'),
          page.locator('#export-form button[type=submit]').click(),
        ]);
        const file = info.outputPath(`${kind}.html`);
        await download.saveAs(file);
        const html = readFileSync(file, 'utf8');
        copies.push(pathToFileURL(file).href);
        expect(html).toContain(PUBLIC_DOT);
        for (const forbidden of [id, TOKEN, 'PRIVATE-COMMENT', 'OTHER-DECK-NOTES', otherDot]) {
          expect(html).not.toContain(forbidden);
        }
        for (const secret of ['PRIVATE-SPEAKER-NOTES', 'PRIVATE-SLIDE', PRIVATE_DOT]) {
          expect(html.includes(secret)).toBe(kind === 'editable');
        }
      }
      const outside: string[] = [];
      page.on('request', (request) => {
        if (/^https?:/u.test(request.url())) outside.push(request.url());
      });
      await page.context().setOffline(true);
      await page.goto(copies[0] as string);
      await expect(page.getByLabel('Speaker notes')).toHaveValue('PRIVATE-SPEAKER-NOTES');
      await page.getByLabel('Speaker notes').fill('Changed offline');
      await expect(page.getByLabel('Speaker notes')).toHaveValue('Changed offline');
      await page.goto(copies[1] as string);
      await expect(page.getByRole('heading', { name: 'Hello harbor' })).toBeVisible();
      await expect(page.locator('#ak-edit-host, #ak-edit-source')).toHaveCount(0);
      expect(
        await page.evaluate(
          () =>
            (
              window as Window & typeof globalThis & { akDeck: { state(): { count: number } } }
            ).akDeck.state().count,
        ),
      ).toBe(2);
      expect(
        await page.evaluate(() =>
          Array.from(document.images).every((image) => image.naturalWidth > 0),
        ),
      ).toBe(true);
      expect(outside).toEqual([]);
      expect(it.errors).toEqual([]);
    } finally {
      await it.close();
    }
  });
});
