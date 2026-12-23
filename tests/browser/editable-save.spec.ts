import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import type { JsonValue } from '../../src/json.js';
import { compile } from '../../src/render/render.js';
import { buildThemeCatalog } from '../../src/theme/theme-catalog.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('editable-save');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const SECRET = {
  comment: 'SENTINEL-YAML-COMMENT',
  deleted: 'SENTINEL-DELETED-BLOCK',
  dataset: 'SENTINEL-PRIVATE-DATASET',
  snapshot: 'SENTINEL-OLD-SNAPSHOT',
  asset: 'SENTINEL-OLD-ASSET',
  draft: 'SENTINEL-DRAFT-ONLY',
};

function yamlSpec(): string {
  return `# ${SECRET.comment}
version: 1
meta:
  title: Launch notes
  locale: en
datasets:
  internal:
    - note: ${SECRET.dataset}
blocks:
  - type: hero
    title: Launch notes
  - type: text
    id: intro
    text: The importer is ready.
  - type: text
    id: secret
    text: ${SECRET.deleted}
  - type: kpi
    id: numbers
    items:
      - label: Imports
        value: "1,204"
`;
}

let counter = 0;
function write(html: string, file = 'notes.html'): { url: string; path: string; dir: string } {
  counter += 1;
  const dir = join(workspace.dir(), `save-${counter}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, file);
  writeFileSync(path, html, 'utf8');
  return { url: `file://${path}`, path, dir };
}

function editablePage(spec: unknown = yamlSpec(), documentId?: string) {
  const html = compileEditable(spec, {
    editorCompiler: bundle,
    ...(documentId === undefined ? {} : { documentId }),
  }).html;
  return { ...write(html), html };
}

/** A File System Access API double: files by name, permission and cancel switches. */
async function fakeFileSystem(target: Page, files: Record<string, string> = {}): Promise<void> {
  await target.addInitScript((initial) => {
    const state = {
      files: { ...initial } as Record<string, string>,
      permission: 'granted',
      request: 'granted',
      cancel: false,
      picks: 0,
      failWrite: '',
    };
    (window as unknown as { fakeFs: typeof state }).fakeFs = state;
    const handle = (name: string) => ({
      kind: 'file',
      name,
      queryPermission: async () => state.permission,
      requestPermission: async () => {
        state.permission = state.request;
        return state.request;
      },
      getFile: async () => {
        const text = state.files[name] ?? '';
        return { size: text.length, text: async () => text };
      },
      createWritable: async () => {
        let buffer = '';
        return {
          write: async (data: string) => {
            if (state.failWrite !== '') throw new DOMException('no', state.failWrite);
            buffer += data;
          },
          close: async () => {
            state.files[name] = buffer;
          },
          abort: async () => {},
        };
      },
    });
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (options: {
      suggestedName: string;
    }) => {
      state.picks += 1;
      if (state.cancel) throw new DOMException('cancelled', 'AbortError');
      return handle(options.suggestedName);
    };
  }, files);
}

async function fs(target: Page) {
  return target.evaluate(
    () =>
      (window as unknown as { fakeFs: { files: Record<string, string>; picks: number } }).fakeFs,
  );
}

async function ready(target: Page): Promise<void> {
  await expect
    .poll(() =>
      target.evaluate(
        () =>
          (
            window as unknown as { akEditor?: { history: () => { ready: boolean } } }
          ).akEditor?.history().ready ?? false,
      ),
    )
    .toBe(true);
}

async function edit(target: Page, id: string, text: string): Promise<void> {
  const editButton = target.getByRole('button', { name: 'Edit', exact: true });
  if ((await editButton.getAttribute('aria-pressed')) !== 'true') await editButton.click();
  await target.locator(`.ak-ed-doc [data-block-id="${id}"]`).click();
  await target.keyboard.press('End');
  await target.keyboard.type(text);
}

async function removeBlock(target: Page, id: string): Promise<void> {
  await target.locator(`.ak-ed-doc [data-block-id="${id}"]`).click();
  await target.getByRole('button', { name: 'Delete block' }).click();
}

async function currentSpec(target: Page): Promise<JsonValue> {
  return target.evaluate(() =>
    (window as unknown as { akEditor: { spec: () => JsonValue } }).akEditor.spec(),
  );
}

/** The page without its inert compiler, whose source mentions every marker it can emit. */
function outsideCompiler(html: string): string {
  return html.replace(/<script type="text\/plain" id="ak-edit-compiler">[\s\S]*?<\/script>/u, '');
}

function documentIdOf(html: string): string {
  return JSON.parse(/id="ak-edit-document">([^<]*)</u.exec(html)?.[1] ?? '{}').id;
}

const status = (target: Page) => target.locator('.ak-ed-status');

async function openMenu(target: Page) {
  await target.getByRole('button', { name: 'More options' }).click();
  return target.getByRole('dialog', { name: 'Save and export' });
}

async function downloaded(
  target: Page,
  run: () => Promise<unknown>,
): Promise<{ name: string; html: string }> {
  const [file] = await Promise.all([target.waitForEvent('download'), run()]);
  return {
    name: file.suggestedFilename(),
    html: readFileSync((await file.path()) as string, 'utf8'),
  };
}

async function freshPage(browser: Browser, options: { javaScriptEnabled?: boolean } = {}) {
  const context = await browser.newContext(options);
  const requests: string[] = [];
  context.on('request', (request) => {
    if (!request.url().startsWith('file://')) requests.push(request.url());
  });
  return { context, page: await context.newPage(), requests };
}

test.describe('save and export', () => {
  test('editable output carries its compiler inert and stays nonce-only', () => {
    const { html } = editablePage();
    expect(html.includes('<script type="text/plain" id="ak-edit-compiler">')).toBe(true);
    expect(html.includes(SECRET.comment)).toBe(false);
    const csp = /Content-Security-Policy" content="([^"]+)"/u.exec(html)?.[1] ?? '';
    expect(csp).toContain('connect-src &#39;none&#39;');
    expect(csp).not.toContain('unsafe');
  });

  test('Save writes a fresh editable page to the confirmed file, then saves again without asking', async ({
    page: target,
  }) => {
    const original = editablePage();
    await fakeFileSystem(target, { 'notes.html': original.html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' Ship Friday.');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    const spec = await currentSpec(target);
    const first = (await fs(target)).files['notes.html'] as string;
    // Recompiled from the spec, byte for byte what the Node compiler writes.
    expect(first).toBe(
      compileEditable(spec, { editorCompiler: bundle, documentId: documentIdOf(original.html) })
        .html,
    );
    await expect(status(target)).not.toHaveText(/Unsaved/);
    await expect(target.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

    await edit(target, 'intro', ' Really.');
    await target.keyboard.press('ControlOrMeta+s');
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    const state = await fs(target);
    expect(state.picks).toBe(1);
    expect(state.files['notes.html']?.includes('Ship Friday. Really.')).toBe(true);
  });

  test('Save checks for external changes before overwriting', async ({ page: target }) => {
    const original = editablePage();
    await fakeFileSystem(target, { 'notes.html': original.html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' One.');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    // Someone else changes the file on disk.
    await target.evaluate(() => {
      (window as unknown as { fakeFs: { files: Record<string, string> } }).fakeFs.files[
        'notes.html'
      ] = '<!doctype html><p>edited elsewhere</p>';
    });
    await edit(target, 'intro', ' Two.');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    const menu = target.getByRole('dialog', { name: 'Save and export' });
    await expect(menu).toContainText('changed on disk');
    await menu.getByRole('button', { name: 'Cancel' }).click();
    await expect(status(target)).toHaveText(/Save cancelled; nothing was written/);
    expect((await fs(target)).files['notes.html']).toBe('<!doctype html><p>edited elsewhere</p>');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await menu.getByRole('button', { name: 'Overwrite' }).click();
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    expect((await fs(target)).files['notes.html']?.includes('One. Two.')).toBe(true);
  });

  test('a different file picked as the target asks before it is overwritten', async ({
    page: target,
  }) => {
    const original = editablePage();
    const other = editablePage(yamlSpec().replace('Launch notes', 'Another doc'), 'doc-another');
    await fakeFileSystem(target, { 'notes.html': other.html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' x');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(target.getByRole('dialog', { name: 'Save and export' })).toContainText(
      'or it is a different file',
    );
  });

  test('closing the overwrite question in any way cancels it and Save keeps working', async ({
    page: target,
  }) => {
    const original = editablePage();
    const other = editablePage(yamlSpec().replace('Launch notes', 'Another doc'), 'doc-another');
    await fakeFileSystem(target, { 'notes.html': other.html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' Kept.');
    const menu = target.getByRole('dialog', { name: 'Save and export' });
    const question = target.getByRole('alertdialog');
    const saveButton = target.getByRole('button', { name: 'Save', exact: true });

    // Escape.
    await saveButton.click();
    await expect(question).toBeVisible();
    await target.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(status(target)).toHaveText(/Save cancelled; nothing was written/);
    // The Close button.
    await saveButton.click();
    await expect(question).toBeVisible();
    await menu.getByRole('button', { name: 'Close' }).click();
    await expect(status(target)).toHaveText(/Save cancelled; nothing was written/);
    // A click outside the menu.
    await saveButton.click();
    await expect(question).toBeVisible();
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await expect(menu).toBeHidden();
    await expect(status(target)).toHaveText(/Save cancelled; nothing was written/);
    expect((await fs(target)).files['notes.html']).toBe(other.html);

    // Nothing is stuck: Export published downloads, and Save asks again and writes.
    const opened = await openMenu(target);
    const published = await downloaded(target, () =>
      opened.getByRole('button', { name: 'Download: Export published page' }).click(),
    );
    expect(published.name).toBe('notes-published.html');
    await target.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await saveButton.click();
    await question.getByRole('button', { name: 'Overwrite' }).click();
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    expect((await fs(target)).files['notes.html']?.includes('ready. Kept.')).toBe(true);
  });

  test('the overwrite question focuses Cancel, so Enter never overwrites', async ({
    page: target,
  }) => {
    const original = editablePage();
    const other = editablePage(yamlSpec().replace('Launch notes', 'Another doc'), 'doc-another');
    await fakeFileSystem(target, { 'notes.html': other.html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' x');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    const question = target.getByRole('alertdialog');
    await expect(question).toHaveAccessibleDescription(/changed on disk/);
    // Stays on Cancel after the menu finished opening.
    await target.waitForTimeout(200);
    await expect(question.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await target.keyboard.press('Enter');
    await expect(status(target)).toHaveText(/Save cancelled; nothing was written/);
    expect((await fs(target)).files['notes.html']).toBe(other.html);
  });

  test('a page compiled with a custom theme file saves and exports with that theme', async ({
    page: target,
  }) => {
    const themeDir = mkdtempSync(join(tmpdir(), 'ak-theme-'));
    const themeFile = join(themeDir, 'acme-brand.yaml');
    writeFileSync(
      themeFile,
      'name: acme-brand\nextends: editorial\ntokens:\n  color-accent: "#c2410c"\ndark:\n  color-accent: "#fb923c"\n',
      'utf8',
    );
    const themeCatalog = buildThemeCatalog({ cwd: themeDir, home: themeDir, files: [themeFile] });
    const spec = yamlSpec().replace('blocks:', 'theme:\n  preset: acme-brand\nblocks:');
    const html = compileEditable(spec, { editorCompiler: bundle, themeCatalog }).html;
    // The page carries the preset as typed data, never its path or raw CSS.
    const identity = JSON.parse(/id="ak-edit-document">([^<]*)</u.exec(html)?.[1] ?? '{}');
    expect(identity.themes).toEqual([
      expect.objectContaining({ name: 'acme-brand', extends: 'editorial' }),
    ]);
    expect(outsideCompiler(html).includes(themeDir)).toBe(false);
    const original = write(html);
    await fakeFileSystem(target, { 'notes.html': html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' Branded.');
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    const current = await currentSpec(target);
    expect((await fs(target)).files['notes.html']).toBe(
      compileEditable(current, {
        editorCompiler: bundle,
        themeCatalog,
        documentId: documentIdOf(html),
      }).html,
    );
    expect((await fs(target)).files['notes.html']?.includes('#c2410c')).toBe(true);
    await edit(target, 'intro', ' Again.');
    const menu = await openMenu(target);
    const published = await downloaded(target, () =>
      menu.getByRole('button', { name: 'Download: Export published page' }).click(),
    );
    expect(published.html).toBe(compile(await currentSpec(target), { themeCatalog }).html);
    expect(published.html.includes('#c2410c')).toBe(true);
  });

  test('cancel, denial and revoked access never lose the work', async ({ page: target }) => {
    const original = editablePage();
    await fakeFileSystem(target, { 'notes.html': original.html });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' Keep me.');

    await target.evaluate(() => {
      (window as unknown as { fakeFs: { cancel: boolean } }).fakeFs.cancel = true;
    });
    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(status(target)).toHaveText(/Save cancelled/);

    await target.evaluate(() => {
      const state = (
        window as unknown as { fakeFs: { cancel: boolean; permission: string; request: string } }
      ).fakeFs;
      state.cancel = false;
      state.permission = 'prompt';
      state.request = 'denied';
    });
    // Typed right before Save, so the debounced draft write lands after the
    // save outcome: the outcome must stay on screen when the draft status changes.
    await edit(target, 'intro', ' Still.');
    const denied = await downloaded(target, () =>
      target.getByRole('button', { name: 'Save', exact: true }).click(),
    );
    expect(denied.name).toBe('notes.html');
    expect(denied.html.includes('Keep me. Still.')).toBe(true);
    await expect(status(target)).toHaveAttribute('data-draft', 'saved');
    await expect(status(target)).toHaveText(
      /No permission to write the file, so notes\.html was downloaded/,
    );

    await target.evaluate(() => {
      const state = (window as unknown as { fakeFs: { permission: string; failWrite: string } })
        .fakeFs;
      state.permission = 'granted';
      state.failWrite = 'NotAllowedError';
    });
    const revoked = await downloaded(target, () =>
      target.getByRole('button', { name: 'Save', exact: true }).click(),
    );
    expect(revoked.html.includes('Keep me.')).toBe(true);
    await expect(status(target)).toHaveText(/downloaded to your downloads folder/);
  });

  test('without the file API, Save downloads an updated editable copy that works offline', async ({
    page: target,
    browser,
  }) => {
    const original = editablePage();
    await target.addInitScript(() => {
      delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    });
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' Downloaded.');
    const file = await downloaded(target, () =>
      target.getByRole('button', { name: 'Save', exact: true }).click(),
    );
    expect(file.name).toBe('notes.html');
    await expect(status(target)).toHaveText(
      /cannot write files directly, so notes\.html was downloaded/,
    );

    const copy = write(file.html, 'notes.html');
    const fresh = await freshPage(browser);
    await fresh.page.goto(copy.url);
    await ready(fresh.page);
    await expect(fresh.page.locator('#ak-main-content')).toContainText(
      'The importer is ready. Downloaded.',
    );
    expect(fresh.requests).toEqual([]);
    await fresh.context.close();
  });

  test('Save As writes an independent document that shares no drafts', async ({
    page: target,
    context,
  }) => {
    const original = editablePage();
    await fakeFileSystem(target, {});
    await target.goto(original.url);
    await ready(target);
    await edit(target, 'intro', ' Draft of the original.');
    await target.evaluate(() =>
      (
        window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
      ).akEditor.flushDraft(),
    );
    const menu = await openMenu(target);
    await menu.getByRole('button', { name: 'Save as a new document' }).click();
    await expect(status(target)).toHaveText(/Saved a new document as notes-copy\.html/, {
      timeout: 15000,
    });
    const copyHtml = (await fs(target)).files['notes-copy.html'] as string;
    expect(documentIdOf(copyHtml)).not.toBe(documentIdOf(original.html));

    // Opened in the same browser profile, the copy offers no draft of the original.
    const copy = write(copyHtml, 'notes-copy.html');
    const other = await context.newPage();
    await other.goto(copy.url);
    await ready(other);
    await expect(other.getByRole('region', { name: 'Unsaved draft found' })).toBeHidden();
    await expect(other.locator('#ak-main-content')).toContainText('Draft of the original.');
  });

  test('Export editable: history is off by default, opt-in warns, and restores with its media', async ({
    page: target,
    browser,
  }) => {
    const media = `data:text/plain;base64,${Buffer.from(`${SECRET.asset} `.repeat(12)).toString('base64')}`;
    const spec = {
      version: 1,
      meta: { title: 'Media notes', locale: 'en' },
      blocks: [
        { type: 'hero', title: 'Media notes' },
        { type: 'text', id: 'intro', text: 'Current text.' },
        { type: 'text', id: 'blob', text: media },
      ],
    };
    const original = editablePage(spec);
    await target.goto(original.url);
    await ready(target);
    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    await panel.getByRole('textbox', { name: 'Snapshot name' }).fill('With media');
    await panel.getByRole('button', { name: 'Save snapshot' }).click();
    await expect(panel.locator('.ak-ed-panel-message')).toHaveText(/saved in this browser/);
    await panel.getByRole('button', { name: 'Close' }).click();
    await target.getByRole('button', { name: 'Edit', exact: true }).click();
    await removeBlock(target, 'blob');

    let menu = await openMenu(target);
    const plain = await downloaded(target, () =>
      menu.getByRole('button', { name: 'Download: Export editable copy' }).click(),
    );
    expect(plain.name).toBe('notes-editable.html');
    expect(outsideCompiler(plain.html).includes('id="ak-edit-history"')).toBe(false);
    expect(plain.html.includes(media)).toBe(false);

    menu = target.getByRole('dialog', { name: 'Save and export' });
    const box = menu.getByRole('checkbox', { name: 'Include history (1 snapshot)' });
    await expect(menu.locator('.ak-ed-save-warning')).toBeHidden();
    await box.check();
    await expect(menu.locator('.ak-ed-save-warning')).toBeVisible();
    await expect(menu.locator('.ak-ed-save-warning')).toContainText(
      'Anyone who gets this file can read every snapshot',
    );
    const withHistory = await downloaded(target, () =>
      menu.getByRole('button', { name: 'Download: Export editable copy' }).click(),
    );
    expect(outsideCompiler(withHistory.html).includes('id="ak-edit-history"')).toBe(true);

    // A fresh profile, offline: the snapshot comes back with its own media.
    const copy = write(withHistory.html, 'notes-editable.html');
    const fresh = await freshPage(browser);
    await fresh.page.goto(copy.url);
    await ready(fresh.page);
    await expect(fresh.page.locator('.ak-ed-status')).toHaveText(/Added 1 snapshot/);
    await fresh.page.getByRole('button', { name: 'History' }).click();
    const entry = fresh.page.locator('.ak-ed-snap', { hasText: 'With media' });
    await entry.getByRole('button', { name: 'Restore' }).click();
    await entry.locator('.ak-ed-confirm').getByRole('button', { name: 'Restore' }).click();
    await expect.poll(async () => JSON.stringify(await currentSpec(fresh.page))).toContain(media);
    expect(fresh.requests).toEqual([]);
    await fresh.context.close();
  });

  test('Export published holds current public content only, deterministically', async ({
    page: target,
    browser,
  }) => {
    const original = editablePage();
    // The embedded source of the editable page still holds the deleted block.
    expect(original.html.includes(SECRET.deleted)).toBe(true);
    await target.goto(original.url);
    await ready(target);
    // An older snapshot with text that is later removed.
    await edit(target, 'intro', ` ${SECRET.snapshot}`);
    await target.getByRole('button', { name: 'History' }).click();
    const panel = target.getByRole('dialog', { name: 'History' });
    await panel.getByRole('textbox', { name: 'Snapshot name' }).fill('Old');
    await panel.getByRole('button', { name: 'Save snapshot' }).click();
    await expect(panel.locator('.ak-ed-panel-message')).toHaveText(/saved in this browser/);
    await panel.getByRole('button', { name: 'Close' }).click();
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.press('End');
    for (let index = 0; index <= SECRET.snapshot.length; index += 1)
      await target.keyboard.press('Backspace');
    await removeBlock(target, 'secret');
    await edit(target, 'intro', ' Public update.');
    await target.evaluate(() =>
      (
        window as unknown as { akEditor: { flushDraft: () => Promise<void> } }
      ).akEditor.flushDraft(),
    );

    const menu = await openMenu(target);
    const published = await downloaded(target, () =>
      menu.getByRole('button', { name: 'Download: Export published page' }).click(),
    );
    expect(published.name).toBe('notes-published.html');
    await expect(status(target)).toHaveText(/current content only, nothing uploaded/);
    const spec = await currentSpec(target);
    // Freshly compiled from the current spec: identical to the Node compiler's page.
    expect(published.html === compile(spec).html).toBe(true);
    const excerpt = /importer[^<]{0,80}/u.exec(published.html)?.[0];
    expect(excerpt).toBe('importer is ready. Public update.');
    for (const secret of Object.values(SECRET))
      expect(published.html.includes(secret), secret).toBe(false);
    for (const marker of [
      'ak-edit-source',
      'ak-edit-registry',
      'ak-edit-document',
      'ak-edit-history',
      'ak-edit-compiler',
      'akRenderCompiler',
      'Tiptap',
      'ak-ed-',
      documentIdOf(original.html),
      original.dir,
      'file://',
      'indexedDB',
    ]) {
      expect(published.html.includes(marker), marker).toBe(false);
    }

    const copy = write(published.html, 'notes-published.html');
    const noJs = await freshPage(browser, { javaScriptEnabled: false });
    await noJs.page.goto(copy.url);
    await expect(noJs.page.locator('#ak-main-content')).toContainText('Public update.');
    await expect(noJs.page.locator('.ak-ed-bar')).toHaveCount(0);
    await noJs.page.emulateMedia({ media: 'print' });
    await expect(noJs.page.locator('#ak-main-content')).toBeVisible();
    expect(noJs.requests).toEqual([]);
    await noJs.context.close();
  });

  test('an image added from the insert menu is saved and exported with the page', async ({
    page: target,
  }) => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const data = png.toString('base64');
    const original = editablePage();
    await fakeFileSystem(target, { 'notes.html': original.html });
    await target.goto(original.url);
    await ready(target);
    await target.getByRole('button', { name: 'Edit', exact: true }).click();
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    const chooser = target.waitForEvent('filechooser');
    await target.getByRole('button', { name: 'Insert' }).click();
    await target.getByRole('option', { name: 'Image' }).click();
    await (await chooser).setFiles({ name: 'chart.png', mimeType: 'image/png', buffer: png });
    const inspector = target.locator('#ak-ed-inspector');
    await inspector.getByLabel('Alt text').fill('Revenue chart');
    await inspector.getByLabel('Alt text').press('Tab');

    await target.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(status(target)).toHaveText(/Saved to notes\.html/, { timeout: 15000 });
    const spec = (await currentSpec(target)) as { assets?: Record<string, { data: string }> };
    expect(Object.values(spec.assets ?? {}).map((entry) => entry.data)).toEqual([data]);
    const saved = (await fs(target)).files['notes.html'] as string;
    expect(saved).toBe(
      compileEditable(spec, { editorCompiler: bundle, documentId: documentIdOf(original.html) })
        .html,
    );
    expect(saved.includes(data)).toBe(true);

    const menu = await openMenu(target);
    const editable = await downloaded(target, () =>
      menu.getByRole('button', { name: 'Download: Export editable copy' }).click(),
    );
    expect(editable.html.includes(data)).toBe(true);
    expect(editable.html.includes('id="ak-edit-registry"')).toBe(true);
    const published = await downloaded(target, () =>
      menu.getByRole('button', { name: 'Download: Export published page' }).click(),
    );
    expect(published.html === compile(spec).html).toBe(true);
    // Attribute escaping turns the base64 padding into `&#61;`.
    expect(published.html.includes(`data:image/png;base64,${data.replace(/=+$/u, '')}`)).toBe(true);
    for (const marker of ['ak-edit-', 'ak-ed-', 'chart.png', documentIdOf(original.html)])
      expect(published.html.includes(marker), marker).toBe(false);

    const copy = write(published.html, 'notes-published.html');
    const fresh = await target.context().newPage();
    await fresh.goto(copy.url);
    const shown = fresh.locator('img[alt="Revenue chart"]');
    await expect(shown).toBeVisible();
    // The image is decoded after the page has loaded.
    await expect
      .poll(() => shown.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBe(1);
    await fresh.close();
  });

  test('a page compiled without its compiler offers no Save and says why nothing breaks', async ({
    page: target,
  }) => {
    const plain = write(compile(yamlSpec(), { editable: true }).html);
    await target.goto(plain.url);
    await ready(target);
    await expect(target.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await expect(target.getByRole('button', { name: 'Download copy' })).toBeVisible();
  });
});
