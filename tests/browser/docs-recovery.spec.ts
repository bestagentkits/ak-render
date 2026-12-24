/**
 * What the Studio does when the files change under it: renames, restarts,
 * failed opens, and narrow screens.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type Dialog, expect, type Frame, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { createFileDocumentStore } from '../../src/document/file-store.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('docs-recovery');
let bundle: string;
test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const note = (title: string, text: string) =>
  `version: 1\nmeta:\n  title: ${title}\nblocks:\n  - type: text\n    id: intro\n    text: ${text}\n`;

// A choice still loading has a frame of its own, out of sight.
const editor = (page: Page) => page.frameLocator('#frame-host iframe:not(.loading)');
const body = (page: Page) => editor(page).locator('#ak-main-content');
const choose = (page: Page, path: string) => page.locator('.doc').filter({ hasText: path }).click();

async function type(page: Page, words: string): Promise<void> {
  await expect(editor(page).getByRole('button', { name: /^(Edit|Sửa)$/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(` ${words}`);
  // The draft is written after a pause in typing.
  await page.waitForTimeout(2500);
}

const card = (page: Page) => editor(page).locator('.ak-ed-recover');

/** The draft records this browser holds that contain `words`, with their keys. */
function holding(page: Page, words: string): Promise<string[]> {
  return page.evaluate(
    (wanted) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open('ak-render-documents');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const found: string[] = [];
          const cursor = open.result.transaction('drafts').objectStore('drafts').openCursor();
          cursor.onsuccess = () => {
            const at = cursor.result;
            if (at === null) {
              open.result.close();
              resolve(found);
              return;
            }
            if (JSON.stringify(at.value).includes(wanted)) found.push(String(at.key));
            at.continue();
          };
          cursor.onerror = () => reject(cursor.error);
        };
      }),
    words,
  );
}

/** Whether this window would ask the browser to confirm leaving it now. */
const asks = (scope: Page | Frame): Promise<boolean> =>
  scope.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });

const framed = async (page: Page): Promise<Frame> => {
  const handle = await page.locator('#frame-host iframe').elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error('no editor frame');
  return frame;
};

/** Reload, accepting whatever is asked; true when the browser asked before leaving. */
async function reloadAsked(page: Page): Promise<boolean> {
  const seen: string[] = [];
  const answer = (dialog: Dialog) => {
    seen.push(dialog.type());
    void dialog.accept();
  };
  page.on('dialog', answer);
  await page.reload();
  page.off('dialog', answer);
  return seen.includes('beforeunload');
}

/** As when site data is cleared under an open page. */
const clearDrafts = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('ak-render-documents');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const cleared = open.result.transaction('drafts', 'readwrite');
          cleared.objectStore('drafts').clear();
          cleared.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );

/** Start the same server again, on the same port, for another folder or file. */
type Restart = (next?: { root?: string; only?: string[] }) => Promise<void>;

