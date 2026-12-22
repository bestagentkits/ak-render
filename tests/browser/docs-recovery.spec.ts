/**
 * What the Studio does when the files change under it: renames, restarts,
 * failed opens, and narrow screens.
 */

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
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

const editor = (page: Page) => page.frameLocator('#frame-host iframe');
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
    failed: /gone|went wrong/i,
    unsaved: 'Not saved: Studio is not running any more',
    unversioned: 'No version yet: add version: 1 and meta.title',
  },
  vi: {
    renamed: 'q3.yaml đã được đổi tên bên ngoài Studio. Tên mới là q4.yaml.',
    moved: 'Không còn thấy gone.yaml. Có thể tệp giờ là big.yaml.',
    open: 'Mở big.yaml',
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
