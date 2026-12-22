/**
 * What the Studio does when the files change under it: renames, restarts,
 * failed opens, and narrow screens.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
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

async function folder(
  name: string,
  files: Record<string, string>,
  lang: string,
  page: Page,
  task: (context: {
    root: string;
    studio: () => DocsStudio;
    restart: () => Promise<void>;
  }) => Promise<void>,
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
      restart: async () => {
        const { port } = studio;
        await page.goto('about:blank');
        await studio.close();
        studio = await startDocsStudio({ root, editorCompiler: bundle, port });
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
  },
  vi: {
    renamed: 'q3.yaml đã được đổi tên bên ngoài Studio. Tên mới là q4.yaml.',
    moved: 'Không còn thấy gone.yaml. Có thể tệp giờ là big.yaml.',
    open: 'Mở big.yaml',
    failed: /./,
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

  test(`a draft is offered to the same content moved elsewhere (${lang})`, async ({ page }) => {
    await folder('moved', { 'q3.yaml': note('Q3', 'Start.') }, lang, page, async ({ root }) => {
      await expect(page.locator('#path')).toHaveText('q3.yaml');
      await type(page, 'MOVED-WORDS');
      await page.goto('about:blank');
      mkdirSync(join(root, 'sub'));
      renameSync(join(root, 'q3.yaml'), join(root, 'sub/q4.yaml'));
      await page.goBack();
      await choose(page, 'sub/q4.yaml');
      await expect(page.locator('#path')).toHaveText('sub/q4.yaml');
      await editor(page)
        .getByRole('button', { name: /^(Restore|Khôi phục)/ })
        .click();
      await expect(editor(page).locator('.ak-ed-doc')).toContainText('MOVED-WORDS');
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
      // Too large to be read on the spot, and edited, so it is not followed.
      renameSync(join(root, 'gone.yaml'), join(root, 'big.yaml'));
      writeFileSync(join(root, 'big.yaml'), `${text}# ${'x'.repeat(70_000)}\n`);
      writeFileSync(join(root, 'twin.yaml'), text);
      writeFileSync(join(root, 'twin2.yaml'), text);
      rmSync(join(root, 'twin.yaml'));
      rmSync(join(root, 'twin2.yaml'));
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