async function folder(
  name: string,
  files: Record<string, string>,
  lang: string,
  page: Page,
  task: (context: { root: string; studio: () => DocsStudio; restart: Restart }) => Promise<void>,
): Promise<void> {
  const root = join(workspace.dir(), `${name}-${lang}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  let studio = await startDocsStudio({ root, editorCompiler: bundle });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.addInitScript((value) => {
      // Not on about:blank, which has no storage.
      if (location.protocol === 'http:') localStorage.setItem('ak-docs-lang', value);
    }, lang);
    await page.goto(studio.url);
    await task({
      root,
      studio: () => studio,
      restart: async (next = {}) => {
        const { port } = studio;
        await page.goto('about:blank');
        await studio.close();
        studio = await startDocsStudio({ root, ...next, editorCompiler: bundle, port });
        await page.goto(studio.url);
      },
    });
    expect(errors).toEqual([]);
  } finally {
    await studio.close();
  }
}

const words = {
  en: {
    renamed: 'q3.yaml was renamed outside the Studio. It is now q4.yaml.',
    moved: 'gone.yaml is no longer there. It may now be big.yaml.',
    open: 'Open big.yaml',
    several: 'gone.yaml is no longer there. It may now be one of these: big.yaml, twin.yaml.',
    many: 'one of these: big.yaml, c.yaml, d.yaml and 2 more.',
    lost: 'This browser could not keep a draft of your unsaved changes. If you continue, they are lost.',
    restoreLost: 'so your unsaved changes will be lost',
    kept: 'Your unsaved changes stay as a draft in this browser.',
    held: 'The history of the deleted alice.yaml still holds that name. Choose another name, or open the missing document and use Replace file.',
    failed: /gone|went wrong/i,
    unsaved: 'Not saved: Studio is not running any more',
    unversioned: 'No version yet: add version: 1 and meta.title',
  },
  vi: {
    renamed: 'q3.yaml đã được đổi tên bên ngoài Studio. Tên mới là q4.yaml.',
    moved: 'Không còn thấy gone.yaml. Có thể tệp giờ là big.yaml.',
    open: 'Mở big.yaml',
    several: 'Không còn thấy gone.yaml. Có thể tệp giờ là một trong các tệp: big.yaml, twin.yaml.',
    many: 'một trong các tệp: big.yaml, c.yaml, d.yaml và 2 tệp khác.',
    lost: 'Trình duyệt này không lưu được bản nháp cho thay đổi chưa lưu. Nếu tiếp tục, phần đó sẽ mất.',
    restoreLost: 'nên thay đổi chưa lưu sẽ mất',
    kept: 'Thay đổi chưa lưu được giữ làm bản nháp trong trình duyệt này.',
    held: 'Lịch sử của tệp alice.yaml đã xóa vẫn đang giữ tên này. Hãy chọn tên khác, hoặc mở tài liệu đang thiếu tệp và dùng “Ghi đè tệp”.',
    failed: /./,
    unsaved: 'Chưa lưu được: Studio không còn chạy nữa',
    unversioned: 'Chưa có version: hãy thêm version: 1 và meta.title',
  },
} as const;

for (const lang of ['en', 'vi'] as const) {
  const t = words[lang];

  test(`unsaved work follows a rename made outside (${lang})`, async ({ page }) => {
    const files = { 'q3.yaml': note('Q3', 'Start.'), 'other.yaml': note('Other', 'Else.') };
    await folder('rename', files, lang, page, async ({ root }) => {
      await choose(page, 'q3.yaml');
      await type(page, 'MY-UNSAVED-WORDS');
      renameSync(join(root, 'q3.yaml'), join(root, 'q4.yaml'));
      await expect(page.locator('#banner-text')).toHaveText(t.renamed);
      await expect(page.locator('#path')).toHaveText('q4.yaml');
      await page.reload();
      await expect(page.locator('#path')).toHaveText('q4.yaml');
      const card = editor(page).locator('.ak-ed-recover-title');
      await expect(card).toBeVisible();
      // Another document is not offered it.
      await choose(page, 'other.yaml');
      await expect(page.locator('#path')).toHaveText('other.yaml');
      await expect(body(page)).toContainText('Else.');
      await expect(card).toBeHidden();
    });
  });

  test(`an unfollowed rename is offered by the old name, and moved only on restore (${lang})`, async ({
    page,
  }) => {
    await folder('moved', { 'q3.yaml': note('Q3', 'Start.') }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('q3.yaml');
      await type(page, 'MOVED-WORDS');
      const before = await holding(page, 'MOVED-WORDS');
      expect(before).toHaveLength(1);
      await page.goto('about:blank');
      mkdirSync(join(root, 'sub'));
      renameSync(join(root, 'q3.yaml'), join(root, 'sub/q4.yaml'));
      await page.goBack();
      await choose(page, 'sub/q4.yaml');
      await expect(page.locator('#path')).toHaveText('sub/q4.yaml');
      await expect(card(page)).toContainText('q3.yaml');
      await expect(card(page)).not.toContainText(/page\/|doc-|drafts\//);
      expect(await holding(page, 'MOVED-WORDS')).toEqual(before);
      await card(page)
        .getByRole('button', { name: /^(Restore|Khôi phục)/ })
        .click();
      await expect(editor(page).locator('.ak-ed-doc')).toContainText('MOVED-WORDS');
      await expect.poll(() => holding(page, 'MOVED-WORDS')).not.toEqual(before);
      expect(await holding(page, 'MOVED-WORDS')).toHaveLength(1);
      expect(readFileSync(join(root, 'sub/q4.yaml'), 'utf8')).not.toContain('MOVED-WORDS');
    });
  });

  test(`a deleted document's words stay its own when an identical one is made (${lang})`, async ({
    page,
  }) => {
    const text = note('Weekly', 'Start.');
    await folder('identical', { 'alice.yaml': text }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('alice.yaml');
      await type(page, 'ALICE-WORDS');
      const before = await holding(page, 'ALICE-WORDS');
      await page.goto('about:blank');
      rmSync(join(root, 'alice.yaml'));
      // Made as a new document, not moved there: it has a history of its own.
      const actor = { kind: 'person' } as const;
      const made = await createFileDocumentStore({ root }).create({
        path: 'bob.yaml',
        actor,
        spec: parse(text),
      });
      expect(made.ok).toBe(true);
      await page.goBack();
      await choose(page, 'bob.yaml');
      await expect(page.locator('#path')).toHaveText('bob.yaml');
      // Named as another file's, and left where it is.
      await expect(card(page)).toContainText('alice.yaml');
      await expect(card(page)).toHaveAttribute('data-relation', 'gone');
      expect(await holding(page, 'ALICE-WORDS')).toEqual(before);
      writeFileSync(join(root, 'alice.yaml'), text);
      await page.reload();
      await expect(body(page)).toContainText('Start.');
      await expect(page.locator('#write')).toBeFocused();
      await expect(card(page)).toBeHidden();
      await choose(page, 'alice.yaml');
      await expect(page.locator('#path')).toHaveText('alice.yaml');
      await expect(card(page)).toHaveAttribute('data-relation', 'current');
      expect(await holding(page, 'ALICE-WORDS')).toEqual(before);
    });
  });

  test(`a deleted document is still opened with its words (${lang})`, async ({ page }) => {
    await folder('deleted', { 'a.yaml': note('A', 'Start.') }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'DELETED-WORDS');
      rmSync(join(root, 'a.yaml'));
      await page.reload();
      await choose(page, 'a.yaml');
      // The file is not there, so nothing is said to be unchanged.
      await expect(card(page)).toContainText(/until you restore|cho đến khi bạn khôi phục/);
      await expect(card(page)).not.toContainText(/was not changed|không thay đổi/);
      await card(page)
        .getByRole('button', { name: /^(Restore|Khôi phục)/ })
        .click();
      await expect(editor(page).locator('.ak-ed-doc')).toContainText('DELETED-WORDS');
    });
  });

  test(`a view of one file is not offered its identical sibling's words (${lang})`, async ({
    page,
  }) => {
    const text = note('Twin', 'Start.');
    const files = { 'a.yaml': text, 'b.yaml': text };
    await folder('single', files, lang, page, async ({ restart }) => {
      await choose(page, 'a.yaml');
      await type(page, 'ONLY-A-WORDS');
      const before = await holding(page, 'ONLY-A-WORDS');
      await restart({ only: ['b.yaml'] });
      await expect(body(page)).toContainText('Start.');
      await expect(page.locator('#write')).toBeFocused();
      await expect(card(page)).toBeHidden();
      expect(await holding(page, 'ONLY-A-WORDS')).toEqual(before);
      await restart();
      await choose(page, 'a.yaml');
      await expect(card(page)).toHaveAttribute('data-relation', 'current');
    });
  });

  test(`two folders on one port keep their own words (${lang})`, async ({ page }) => {
    const text = note('Weekly', 'Start.');
    await folder('first', { 'report.yaml': text }, lang, page, async ({ root, restart }) => {
      await expect(page.locator('#path')).toHaveText('report.yaml');
      await type(page, 'FIRST-WORDS');
      const before = await holding(page, 'FIRST-WORDS');
      const second = `${root}-second`;
      rmSync(second, { recursive: true, force: true });
      mkdirSync(second);
      writeFileSync(join(second, 'report.yaml'), text);
      await restart({ root: second });
      await expect(body(page)).toContainText('Start.');
      await expect(page.locator('#write')).toBeFocused();
      await expect(card(page)).toBeHidden();
      expect(await holding(page, 'FIRST-WORDS')).toEqual(before);

      // A copy of the folder, history and all, is told apart without internals.
      const copy = `${root}-copy`;
      rmSync(copy, { recursive: true, force: true });
      cpSync(root, copy, { recursive: true });
      await restart({ root: copy });
      await expect(card(page)).toHaveAttribute('data-relation', 'other-copy');
      await expect(card(page)).not.toContainText(/page\/|doc-|drafts\//);
      expect(await holding(page, 'FIRST-WORDS')).toEqual(before);

      await restart();
      await expect(card(page)).toHaveAttribute('data-relation', 'current');
    });
  });

  test(`not now is for this visit, and a save that fails says so (${lang})`, async ({ page }) => {
    await folder('later', { 'a.yaml': note('A', 'Start.') }, lang, page, async (context) => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'LATER-WORDS');
      await page.reload();
      await card(page)
        .getByRole('button', { name: /^(Not now|Để sau)$/ })
        .click();
      await expect(card(page)).toBeHidden();
      await page.reload();
      await card(page)
        .getByRole('button', { name: /^(Restore|Khôi phục)/ })
        .click();
      await expect(editor(page).locator('.ak-ed-doc')).toContainText('LATER-WORDS');
      await context.studio().close();
      await editor(page)
        .getByRole('button', { name: /^(Save|Lưu)$/ })
        .click();
      await expect(editor(page).locator('.ak-ed-status')).toContainText(t.unsaved);
      expect(readFileSync(join(context.root, 'a.yaml'), 'utf8')).not.toContain('LATER-WORDS');
    });
  });

  test(`a restart on the same port offers the draft as the person's own (${lang})`, async ({
    page,
  }) => {
    await folder('restart', { 'q3.yaml': note('Q3', 'Start.') }, lang, page, async (context) => {
      await expect(page.locator('#path')).toHaveText('q3.yaml');
      await type(page, 'KEPT-WORDS');
      await context.restart();
      const card = editor(page).locator('[data-relation]');
      await expect(card).toHaveAttribute('data-relation', 'current');
      await expect(card).not.toContainText(/page\/|doc-|docs\//);
    });
  });

  test(`a slow open never lands in the document chosen after it (${lang})`, async ({ page }) => {
    const files = { 'a.yaml': note('A', 'First.'), 'b.yaml': note('B', 'Second.') };
    await folder('slow', files, lang, page, async () => {
      let asked = 0;
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const id = await page.locator('.doc').filter({ hasText: 'a.yaml' }).getAttribute('data-id');
      const ofA = (url: URL) =>
        url.pathname.endsWith('/api/document') && url.searchParams.get('id') === id;
      // The answer asked once the page of a.yaml is up, before it is applied.
      await page.route(ofA, async (route) => {
        asked += 1;
        if (asked === 2) await held;
        await route.continue();
      });
      await choose(page, 'a.yaml');
      await expect.poll(() => asked).toBe(2);
      await choose(page, 'b.yaml');
      await expect(page.locator('#write')).toBeFocused();
      const late = page.waitForResponse((response) => ofA(new URL(response.url())));
      release();
      await late;
      await page.waitForTimeout(3000);
      await expect(page.locator('#path')).toHaveText('b.yaml');
      await expect(page.locator('#title')).toHaveText('B');
      await expect(body(page)).toContainText('Second.');
      await expect(page.locator('#banner')).toBeHidden();
    });
  });

  test(`a failed open leaves the open document watched (${lang})`, async ({ page }) => {
    const files = { 'a.yaml': note('A', 'First.'), 'notes.yaml': note('Notes', 'Second.') };
    await folder('failed', files, lang, page, async ({ root }) => {
      await choose(page, 'a.yaml');
      await expect(body(page)).toContainText('First.');
      // Let the open finish its own list refresh before the file goes.
      await expect(page.locator('#write')).toBeFocused();
      await page.waitForLoadState('networkidle');
      rmSync(join(root, 'notes.yaml'));
      await choose(page, 'notes.yaml');
      await expect(page.locator('.toast')).toContainText(t.failed);
      await expect(page.locator('.doc').filter({ hasText: 'notes.yaml' })).toHaveCount(0);
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await expect(page.locator('#export')).toBeEnabled();
      await page.locator('#history-toggle').click();
      await expect(page.locator('.rev').first()).toBeVisible();
      writeFileSync(join(root, 'a.yaml'), note('A', 'Changed outside.'));
      await expect(page.locator('#banner-text')).toContainText('a.yaml');
    });
  });

  test(`a missing file names the likely one and offers to open it (${lang})`, async ({ page }) => {
    const text = note('Kept', 'Words.');
    await folder('missing', { 'gone.yaml': text }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('gone.yaml');
      // Two files hold it, so neither is taken for it. Both are in place before
      // the old one goes: no poll can see a plain rename.
      writeFileSync(join(root, 'big.yaml'), text);
      writeFileSync(join(root, 'twin.yaml'), text);
      rmSync(join(root, 'gone.yaml'));
      // Neither is singled out.
      await expect(page.locator('#banner-text')).toContainText(t.several);
      await expect(page.locator('#open-likely')).toBeHidden();
      for (const name of ['c', 'd', 'e']) writeFileSync(join(root, `${name}.yaml`), text);
      await expect(page.locator('#banner-text')).toContainText(t.many);
      for (const name of ['c', 'd', 'e', 'twin']) rmSync(join(root, `${name}.yaml`));
      await expect(page.locator('#banner-text')).toContainText(t.moved);
      await expect(page.locator('#banner')).not.toContainText(/was deleted|đã bị xóa/);
      const open = page.getByRole('button', { name: t.open });
      await expect(open).toHaveClass(/primary/);
      await expect(page.locator('#replace')).not.toHaveClass(/primary/);
      await open.click();
      await expect(page.locator('#path')).toHaveText('big.yaml');
      expect(existsSync(join(root, 'gone.yaml'))).toBe(false);
      expect(readFileSync(join(root, 'big.yaml'), 'utf8')).toContain('Words.');
    });
  });

  test(`twins of a deleted document are offered its words and take nothing (${lang})`, async ({
    page,
  }) => {
    const text = note('Weekly', 'Start.');
    await folder('twins', { 'alice.yaml': text }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('alice.yaml');
      await type(page, 'ALICE-WORDS');
      const before = await holding(page, 'ALICE-WORDS');
      await page.goto('about:blank');
      rmSync(join(root, 'alice.yaml'));
      writeFileSync(join(root, 'bob.yaml'), text);
      writeFileSync(join(root, 'carol.yaml'), text);
      await page.goBack();
      const alice = page.locator('.doc').filter({ hasText: 'alice.yaml' });
      for (const name of ['bob.yaml', 'carol.yaml']) {
        await choose(page, name);
        await expect(page.locator('#path')).toHaveText(name);
        await expect(card(page)).toHaveAttribute('data-relation', 'gone');
        await expect(card(page)).toContainText('alice.yaml');
        await expect(alice).toContainText(/missing|mất tệp/i);
        expect(await holding(page, 'ALICE-WORDS')).toEqual(before);
      }
      await card(page)
        .getByRole('button', { name: /^(Restore|Khôi phục)/ })
        .click();
      await expect(editor(page).locator('.ak-ed-doc')).toContainText('ALICE-WORDS');
      await expect.poll(() => holding(page, 'ALICE-WORDS')).not.toEqual(before);
      await expect(alice).toContainText(/missing|mất tệp/i);
    });
  });

  test(`a new document under a deleted one's name says who holds it (${lang})`, async ({
    page,
  }) => {
    await folder('held', { 'alice.yaml': note('Alice', 'Hi.') }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('alice.yaml');
      rmSync(join(root, 'alice.yaml'));
      await page.locator('#new').click();
      await page.locator('#name-form input[name="title"]').fill('Alice');
      await page.locator('#name-submit').click();
      await expect(page.locator('#name-error')).toHaveText(t.held);
      expect(existsSync(join(root, 'alice.yaml'))).toBe(false);
    });
  });

  test(`a copy of a twin never takes a deleted document's words (${lang})`, async ({ page }) => {
    const text = note('Weekly', 'Start.');
    const files = { 'alice.yaml': text, 'bob.yaml': text };
    await folder('rival', files, lang, page, async ({ root }) => {
      await choose(page, 'bob.yaml');
      await expect(page.locator('#path')).toHaveText('bob.yaml');
      await choose(page, 'alice.yaml');
      await expect(page.locator('#path')).toHaveText('alice.yaml');
      await type(page, 'ALICE-WORDS');
      rmSync(join(root, 'alice.yaml'));
      await page.reload();
      await expect(page.locator('.doc').filter({ hasText: 'alice.yaml' })).toContainText(
        /missing|mất tệp/i,
      );
      cpSync(join(root, 'bob.yaml'), join(root, 'carol.yaml'));
      await page.reload();
      await choose(page, 'carol.yaml');
      await expect(page.locator('#path')).toHaveText('carol.yaml');
      await expect(card(page)).toHaveAttribute('data-relation', 'gone');
      await expect(card(page)).toContainText('alice.yaml');
      await expect(page.locator('.doc').filter({ hasText: 'alice.yaml' })).toHaveCount(1);
    });
  });

  test(`a draft cleared from storage is written again before it is promised (${lang})`, async ({
    page,
  }) => {
    const files = { 'a.yaml': note('A', 'First.'), 'b.yaml': note('B', 'Second.') };
    await folder('cleared', files, lang, page, async () => {
      await choose(page, 'a.yaml');
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'CLEARED-WORDS');
      await clearDrafts(page);
      await choose(page, 'b.yaml');
      await expect(page.locator('#confirm-dialog')).toBeVisible();
      await expect(page.locator('#confirm-copy')).toBeHidden();
      // Promised only once it is stored again.
      expect(await holding(page, 'CLEARED-WORDS')).toHaveLength(1);
    });
  });

  test(`a cleared draft that cannot be written again is called lost (${lang})`, async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (localStorage.getItem('full') === '1') {
          throw new DOMException('full', 'QuotaExceededError');
        }
        return put.apply(this, args);
      };
    });
    const files = { 'a.yaml': note('A', 'First.'), 'b.yaml': note('B', 'Second.') };
    await folder('cleared-full', files, lang, page, async () => {
      await choose(page, 'a.yaml');
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'CLEARED-WORDS');
      await clearDrafts(page);
      await page.evaluate(() => localStorage.setItem('full', '1'));
      await choose(page, 'b.yaml');
      await expect(page.locator('#confirm-copy')).toBeVisible();
    });
  });

  test(`cleared site data makes leaving ask again (${lang})`, async ({ page }) => {
    await folder('wiped', { 'a.yaml': note('A', 'First.') }, lang, page, async () => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'WIPED-WORDS');
      const inner = await framed(page);
      expect([await asks(page), await asks(inner)]).toEqual([false, false]);
      // Cleared and asked in one turn, before anything can be written again.
      const asked = await inner.evaluate(
        () =>
          new Promise<boolean[]>((resolve) => {
            const open = indexedDB.open('ak-render-documents');
            open.onsuccess = () => {
              const cleared = open.result.transaction('drafts', 'readwrite');
              cleared.objectStore('drafts').clear();
              cleared.oncomplete = () => {
                localStorage.clear();
                resolve(
                  [window, window.parent].map((scope) => {
                    const event = new Event('beforeunload', { cancelable: true });
                    scope.dispatchEvent(event);
                    return event.defaultPrevented;
                  }),
                );
              };
            };
          }),
      );
      expect(asked).toEqual([true, true]);
    });
  });

  test(`losing only the note of a stored draft asks no longer than a check (${lang})`, async ({
    page,
  }) => {
    await folder('unnoted', { 'a.yaml': note('A', 'First.') }, lang, page, async () => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'NOTED-WORDS');
      const inner = await framed(page);
      expect([await asks(page), await asks(inner)]).toEqual([false, false]);
      const removed = await inner.evaluate(() => {
        const notes = Object.keys(localStorage).filter((key) =>
          key.startsWith('ak-render:draft-held:'),
        );
        for (const key of notes) localStorage.removeItem(key);
        return notes.length;
      });
      expect(removed).toBeGreaterThanOrEqual(1);
      await expect
        .poll(async () => [await asks(page), await asks(inner)], { timeout: 10_000 })
        .toEqual([false, false]);
    });
  });

  test(`a draft cleared under a page in front is stored again (${lang})`, async ({ page }) => {
    await folder('restored', { 'a.yaml': note('A', 'First.') }, lang, page, async () => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'KEPT-WORDS');
      await clearDrafts(page);
      await expect.poll(() => holding(page, 'KEPT-WORDS')).toHaveLength(1);
      await reloadAsked(page);
      await expect(card(page)).toBeVisible();
    });
  });

  test(`a draft taken along by an identical file names where it was typed (${lang})`, async ({
    page,
  }) => {
    const text = note('Weekly', 'Start.');
    const files = { 'alice.yaml': text, 'bob.yaml': text };
    await folder('along', files, lang, page, async ({ root, restart }) => {
      await choose(page, 'alice.yaml');
      await expect(page.locator('#path')).toHaveText('alice.yaml');
      await type(page, 'ALICE-WORDS');
      await page.goto('about:blank');
      rmSync(join(root, 'alice.yaml'));
      await restart();
      await expect(page.locator('#path')).toHaveText('bob.yaml');
      await expect(card(page)).toContainText(
        lang === 'en' ? 'when the file was alice.yaml' : 'còn tên là alice.yaml',
      );
    });
  });

  test(`leaving asks only for words that nothing holds yet (${lang})`, async ({ page }) => {
    await folder('leave', { 'a.yaml': note('A', 'First.') }, lang, page, async () => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
      expect(await asks(page)).toBe(false);
      expect(await asks(await framed(page))).toBe(false);
      await page.keyboard.press('End');
      await page.keyboard.type(' PENDING-WORDS');
      // Before the pause that writes the draft, in either window.
      expect(await asks(page)).toBe(true);
      expect(await asks(await framed(page))).toBe(true);
      expect(await reloadAsked(page)).toBe(true);

      await expect(page.locator('#path')).toHaveText('a.yaml');
      await card(page)
        .getByRole('button', { name: /^(Restore|Khôi phục)/ })
        .click();
      await type(page, 'STORED-WORDS');
      expect(await asks(page)).toBe(false);
      expect(await asks(await framed(page))).toBe(false);
      expect(await reloadAsked(page)).toBe(false);
    });
  });

  test(`leaving asks when the browser keeps no drafts (${lang})`, async ({ page }) => {
    await page.addInitScript(() => {
      IDBFactory.prototype.open = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
    });
    await folder('leave-blocked', { 'a.yaml': note('A', 'First.') }, lang, page, async () => {
      await expect(page.locator('#path')).toHaveText('a.yaml');
      await type(page, 'UNKEPT-WORDS');
      expect(await asks(page)).toBe(true);
      expect(await asks(await framed(page))).toBe(true);
      expect(await reloadAsked(page)).toBe(true);
    });
  });

  test(`words typed on a replaced export copy are offered by its name (${lang})`, async ({
    page,
  }) => {
    await folder('retired', { 'a.yaml': note('A', 'First.') }, lang, page, async ({ root }) => {
      const store = createFileDocumentStore({ root });
      const actor = { kind: 'person' } as const;
      await store.writeExport('copy.yaml', parse(note('Copy', 'Exported.')), actor, false);
      await choose(page, 'copy.yaml');
      await expect(page.locator('#path')).toHaveText('copy.yaml');
      await type(page, 'COPY-WORDS');
      const before = await holding(page, 'COPY-WORDS');
      expect(before).toHaveLength(1);
      await page.goto('about:blank');
      rmSync(join(root, 'copy.yaml'));
      // Seen without its file, so what stands there next is somebody else's.
      await store.list();
      writeFileSync(join(root, 'copy.yaml'), note('Other', 'Somebody else.'));
      await page.goBack();
      await choose(page, 'copy.yaml');
      await expect(card(page)).toHaveAttribute('data-relation', 'retired');
      await expect(card(page)).toContainText('copy.yaml');
      await expect(body(page)).not.toContainText('COPY-WORDS');
      await expect(card(page).getByRole('button', { name: /^(Restore|Khôi phục)/ })).toHaveCount(0);
      expect(await holding(page, 'COPY-WORDS')).toEqual(before);

      const download = page.waitForEvent('download');
      await card(page)
        .getByRole('button', { name: /^(Download|Tải)/ })
        .click();
      expect(readFileSync(await (await download).path(), 'utf8')).toContain('COPY-WORDS');
      expect(await holding(page, 'COPY-WORDS')).toEqual(before);

      await card(page)
        .getByRole('button', { name: /^(Save as a new file|Lưu thành tệp mới)/ })
        .click();
      await expect
        .poll(() => readdirSync(root).filter((name) => name.startsWith('copy-copy')))
        .toHaveLength(1);
      expect(readFileSync(join(root, 'copy-copy.yaml'), 'utf8')).toContain('COPY-WORDS');
      expect(readFileSync(join(root, 'copy.yaml'), 'utf8')).not.toContain('COPY-WORDS');
    });
  });

  test(`a replaced copy's words can be discarded, and an export applies none (${lang})`, async ({
    page,
  }) => {
    await folder('rewritten', { 'a.yaml': note('A', 'First.') }, lang, page, async ({ root }) => {
      const store = createFileDocumentStore({ root });
      const actor = { kind: 'person' } as const;
      await store.writeExport('copy.yaml', parse(note('Copy', 'Exported.')), actor, false);
      await choose(page, 'copy.yaml');
      await expect(page.locator('#path')).toHaveText('copy.yaml');
      await type(page, 'COPY-WORDS');
      await page.goto('about:blank');
      // Written again over the same history: offered, never applied.
      rmSync(join(root, 'copy.yaml'));
      await store.writeExport('copy.yaml', parse(note('Copy', 'Exported again.')), actor, false);
      await page.goBack();
      await choose(page, 'copy.yaml');
      await expect(body(page)).toContainText('Exported again.');
      await expect(card(page)).toHaveAttribute('data-relation', 'stale');
      await expect(body(page)).not.toContainText('COPY-WORDS');
      await page.goto('about:blank');
      // Now replaced by another document altogether.
      rmSync(join(root, 'copy.yaml'));
      const made = await store.create({
        path: 'copy.yaml',
        actor,
        spec: parse(note('Mine', 'New.')),
      });
      expect(made.ok).toBe(true);
      await page.goBack();
      await choose(page, 'copy.yaml');
      await expect(card(page)).toHaveAttribute('data-relation', 'retired');
      await expect(body(page)).not.toContainText('COPY-WORDS');
      const discard = card(page).getByRole('button', { name: /^(Discard|Bỏ)/ });
      await discard.click();
      await discard.click();
      await expect.poll(() => holding(page, 'COPY-WORDS')).toEqual([]);
    });
  });

  test(`a stored draft is promised, after its write is waited for (${lang})`, async ({ page }) => {
    const files = { 'a.yaml': note('A', 'First.'), 'b.yaml': note('B', 'Second.') };
    await folder('stored', files, lang, page, async () => {
      await choose(page, 'a.yaml');
      await expect(page.locator('#write')).toBeFocused();
      await page.locator('#write').click();
      await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
      await page.keyboard.press('End');
      // Left at once, before the pause that writes a draft.
      await page.keyboard.type(' QUICK-WORDS');
      await choose(page, 'b.yaml');
      await expect(page.locator('#confirm-text')).toHaveText(t.kept);
      await expect(page.locator('#confirm-copy')).toBeHidden();
      expect(await holding(page, 'QUICK-WORDS')).toHaveLength(1);
    });
  });

  for (const storage of ['blocked', 'quota'] as const) {
    test(`words ${storage} storage cannot keep are not thrown away unasked (${lang})`, async ({
      page,
    }) => {
      await page.addInitScript((kind) => {
        if (location.protocol !== 'http:') return;
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key: string, value: string) {
          if (key.startsWith('ak-render:journal:'))
            throw new DOMException('no', 'QuotaExceededError');
          set.call(this, key, value);
        };
        if (kind === 'blocked') {
          IDBFactory.prototype.open = () => {
            throw new DOMException('no', 'SecurityError');
          };
        } else {
          IDBObjectStore.prototype.put = () => {
            throw new DOMException('full', 'QuotaExceededError');
          };
        }
      }, storage);
      const files = { 'a.yaml': note('A', 'First.'), 'b.yaml': note('B', 'Second.') };
      await folder(`lost-${storage}`, files, lang, page, async ({ root }) => {
        const dialog = page.locator('#confirm-dialog');
        const cancel = dialog.locator('button[value="no"]');
        const words = editor(page).locator('.ak-ed-doc');
        const kept = async () => {
          await cancel.click();
          await expect(page.locator('#path')).toHaveText('a.yaml');
          await expect(words).toContainText('PRECIOUS');
        };
        await choose(page, 'a.yaml');
        await expect(page.locator('#write')).toBeFocused();
        writeFileSync(join(root, 'a.yaml'), note('A', 'Again.'));
        // Nothing is unsaved yet, so reloading asks nothing.
        await page.locator('#reload').click();
        await expect(body(page)).toContainText('Again.');
        await expect(page.locator('#write')).toBeFocused();
        await page.locator('#write').click();
        await type(page, 'PRECIOUS');

        await choose(page, 'b.yaml');
        await expect(page.locator('#confirm-text')).toContainText(t.lost);
        const saved = page.waitForEvent('download');
        await page.locator('#confirm-copy').click();
        const copy = await saved;
        expect(copy.suggestedFilename()).toBe('a-unsaved.json');
        expect(readFileSync(await copy.path(), 'utf8')).toContain('PRECIOUS');
        await expect(dialog).toBeVisible();
        await kept();

        await page.locator('#history-toggle').click();
        await page
          .locator('.rev')
          .last()
          .getByRole('button', { name: /^(Restore|Khôi phục)/ })
          .click();
        await expect(page.locator('#confirm-text')).toContainText(t.restoreLost);
        await expect(page.locator('#confirm-copy')).toBeVisible();
        await kept();
        expect(readFileSync(join(root, 'a.yaml'), 'utf8')).toContain('Again.');
        await page.locator('#history-toggle').click();

        writeFileSync(join(root, 'a.yaml'), note('A', 'Third.'));
        await page.locator('#reload').click();
        await expect(page.locator('#confirm-text')).toContainText(t.lost);
        // All three choices stay reachable on a phone.
        await page.setViewportSize({ width: 390, height: 740 });
        for (const button of await dialog.getByRole('button').all()) {
          const box = await button.boundingBox();
          expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
        }
        await page.setViewportSize({ width: 1280, height: 720 });
        await kept();
        await page.locator('#reload').click();
        await page.locator('#confirm-yes').click();
        await expect(body(page)).toContainText('Third.');

        await expect(page.locator('#write')).toBeFocused();
        await page.locator('#write').click();
        await type(page, 'PRECIOUS');
        await choose(page, 'b.yaml');
        await page.locator('#confirm-yes').click();
        await expect(page.locator('#path')).toHaveText('b.yaml');
      });
    });
  }

  test(`a file with no version is listed, edited and kept as written (${lang})`, async ({
    page,
  }) => {
    const bare = '# KEEP\nblocks:\n  - type: text\n    id: intro\n    text: Start.\n';
    await folder('unversioned', { 'bare.yaml': bare }, lang, page, async ({ root }) => {
      await expect(page.locator('.doc')).toContainText(t.unversioned);
      // No language of its own, so the editor speaks the app's.
      await expect(
        editor(page).getByRole('button', { name: lang === 'vi' ? 'Lưu' : 'Save', exact: true }),
      ).toBeVisible();
      await type(page, 'MORE');
      await editor(page)
        .getByRole('button', { name: /^(Save|Lưu)$/ })
        .click();
      await expect
        .poll(() => readFileSync(join(root, 'bare.yaml'), 'utf8'))
        .toBe(bare.replace('Start.', 'Start. MORE'));
    });
  });

  test(`a file still being checked is followed with the page left open (${lang})`, async ({
    page,
  }) => {
    const text = note('Kept', 'Words.');
    await folder('pending', { 'gone.yaml': text }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('gone.yaml');
      await expect(page.locator('#write')).toBeFocused();
      // Too large to be read on the spot.
      writeFileSync(join(root, 'big.yaml'), `${text}# ${'x'.repeat(70_000)}\n`);
      rmSync(join(root, 'gone.yaml'));
      await expect(page.locator('#path')).toHaveText('big.yaml', { timeout: 20_000 });
      await expect(page.locator('.doc')).toContainText('big.yaml');
    });
  });

  test(`with nothing open on a phone the list gets the height (${lang})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    const files = Object.fromEntries(
      Array.from({ length: 8 }, (_, n) => [`doc-${n}.yaml`, note(`D${n}`, 'Text.')]),
    );
    await folder('phone', files, lang, page, async () => {
      await expect(page.locator('.doc').first()).toBeVisible();
      const box = await page.locator('#docs').boundingBox();
      expect(box?.height).toBeGreaterThan(300);
    });
  });
}
