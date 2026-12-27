import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, expect, type Locator, type Page, test } from '@playwright/test';
import { buildDeckEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { DECK_EDITOR_RUNTIME } from '../../src/deck/editor/deck-runtime.generated.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import type { DeckDocument } from '../../src/deck/types.js';
import { parseSpec } from '../../src/spec/parse.js';
import { browserWorkspace } from './browser-workspace.js';
import { editorDeck, PRIVATE } from './deck-editor-fixture.js';

const workspace = browserWorkspace('deck-editor');
let bundle: string;
let counter = 0;

// Trace recording injects a script into every frame, and the editor's slide frames are
// sandboxed without scripts, so each one would log an error the file itself never causes.
test.use({ trace: 'off' });

test.beforeAll(async () => {
  bundle = await buildDeckEditorCompiler();
});

function editable(deck: DeckDocument | string = editorDeck()) {
  const { html } = compileDeck(deck, {
    editable: true,
    editorRuntime: DECK_EDITOR_RUNTIME,
    editorCompiler: bundle,
  });
  counter += 1;
  const dir = join(workspace.dir(), `deck-${counter}`);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'review.html');
  writeFileSync(path, html, 'utf8');
  return { html, dir, path, url: `file://${path}` };
}

/** A File System Access API double whose writes can be refused or cut short. */
async function fakeFileSystem(page: Page, files: Record<string, string> = {}): Promise<void> {
  await page.addInitScript((initial) => {
    const state = {
      files: { ...initial } as Record<string, string>,
      permission: 'granted',
      failWrite: '',
      failClose: '',
    };
    (window as unknown as { fakeFs: typeof state }).fakeFs = state;
    const handle = (name: string) => ({
      kind: 'file',
      name,
      queryPermission: async () => state.permission,
      requestPermission: async () => state.permission,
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
            if (state.failClose !== '') throw new DOMException('cut', state.failClose);
            state.files[name] = buffer;
          },
          abort: async () => {},
        };
      },
    });
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (options: {
      suggestedName: string;
    }) => handle(options.suggestedName);
  }, files);
}

type Editor = {
  spec: () => DeckDocument;
  state: () => { slideId: string; selection: string[]; dirty: boolean };
  history: () => { ready: boolean };
  flushDraft: () => Promise<unknown>;
};

const spec = (page: Page): Promise<DeckDocument> =>
  page.evaluate(() => (window as unknown as { akDeckEditor: Editor }).akDeckEditor.spec());
const state = (page: Page) =>
  page.evaluate(() => (window as unknown as { akDeckEditor: Editor }).akDeckEditor.state());
const fsFiles = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { fakeFs: { files: Record<string, string> } }).fakeFs.files,
  );
const setFs = (page: Page, change: Record<string, string>) =>
  page.evaluate((next) => {
    Object.assign((window as unknown as { fakeFs: object }).fakeFs, next);
  }, change);

async function open(page: Page, url: string): Promise<{ problems: string[]; requests: string[] }> {
  const problems: string[] = [];
  const requests: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('request', (request) => {
    if (!/^(file|data|blob|about):/u.test(request.url())) requests.push(request.url());
  });
  await page.goto(url);
  await page.waitForFunction(
    () => (window as unknown as { akDeckEditor?: Editor }).akDeckEditor?.history().ready === true,
  );
  return { problems, requests };
}

const slide = (page: Page, n: number) => page.locator('.ak-de-slide').nth(n);
const object = (page: Page, id: string) => page.locator(`.ak-de-obj[data-object="${id}"]`);
const status = (page: Page) => page.locator('.ak-de-head .ak-ed-status');
const tool = (page: Page, name: string) => page.locator(`[data-action="${name}"]`);
const frameOf = async (page: Page, id: string) =>
  (await spec(page)).slides.flatMap((s) => s.objects ?? []).find((o) => o.id === id)?.frame;

async function saveMenu(page: Page) {
  await page.getByRole('button', { name: 'More options' }).click();
  return page.getByRole('dialog', { name: 'Save and export' });
}

async function downloaded(page: Page, run: () => Promise<unknown>) {
  const [file] = await Promise.all([page.waitForEvent('download'), run()]);
  return {
    name: file.suggestedFilename(),
    html: readFileSync((await file.path()) as string, 'utf8'),
  };
}

const outsideCompiler = (html: string): string =>
  html.replace(/<script type="text\/plain" id="ak-edit-compiler">[\s\S]*?<\/script>/u, '');

async function reader(browser: Browser, url: string) {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(url);
  return { context, page };
}

test.describe('standalone deck editor', () => {
  test('opens from disk with no request and no console error', async ({ page }) => {
    const file = editable();
    const { problems, requests } = await open(page, file.url);
    await expect(page.locator('.ak-de-slide')).toHaveCount(4);
    await expect(slide(page, 2)).toContainText('Hidden');
    await expect(object(page, 'title')).toBeVisible();
    await expect(page.getByLabel('Speaker notes')).toHaveValue(PRIVATE.notes);
    await expect(status(page)).toHaveText('No unsaved changes');
    // The canvas draws the slide with the deck's own styles under the file's CSP.
    const drawn = page.frameLocator('.ak-de-canvas iframe');
    await expect(drawn.getByText('Where we are')).toBeVisible();
    expect(await drawn.locator('.ak-frame').evaluate((n) => getComputedStyle(n).position)).not.toBe(
      'static',
    );
    expect(problems).toEqual([]);
    expect(requests).toEqual([]);
  });

  test('reads as the audience deck without script', async ({ browser }) => {
    const file = editable();
    const { context, page } = await reader(browser, file.url);
    await expect(page.getByText('Where we are').first()).toBeVisible();
    await expect(page.locator('.ak-de')).toHaveCount(0);
    const shown = await page.locator('body').innerText();
    for (const secret of Object.values(PRIVATE)) expect(shown).not.toContain(secret);
    await context.close();
  });

  test('a hidden object never covers the handle of a visible one', async ({ page }) => {
    const deck = editorDeck();
    const ghost = deck.slides[0]?.objects?.find((o) => o.id === 'ghost');
    // With no frame of its own it lies over the body.
    if (ghost !== undefined) delete ghost.frame;
    await open(page, editable(deck).url);
    await object(page, 'body').click({ timeout: 5000 });
    await expect(object(page, 'body')).toHaveAttribute('aria-pressed', 'true');
  });

  test('Escape pressed at once after opening Save and export closes it', async ({ page }) => {
    await open(page, editable().url);
    const more = page.getByRole('button', { name: 'More options' });
    // One task for the click and the key: history has had no time to be read.
    await more.evaluate((button: HTMLElement) => {
      button.focus();
      button.click();
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    await expect(page.getByRole('dialog', { name: 'Save and export' })).toBeHidden();
    await expect(more).toBeFocused();
  });

  test('paper gets the audience deck as it is now, in the language of the deck', async ({
    page,
  }) => {
    const deck = editorDeck();
    deck.meta.lang = 'vi';
    await open(page, editable(deck).url);
    await expect(page.getByLabel('Ghi chú người nói')).toBeVisible();
    await object(page, 'body').dblclick();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' on paper');
    await page.keyboard.press('Escape');
    await page.evaluate(() => dispatchEvent(new Event('beforeprint')));
    await page.emulateMedia({ media: 'print' });
    await expect(page.locator('.ak-de')).toBeHidden();
    const paper = await page.locator('.ak-doc').innerText();
    expect(paper).toContain('on paper');
    for (const secret of Object.values(PRIVATE)) expect(paper).not.toContain(secret);
  });

  test('keyboard selection, move, copy, paste, undo and redo', async ({ page }) => {
    await open(page, editable().url);
    await object(page, 'body').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await object(page, 'body').click();
    await expect(object(page, 'body')).toHaveAttribute('aria-pressed', 'true');
    const before = (await spec(page)).slides[0]?.objects?.length ?? 0;
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    const moved = await frameOf(page, 'body');
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(status(page)).toContainText('Pasted 1 item');
    await expect.poll(async () => (await spec(page)).slides[0]?.objects?.length).toBe(before + 1);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await spec(page)).slides[0]?.objects?.length).toBe(before);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(async () => (await spec(page)).slides[0]?.objects?.length).toBe(before + 1);
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await spec(page)).slides[0]?.objects?.length).toBe(before);
    expect(await frameOf(page, 'body')).toEqual(moved);
    expect(moved).toBeDefined();

    // A slide is chosen, copied and pasted from the slide list.
    await slide(page, 1).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(page.locator('.ak-de-slide')).toHaveCount(5);
  });

  for (const [lang, lock, refusal] of [
    ['en', 'Content', 'Not changed'],
    ['vi', 'Nội dung', 'Không thay đổi'],
  ] as const) {
    test(`refuses to hide a protected slide and names the lock in ${lang}`, async ({ page }) => {
      const d = editorDeck();
      d.meta.lang = lang;
      await open(page, editable(d).url);
      await tool(page, 'slide-hide').click();
      expect((await spec(page)).slides[0]?.hidden).toBeUndefined();
      await expect(tool(page, 'undo')).toBeDisabled();
      await expect(status(page)).toContainText(refusal);
      await expect(status(page)).toContainText(lock);
      await expect(status(page)).toContainText('Where we are');
      await expect(status(page)).not.toContainText('remove it from locks');
      await page.screenshot({ path: test.info().outputPath('lock.png') });
      await slide(page, 1).click();
      await expect(status(page)).not.toContainText(refusal);
    });
  }

  test('clearing or half typing a chart number restores the figure without an undo step', async ({
    page,
  }) => {
    await open(page, editable().url);
    await slide(page, 1).click();
    await object(page, 'chart').click();
    const jan = page.getByLabel('Imports, Jan');
    for (const text of ['', '1e']) {
      await jan.fill('');
      if (text) await page.keyboard.type(text);
      await jan.press('Tab');
      await expect(jan).toHaveValue('120');
      await expect(status(page)).toContainText('Not changed');
      await expect(tool(page, 'undo')).toBeDisabled();
      expect((await state(page)).dirty).toBe(false);
    }
    await jan.fill('0');
    await jan.press('Tab');
    await expect(status(page)).not.toContainText('Not changed');
    await expect(tool(page, 'undo')).toBeEnabled();
    await tool(page, 'undo').click();
    await expect(jan).toHaveValue('120');
    await expect(tool(page, 'undo')).toBeDisabled();
  });

  test('locks hold against typing, pasting over and restoring', async ({ page }) => {
    await open(page, editable().url);
    await object(page, 'title').dblclick();
    await expect(page.locator('.ak-de-text')).toHaveCount(0);
    await expect(status(page)).toContainText('Locked');

    // A snapshot from before a lock cannot undo what the lock now keeps.
    await page.getByRole('button', { name: 'History' }).click();
    const panel = page.locator('#ak-ed-history');
    await panel.locator('.ak-ed-snap-name').fill('Before the edit');
    await panel.locator('.ak-ed-snap-form button[type="submit"]').click();
    await expect(
      panel.locator('.ak-ed-snap-name-label', { hasText: 'Before the edit' }),
    ).toBeVisible();
    await panel.getByRole('button', { name: 'Close' }).click();
    await object(page, 'body').click();
    await page.keyboard.press('Escape');
    await object(page, 'body').dblclick();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' soon');
    await page.keyboard.press('Escape');
    await object(page, 'body').click();
    await page.locator('[data-lock="content"]').check();
    await page.getByRole('button', { name: 'History' }).click();
    const row = panel.locator('.ak-ed-snap', { hasText: 'Before the edit' });
    await row.getByRole('button', { name: 'Compare' }).click();
    await expect(panel.locator('.ak-ed-diff-row').first()).toBeVisible();
    await row.getByRole('button', { name: 'Restore', exact: true }).first().click();
    await row.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
    await expect(panel).toContainText('override a lock');
    expect(JSON.stringify((await spec(page)).slides[0])).toContain('soon');

    // With the lock off the same snapshot comes back.
    await panel.getByRole('button', { name: 'Close' }).click();
    await object(page, 'body').click();
    await page.locator('[data-lock="content"]').uncheck();
    await page.getByRole('button', { name: 'History' }).click();
    await row.getByRole('button', { name: 'Restore', exact: true }).first().click();
    await row.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
    await expect
      .poll(async () => JSON.stringify((await spec(page)).slides[0]))
      .not.toContain('soon');
  });

  test('slides, groups, chart data, notes and pictures are edited in place', async ({ page }) => {
    const file = editable();
    await open(page, file.url);
    await page.getByLabel('Speaker notes').fill('Say thank you');
    await slide(page, 1).click();
    await object(page, 'chart').click();
    const january = page.getByLabel('Imports, Jan');
    await expect(january).toHaveValue('120');
    await january.fill('140');
    await january.press('Tab');
    await expect
      .poll(async () => JSON.stringify((await spec(page)).slides[1]))
      .toContain('[140,180,260]');

    await tool(page, 'slide-duplicate').click();
    await expect(page.locator('.ak-de-slide')).toHaveCount(5);
    await tool(page, 'slide-up').click();
    await tool(page, 'slide-hide').click();
    await expect.poll(async () => (await spec(page)).slides[1]?.hidden).toBe(true);
    await tool(page, 'slide-remove').click();
    await expect(page.locator('.ak-de-slide')).toHaveCount(4);

    await slide(page, 3).click();
    await object(page, 'mark').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      tool(page, 'replace-image').click(),
    ]);
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    await chooser.setFiles({ name: 'new.png', mimeType: 'image/png', buffer: png });
    await expect
      .poll(async () => Object.keys((await spec(page)).assets ?? {}))
      .not.toContain('dot');

    await object(page, 'mark').click();
    await object(page, 'close-title').click({ modifiers: ['Shift'] });
    await tool(page, 'group').click();
    await expect.poll(async () => (await spec(page)).slides[3]?.groups?.length).toBe(1);
    await tool(page, 'ungroup').click();
    await expect.poll(async () => (await spec(page)).slides[3]?.groups?.length ?? 0).toBe(0);
    await tool(page, 'add-table').click();
    await tool(page, 'add-shape').click();
    await expect.poll(async () => (await spec(page)).slides[3]?.objects?.length).toBe(5);
    expect((await spec(page)).slides[0]?.notes).toBe('Say thank you');
  });

  test('Save, Save As, exports and reopening keep every change and publish nothing private', async ({
    page,
    browser,
  }) => {
    const file = editable();
    await fakeFileSystem(page, { 'review.html': file.html });
    await open(page, file.url);
    await page.getByLabel('Speaker notes').fill(`${PRIVATE.notes} kept`);
    await expect(status(page)).toContainText(/Draft|Unsaved/);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
    const saved = (await fsFiles(page))['review.html'] as string;
    expect((await state(page)).dirty).toBe(false);

    // The saved file reopens offline, from disk, as it was saved.
    writeFileSync(file.path, saved, 'utf8');
    const again = await page.context().newPage();
    const { problems, requests } = await open(again, file.url);
    await expect(again.getByLabel('Speaker notes')).toHaveValue(`${PRIVATE.notes} kept`);
    expect(problems).toEqual([]);
    expect(requests).toEqual([]);

    const menu = await saveMenu(again);
    const published = await downloaded(again, () =>
      menu.getByRole('button', { name: 'Download: Export published deck' }).click(),
    );
    for (const secret of [...Object.values(PRIVATE), 'ak-edit-', 'akRenderCompiler', '"locks"']) {
      expect(published.html).not.toContain(secret);
    }
    await again.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    const out = join(file.dir, 'published.html');
    writeFileSync(out, published.html, 'utf8');
    const { context, page: plain } = await reader(browser, `file://${out}`);
    await expect(plain.getByText('Where we are').first()).toBeVisible();
    await context.close();

    // A downloaded editable copy does not make the open file saved.
    await again.getByLabel('Speaker notes').fill('changed after publish');
    const menu2 = await saveMenu(again);
    const copy = await downloaded(again, () =>
      menu2.getByRole('button', { name: 'Download: Export editable deck' }).click(),
    );
    expect(outsideCompiler(copy.html)).toContain('changed after publish');
    expect((await state(again)).dirty).toBe(true);
    await expect(status(again)).not.toContainText('Saved to');

    const source = await downloaded(again, () => tool(again, 'download').click());
    expect(source.name).toBe('quarterly-review.deck.json');
    expect(JSON.parse(source.html).kind).toBe('deck');
  });

  test('Save As writes a new deck and leaves the opened file alone', async ({ page }) => {
    const file = editable();
    await fakeFileSystem(page, {});
    await open(page, file.url);
    await page.getByLabel('Speaker notes').fill('only in the copy');
    const menu = await saveMenu(page);
    await menu.getByRole('button', { name: 'Save as a new deck' }).click();
    await expect(status(page)).toContainText('This tab still edits the original', {
      timeout: 20000,
    });
    expect((await state(page)).dirty).toBe(true);
    const written = Object.values(await fsFiles(page));
    expect(written).toHaveLength(1);
    expect(outsideCompiler(written[0] as string)).toContain('only in the copy');
    const id = (html: string) => /id="ak-edit-document">([^<]*)</u.exec(html)?.[1];
    expect(id(written[0] as string)).not.toBe(id(file.html));
    expect(readFileSync(file.path, 'utf8')).toBe(file.html);
  });

  test('dragging moves and resizes an object, and reorders slides', async ({ page }) => {
    await open(page, editable().url);
    await object(page, 'body').click();
    const box = await object(page, 'body').boundingBox();
    if (box === null) throw new Error('no handle');
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + 70, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => (await frameOf(page, 'body'))?.x).toBeGreaterThan(80);
    const before = await frameOf(page, 'body');
    const grip = await object(page, 'body').locator('.ak-de-grip').boundingBox();
    if (grip === null) throw new Error('no grip');
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x - 80, grip.y - 60, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(async () => (await frameOf(page, 'body'))?.w ?? 0)
      .toBeLessThan(before?.w ?? 1120);
    await slide(page, 3).dragTo(slide(page, 0));
    await expect.poll(async () => (await spec(page)).slides[0]?.id).toBe('close');
  });

  test('a refused or interrupted write is never reported as saved', async ({ page }) => {
    const file = editable();
    await fakeFileSystem(page, { 'review.html': file.html });
    await open(page, file.url);
    await page.getByLabel('Speaker notes').fill('must survive');
    for (const failure of [{ failWrite: 'NotAllowedError' }, { failClose: 'AbortError' }]) {
      await setFs(page, { failWrite: '', failClose: '', ...failure });
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(status(page)).not.toContainText('Saved to');
      await expect(status(page)).toContainText(/No permission|could not|cancelled|failed|not /i);
      expect((await state(page)).dirty).toBe(true);
      expect((await fsFiles(page))['review.html']).toBe(file.html);
    }
  });

  test('an unsaved draft is offered again; denied storage is said and warns', async ({
    page,
    browser,
  }) => {
    const file = editable();
    await open(page, file.url);
    await page.getByLabel('Speaker notes').fill('typed and not saved');
    await page.evaluate(() =>
      (window as unknown as { akDeckEditor: Editor }).akDeckEditor.flushDraft(),
    );
    await page.reload();
    await expect(page.locator('.ak-ed-recover')).toBeVisible();
    await expect(page.getByLabel('Speaker notes')).toHaveValue(PRIVATE.notes);
    await page.locator('.ak-ed-recover .ak-ed-btn--primary').click();
    await expect(page.getByLabel('Speaker notes')).toHaveValue('typed and not saved');

    const context = await browser.newContext();
    const denied = await context.newPage();
    await denied.addInitScript(() => {
      Object.defineProperty(window, 'indexedDB', {
        get() {
          throw new DOMException('denied', 'SecurityError');
        },
      });
    });
    await open(denied, file.url);
    await denied.getByLabel('Speaker notes').fill('nowhere to keep this');
    await expect(status(denied)).toHaveAttribute('data-state', 'warning');
    let asked = false;
    denied.on('dialog', async (dialog) => {
      asked = dialog.type() === 'beforeunload';
      await dialog.dismiss();
    });
    await denied.close({ runBeforeUnload: true });
    await expect.poll(() => asked).toBe(true);
    await context.close();
  });

  for (const name of ['keynote-en', 'keynote-vi']) {
    test(`${name} opens, saves, reopens and publishes what the command line writes`, async ({
      page,
    }) => {
      const text = readFileSync(`fixtures/decks/${name}.yaml`, 'utf8');
      const file = editable(text);
      await fakeFileSystem(page, { 'review.html': file.html });
      const first = await open(page, file.url);
      await expect(page.locator('.ak-de')).toBeVisible();
      await tool(page, 'save').click();
      // Said in the deck's language; both name the file.
      await expect(status(page)).toContainText('review.html', { timeout: 20000 });
      writeFileSync(file.path, (await fsFiles(page))['review.html'] as string, 'utf8');
      const again = await page.context().newPage();
      const second = await open(again, file.url);
      // Worded in the deck's language, so found by place: publishing is last.
      await tool(again, 'more').click();
      const published = await downloaded(again, () =>
        again.locator('.ak-ed-save-item').last().getByRole('button').click(),
      );
      expect(published.html === compileDeck(text).html).toBe(true);
      expect([...first.problems, ...second.problems]).toEqual([]);
    });
  }

  test('a pasted widget saves a file that opens and can be edited', async ({ page }) => {
    const file = editable();
    await fakeFileSystem(page, { 'review.html': file.html });
    await open(page, file.url);
    await slide(page, 3).click();
    await object(page, 'aside').click();
    await page.keyboard.press('ControlOrMeta+c');
    await page.keyboard.press('ControlOrMeta+v');
    await expect(status(page)).toContainText('Pasted 1 item');
    await tool(page, 'save').click();
    await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
    writeFileSync(file.path, (await fsFiles(page))['review.html'] as string, 'utf8');
    const again = await page.context().newPage();
    const { problems } = await open(again, file.url);
    await slide(again, 3).click();
    await expect(again.locator('.ak-de-obj:not([hidden])')).toHaveCount(4);
    expect(problems).toEqual([]);
  });

  test('a deck the file cannot draw by itself says why it cannot be edited', async ({ page }) => {
    const file = editable();
    const broken = file.html.replace('"type":"callout"', '"type":"no-such-block"');
    writeFileSync(file.path, broken, 'utf8');
    await page.goto(file.url);
    await expect(page.locator('.ak-de-missing')).toContainText('no-such-block');
    await expect(page.getByText('Where we are').first()).toBeVisible();
  });

  for (const how of ['click', 'shortcut'] as const) {
    test(`Save by ${how} keeps what is still being typed in a field`, async ({ page }) => {
      const file = editable();
      await fakeFileSystem(page, { 'review.html': file.html });
      await open(page, file.url);
      const save = () =>
        how === 'click' ? tool(page, 'save').click() : page.keyboard.press('ControlOrMeta+s');
      await page.getByLabel('Section').click();
      await page.keyboard.type('Opening');
      await save();
      await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
      expect((await fsFiles(page))['review.html']).toContain('"section":"Opening"');

      await object(page, 'body').click();
      await page.getByLabel('Text size').click();
      await page.keyboard.type('30');
      await save();
      await expect
        .poll(async () => (await fsFiles(page))['review.html'])
        .toContain('"fontSize":30');
      expect((await state(page)).dirty).toBe(false);

      // A value the deck refuses is said, not lost behind "Saved".
      await object(page, 'body').click();
      await page.getByLabel('Text size').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('2');
      await save();
      await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
      await expect(status(page)).toContainText('Not changed:');
    });
  }

  test('a value still in a field reaches download, undo, the draft and the leave warning', async ({
    page,
  }) => {
    const file = editable();
    await open(page, file.url);
    const type = async (text: string) => {
      await page.getByLabel('Section').click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
    };
    const section = async () => (await spec(page)).slides[0]?.section;

    await type('one');
    await tool(page, 'undo').click();
    await expect.poll(section).toBeUndefined();

    await type('two');
    const source = await downloaded(page, () => tool(page, 'download').click());
    expect(source.html).toContain('"section": "two"');

    await type('three');
    const menu = await saveMenu(page);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect.poll(section).toBe('three');

    // A click elsewhere in the editor redraws the field away.
    await type('four');
    await object(page, 'body').click();
    await expect.poll(section).toBe('four');
    await object(page, 'body').press('Escape');

    await type('five');
    await page.evaluate(() =>
      (window as unknown as { akDeckEditor: Editor }).akDeckEditor.flushDraft(),
    );
    await page.reload();
    await page.locator('.ak-ed-recover .ak-ed-btn--primary').click();
    await expect(page.getByLabel('Section')).toHaveValue('five');

    await type('six');
    let asked = false;
    page.on('dialog', async (dialog) => {
      asked = dialog.type() === 'beforeunload';
      await dialog.dismiss();
    });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => asked).toBe(true);
  });

  test('Ctrl+S while typing on a slide saves the typed words', async ({ page }) => {
    const file = editable();
    await fakeFileSystem(page, { 'review.html': file.html });
    await open(page, file.url);
    await object(page, 'body').dblclick();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' today');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
    expect((await fsFiles(page))['review.html']).toContain('Two launches ahead today');
    // The words are still being edited.
    await expect(page.locator('.ak-de-text')).toBeVisible();
  });

  test('a draft never undoes a lock set since the file was opened', async ({ page }) => {
    const file = editable();
    await open(page, file.url);
    const flush = () =>
      page.evaluate(() =>
        (window as unknown as { akDeckEditor: Editor }).akDeckEditor.flushDraft(),
      );
    await object(page, 'body').dblclick();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' draft words');
    await page.keyboard.press('Escape');
    await flush();
    await page.reload();
    const banner = page.locator('.ak-ed-recover');
    await expect(banner).toBeVisible();
    await object(page, 'body').click();
    await page.locator('[data-lock="content"]').check();
    await banner.locator('.ak-ed-btn--primary').click();
    await expect(banner.getByRole('alert')).toContainText('lock on “Text: Imports are up”');
    expect(JSON.stringify(await spec(page))).not.toContain('draft words');

    await page.locator('[data-lock="content"]').uncheck();
    await banner.locator('.ak-ed-btn--primary').click();
    await expect.poll(async () => JSON.stringify(await spec(page))).toContain('draft words');
  });

  test('a draft keeps the unlock its author made on the same file', async ({ page }) => {
    const file = editable();
    await open(page, file.url);
    await object(page, 'title').click();
    await page.locator('[data-lock="content"]').uncheck();
    await object(page, 'title').dblclick();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' unlocked');
    await page.keyboard.press('Escape');
    await page.evaluate(() =>
      (window as unknown as { akDeckEditor: Editor }).akDeckEditor.flushDraft(),
    );
    await page.reload();
    await page.locator('.ak-ed-recover .ak-ed-btn--primary').click();
    await expect.poll(async () => JSON.stringify(await spec(page))).toContain('unlocked');
  });

  test('the inspector shows the current text size and locks hold visibility', async ({ page }) => {
    await open(page, editable().url);
    await object(page, 'body').click();
    await expect(page.getByLabel('Text size')).toHaveAttribute('placeholder', /^\d+$/u);
    await expect(page.getByLabel('Hidden from the audience')).toBeEnabled();
    await object(page, 'title').click();
    await expect(page.getByLabel('Hidden from the audience')).toBeDisabled();
  });

  /** How far the stacked panels of a narrow window are scrolled. */
  const scrolled = (page: Page) => page.locator('.ak-de-body').evaluate((n) => n.scrollTop);

  /** Tab between neighbouring fields, from the middle of the window. */
  async function tab(page: Page) {
    await page.evaluate(() => document.activeElement?.scrollIntoView({ block: 'center' }));
    const before = await scrolled(page);
    await page.keyboard.press('Tab');
    expect(await scrolled(page)).toBe(before);
  }

  /** Press and release apart, as a person does: a redraw may run in between. */
  async function press(page: Page, target: Locator, stays = true) {
    await target.scrollIntoViewIfNeeded();
    const before = await scrolled(page);
    const box = await target.boundingBox();
    if (box === null) throw new Error('nothing to press');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(80);
    await page.mouse.up();
    if (stays) expect(await scrolled(page)).toBe(before);
  }

  const retype = async (page: Page, target: Locator, text: string) => {
    await target.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(text, { delay: 40 });
  };

  /** A new table with 120 and 450 in its first row, and the cells to type in. */
  async function table(page: Page) {
    await open(page, editable().url);
    await tool(page, 'add-table').click();
    const first = page.getByLabel('Row 1, Column 1');
    const second = page.getByLabel('Row 1, Column 2');
    await first.fill('120');
    await first.press('Tab');
    await second.fill('450');
    await second.press('Tab');
    const rows = async () => {
      const made = (await spec(page)).slides[0]?.objects?.find((o) => o.type === 'table');
      return (made as { rows?: unknown[][] } | undefined)?.rows;
    };
    await expect.poll(rows).toEqual([['120', '450']]);
    return { first, second, rows };
  }

  for (const [width, height] of [
    [1280, 720],
    [1024, 768],
    [768, 1024],
    [390, 844],
  ] as const) {
    test.describe(`${width} wide`, () => {
      test.use({ viewport: { width, height } });

      test('Tab from a changed table cell leaves the next one to type over', async ({ page }) => {
        const { first, rows } = await table(page);
        await retype(page, first, '55');
        // Past the remove button of the first column is the next cell's row.
        await tab(page);
        await page.keyboard.type('90', { delay: 40 });
        await page.keyboard.press('Tab');
        await expect.poll(rows).toEqual([['55', '90']]);
      });

      test('Tab from X to Y keeps what is typed in each', async ({ page }) => {
        await open(page, editable().url);
        // Another box covers it, so it is chosen from the keyboard.
        await object(page, 'ghost').press('Enter');
        await retype(page, page.getByLabel('X', { exact: true }), '100');
        await tab(page);
        await page.keyboard.type('200', { delay: 40 });
        await tab(page);
        await expect.poll(() => frameOf(page, 'ghost')).toMatchObject({ x: 100, y: 200 });

        // An emptied figure shows again what the object holds.
        const x = page.getByLabel('X', { exact: true });
        await x.fill('');
        await x.press('Tab');
        await expect(x).toHaveValue('100');
      });

      test('the first click after typing acts, and keeps what was typed', async ({ page }) => {
        const { first, rows } = await table(page);
        await retype(page, first, '55');
        await press(page, tool(page, 'add-row'));
        await expect.poll(rows).toEqual([
          ['55', '450'],
          ['', ''],
        ]);
        await retype(page, first, '66');
        await press(page, page.getByRole('button', { name: 'Remove Row 2' }));
        await expect.poll(rows).toEqual([['66', '450']]);

        // The new table covers it, so it is chosen from the keyboard.
        await object(page, 'body').press('Enter');
        const size = page.getByLabel('Text size');
        const body = async () =>
          (await spec(page)).slides[0]?.objects?.find((o) => o.id === 'body') as
            | { fontSize?: number; hidden?: boolean; locks?: string[] }
            | undefined;
        await retype(page, size, '30');
        await press(page, page.getByLabel('Hidden from the audience'));
        await expect.poll(body).toMatchObject({ fontSize: 30, hidden: true });
        await retype(page, size, '32');
        await press(page, page.locator('[data-lock="content"]'));
        await expect.poll(body).toMatchObject({ fontSize: 32, locks: ['content'] });
        await page.locator('[data-lock="content"]').uncheck();
        await retype(page, size, '34');
        // Editing on the slide brings the slide into view.
        await press(page, tool(page, 'edit-text'), false);
        await expect(page.locator('.ak-de-text')).toBeVisible();
        await expect.poll(body).toMatchObject({ fontSize: 34 });
      });

      test('typed notes stay where they are while the slide list follows', async ({ page }) => {
        await open(page, editable().url);
        const notes = page.getByLabel('Speaker notes');
        await notes.click();
        const before = await scrolled(page);
        await page.keyboard.type(' and then some', { delay: 60 });
        await expect
          .poll(async () => (await spec(page)).slides[0]?.notes)
          .toContain('and then some');
        await expect(status(page)).toHaveAttribute('data-draft', 'saved');
        expect(await scrolled(page)).toBe(before);
        await expect(notes).toBeInViewport();

        await slide(page, 0).focus();
        await page.keyboard.press('End');
        await expect(slide(page, 3)).toBeInViewport({ ratio: 1 });
        await page.keyboard.press('Home');
        await expect(slide(page, 0)).toBeInViewport({ ratio: 1 });
      });
    });
  }

  test('a button acts on the deck as it is, not as the panel was drawn', async ({ page }) => {
    const { first, rows } = await table(page);
    await retype(page, first, '55');
    // Activated with the value still unsent and no redraw in between.
    await tool(page, 'add-row').dispatchEvent('click');
    await expect.poll(rows).toEqual([
      ['55', '450'],
      ['', ''],
    ]);
  });

  test('a refused value is said once, and a half-typed figure is taken back', async ({ page }) => {
    const file = editable();
    await fakeFileSystem(page, { 'review.html': file.html });
    await open(page, file.url);
    await object(page, 'body').click();
    const size = page.getByLabel('Text size');
    await expect(size).toHaveAttribute('min', '12');

    await retype(page, size, '9');
    await tool(page, 'save').click();
    await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
    await expect(status(page)).toContainText('Not changed');
    await tool(page, 'save').click();
    await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
    await expect(status(page)).not.toContainText('Not changed');

    const typed = () => size.evaluate((n: HTMLInputElement) => [n.value, n.validity.badInput]);
    await retype(page, size, '1e');
    await page.keyboard.press('Tab');
    await expect(status(page)).toContainText('Not changed');
    await expect.poll(typed).toEqual(['', false]);

    await retype(page, size, '1e');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(status(page)).toContainText('Saved to review.html', { timeout: 20000 });
    await expect(status(page)).toContainText('Not changed');
    await expect.poll(typed).toEqual(['', false]);
    await slide(page, 1).click();
    await expect(status(page)).not.toContainText('Not changed');
    await expect(status(page)).toContainText('Saved to review.html');
  });

  for (const lang of ['en', 'vi']) {
    test(`no status is clipped at 768 wide in ${lang}`, async ({ page }) => {
      await page.setViewportSize({ width: 768, height: 1024 });
      const deck = parseSpec(
        readFileSync('fixtures/decks/handoff.yaml', 'utf8'),
      ) as unknown as DeckDocument;
      deck.meta.lang = lang;
      const file = editable(deck);
      await fakeFileSystem(page, { 'review.html': file.html });
      await open(page, file.url);
      const whole = async (step: string) => {
        if (process.env.AK_SHOTS !== undefined) {
          await page.screenshot({ path: join(process.env.AK_SHOTS, `status-${lang}-${step}.png`) });
          console.log(
            step,
            await status(page).evaluate((n) =>
              JSON.stringify([n.clientWidth, n.clientHeight, n.scrollWidth, n.scrollHeight]),
            ),
          );
        }
        const cut = await status(page).evaluate((node) => [
          node.scrollWidth - node.clientWidth,
          node.scrollHeight - node.clientHeight,
        ]);
        expect(cut, `${step}: ${await status(page).innerText()}`).toEqual([0, 0]);
      };
      await whole('opened');
      await page.locator('.ak-de-notes-input').fill('typed');
      await expect(status(page)).toHaveAttribute('data-draft', 'saved');
      await whole('draft');
      await tool(page, 'save').click();
      await expect(status(page)).toContainText('review.html', { timeout: 20000 });
      await whole('saved');
      await setFs(page, { permission: 'denied' });
      await page.locator('.ak-de-notes-input').fill('again');
      await tool(page, 'save').click();
      await expect.poll(async () => (await status(page).innerText()).length).toBeGreaterThan(60);
      await whole('refused');
    });
  }

  for (const [width, height] of [
    [1440, 900],
    [768, 1024],
    [375, 812],
  ] as const) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`fits ${width} wide in ${scheme}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: scheme });
        await open(page, editable().url);
        await object(page, 'body').click();
        const shots = process.env.AK_SHOTS;
        if (shots !== undefined) {
          await page.screenshot({ path: join(shots, `${width}-${scheme}.png`) });
        }
        const overflow = await page.evaluate(() => {
          const body = document.querySelector('.ak-de-body') as HTMLElement;
          return [
            document.documentElement.scrollWidth - innerWidth,
            body.scrollWidth - body.clientWidth,
          ];
        });
        expect(overflow).toEqual([0, 0]);
        for (const name of ['undo', 'save', 'more', 'history']) {
          await expect(tool(page, name)).toBeInViewport();
        }
      });
    }
  }
});
