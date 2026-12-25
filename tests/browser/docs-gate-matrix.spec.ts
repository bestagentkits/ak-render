/**
 * Release-gate environment matrix for editable HTML: `file://` with no
 * network, refused storage, keyboard only, light and dark, reduced motion,
 * print and scripts off. Set `AK_DOCS_GATE_BROWSER` to run it in Firefox or
 * WebKit.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';
import {
  currentSpec,
  diskContent,
  downloaded,
  embeddedSpec,
  fakeFileSystem,
  offlineContext,
  placeCaretAtEnd,
  ready,
  setMode,
  topBlock,
  useGateEngine,
} from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-matrix');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const BEFORE = 'Số liệu đã được đối chiếu.';
const AFTER = `${BEFORE} Đã duyệt.`;

function spec() {
  return {
    version: 1,
    meta: { title: 'Ghi chú phát hành', locale: 'vi' },
    blocks: [
      { type: 'hero', title: 'Ghi chú phát hành' },
      { type: 'text', id: 'intro', text: BEFORE },
      { type: 'kpi', id: 'numbers', items: [{ label: 'Đơn hàng', value: '1.204' }] },
      { type: 'checklist', items: [{ text: 'Gửi bản nháp', done: false }] },
    ],
  };
}

let counter = 0;
function write(html = compileEditable(spec(), { editorCompiler: bundle }).html) {
  counter += 1;
  const name = `matrix-${counter}.html`;
  const path = join(workspace.dir(), name);
  writeFileSync(path, html, 'utf8');
  return { name, path, url: `file://${path}`, html };
}

async function open(browser: Browser, url: string, options = {}) {
  const session = await offlineContext(browser, options);
  const errors: string[] = [];
  session.page.on('pageerror', (error) => errors.push(error.message));
  await session.page.goto(url);
  await ready(session.page);
  return { ...session, errors };
}

async function append(target: Page, text = ' Đã duyệt.'): Promise<void> {
  await placeCaretAtEnd(target, 'intro');
  await target.keyboard.insertText(text);
}

test('file:// with the network off edits, saves and exports without a request', async ({
  browser,
}) => {
  const file = write();
  const session = await open(browser, file.url);
  const target = session.page;
  await session.context.setOffline(true);
  await target.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  });
  await append(target);
  await target.locator('.ak-ed-more').click();
  const menu = target.locator('#ak-ed-save-menu');
  const published = await downloaded(target, () =>
    menu.locator('.ak-ed-save-item > button').nth(2).click(),
  );
  const editable = await downloaded(target, () =>
    menu.locator('.ak-ed-save-item > button').nth(1).click(),
  );
  expect(published.html).toContain('Đã duyệt.');
  expect(topBlock(embeddedSpec(editable.html), 'intro').text).toBe(AFTER);
  expect(session.requests).toEqual([]);
  expect(session.errors).toEqual([]);
  await session.context.close();
});

test('refused storage says no draft is kept and still saves a copy', async ({ browser }) => {
  const file = write();
  const session = await offlineContext(browser);
  const target = session.page;
  const errors: string[] = [];
  target.on('pageerror', (error) => errors.push(error.message));
  await target.addInitScript(() => {
    for (const name of ['indexedDB', 'localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, {
        get() {
          throw new DOMException('blocked', 'SecurityError');
        },
      });
    }
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  });
  await target.goto(file.url);
  await ready(target);
  await append(target);
  const status = target.locator('.ak-ed-status');
  await expect(status).toHaveAttribute('data-state', 'warning');
  await expect(status).toContainText('không giữ bản nháp', { ignoreCase: true });
  await target.locator('.ak-ed-history-btn').click();
  const panel = target.locator('#ak-ed-history');
  await panel.locator('.ak-ed-snap-name').fill('Trong tab');
  await panel.locator('.ak-ed-snap-form button').click();
  await expect(panel.locator('.ak-ed-snap-name-label', { hasText: 'Trong tab' })).toHaveCount(1);
  await panel.locator('.ak-ed-panel-close').click();
  const copy = await downloaded(target, () => target.locator('.ak-ed-save').click());
  expect(topBlock(embeddedSpec(copy.html), 'intro').text).toBe(AFTER);
  expect(errors).toEqual([]);
  expect(session.requests).toEqual([]);
  await session.context.close();
});

/** Press Tab until `selector` has focus. */
async function tabTo(target: Page, selector: string): Promise<void> {
  for (let i = 0; i < 60; i += 1) {
    const focused = await target.evaluate(
      (css) => document.activeElement?.matches(css) === true,
      selector,
    );
    if (focused) return;
    await target.keyboard.press('Tab');
  }
  throw new Error(`keyboard never reached ${selector}`);
}

test('the keyboard alone edits, saves, opens history and exports', async ({ browser }) => {
  const file = write();
  const session = await open(browser, file.url);
  const target = session.page;
  await target.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  });
  await tabTo(target, '.ak-ed-bar [data-action="edit"]');
  await target.keyboard.press('Enter');
  await expect(target.locator('.ak-ed-doc')).toBeFocused();
  await target.keyboard.press('ControlOrMeta+End');
  await target.keyboard.press('Enter');
  await target.keyboard.press('Enter');
  await target.keyboard.insertText('Viết bằng bàn phím.');
  expect(JSON.stringify(await currentSpec(target))).toContain('Viết bằng bàn phím.');

  const copy = await downloaded(target, () => target.keyboard.press('ControlOrMeta+s'));
  expect(copy.html).toContain('Viết bằng bàn phím.');

  await tabTo(target, '.ak-ed-history-btn');
  await target.keyboard.press('Enter');
  await expect(target.locator('#ak-ed-history')).toBeFocused();
  await target.keyboard.press('Escape');
  await expect(target.locator('.ak-ed-history-btn')).toBeFocused();

  await tabTo(target, '.ak-ed-more');
  await target.keyboard.press('Enter');
  await expect(target.locator('#ak-ed-save-menu button').first()).toBeFocused();
  await tabTo(target, '#ak-ed-save-menu [aria-label$="trang công bố"]');
  const published = await downloaded(target, () => target.keyboard.press('Enter'));
  expect(published.name).toContain('-published.html');
  await target.keyboard.press('Escape');
  await expect(target.locator('#ak-ed-save-menu')).toBeHidden();
  await expect(target.locator('.ak-ed-more')).toBeFocused();
  expect(session.errors).toEqual([]);
  await session.context.close();
});

test('Escape pressed at once after opening Save and export closes it', async ({ browser }) => {
  const file = write();
  const session = await open(browser, file.url);
  const target = session.page;
  // One task for the click and the key: history has had no time to be read.
  await target.locator('.ak-ed-more').evaluate((more: HTMLElement) => {
    more.focus();
    more.click();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
  });
  await expect(target.locator('#ak-ed-save-menu')).toBeHidden();
  await expect(target.locator('.ak-ed-more')).toBeFocused();
  expect(session.errors).toEqual([]);
  await session.context.close();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme} scheme: the editor and its panels pass axe`, async ({ browser }) => {
    const file = write();
    const session = await open(browser, file.url, { colorScheme, reducedMotion: 'reduce' });
    const target = session.page;
    await append(target);
    const scan = async (label: string) => {
      const { violations } = await new AxeBuilder({ page: target }).include('.ak-ed-bar').analyze();
      const found = violations.map((violation) => `${label}: ${violation.id}`);
      expect(found).toEqual([]);
    };
    await scan('toolbar');
    const editor = await new AxeBuilder({ page: target }).include('.ak-ed-host').analyze();
    expect(editor.violations.map((violation) => violation.id)).toEqual([]);
    for (const [button, panel] of [
      ['.ak-ed-history-btn', '#ak-ed-history'],
      ['.ak-ed-more', '#ak-ed-save-menu'],
    ] as const) {
      await target.locator(button).click();
      await expect(target.locator(panel)).toBeVisible();
      const result = await new AxeBuilder({ page: target }).include(panel).analyze();
      expect(result.violations.map((violation) => `${panel}: ${violation.id}`)).toEqual([]);
      await target.keyboard.press('Escape');
    }
    await session.context.close();
  });
}

test('light and dark give the editor different surfaces', async ({ browser }) => {
  const file = write();
  const background: string[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    const session = await open(browser, file.url, { colorScheme });
    await setMode(session.page, 'edit');
    background.push(
      await session.page.evaluate(() => getComputedStyle(document.body).backgroundColor),
    );
    await session.context.close();
  }
  expect(background[0]).not.toBe(background[1]);
});

test('reduced motion leaves no animation or transition running in the editor', async ({
  browser,
}) => {
  const file = write();
  const session = await open(browser, file.url, { reducedMotion: 'reduce' });
  const target = session.page;
  await append(target);
  await target.locator('.ak-ed-history-btn').click();
  const moving = await target.evaluate(() => {
    const seconds = (value: string) => Math.max(...value.split(',').map(Number.parseFloat));
    return [...document.querySelectorAll('[class*="ak-ed-"]')]
      .filter((node) => {
        const style = getComputedStyle(node);
        return (
          seconds(style.transitionDuration) > 0.01 ||
          (style.animationName !== 'none' && seconds(style.animationDuration) > 0.01)
        );
      })
      .map((node) => node.className);
  });
  expect(moving).toEqual([]);
  await session.context.close();
});

test('history and block settings share a corner and never cover each other', async ({
  browser,
}) => {
  const file = write();
  const session = await open(browser, file.url);
  const target = session.page;
  await setMode(target, 'edit');
  const inspector = target.locator('#ak-ed-inspector');
  const history = target.locator('#ak-ed-history');
  const settings = target.locator('.ak-ed-widget[data-type="kpi"] .ak-ed-widget-edit');
  await settings.click();
  await expect(inspector).toBeVisible();
  await target.locator('.ak-ed-history-btn').click();
  await expect(history).toBeVisible();
  await expect(inspector).toBeHidden();
  await history.locator('.ak-ed-snap-name').fill('Một');
  await history.locator('.ak-ed-snap-form button').click({ timeout: 5000 });
  await target.evaluate(() =>
    (window as unknown as { akEditor: { inspect: (id: string) => boolean } }).akEditor.inspect(
      'numbers',
    ),
  );
  await expect(inspector).toBeVisible();
  await expect(history).toBeHidden();
  await session.context.close();
});

test('a save straight after typing keeps the last keystrokes', async ({ browser }) => {
  const file = write();
  const session = await offlineContext(browser);
  const target = session.page;
  await fakeFileSystem(target, { [file.name]: file.html });
  await target.goto(file.url);
  await ready(target);
  await append(target);
  // No pause: the spec is rebuilt on a short timer while typing.
  await target.keyboard.type(' Xong.');
  await target.keyboard.press('Control+s');
  await expect(target.locator('.ak-ed-status')).toContainText(file.name, { timeout: 20_000 });
  expect(topBlock(embeddedSpec(await diskContent(target, file.name)), 'intro').text).toBe(
    `${AFTER} Xong.`,
  );
  await session.context.close();
});

test('print gives the compiled page, and the saved content once a save has passed it', async ({
  browser,
}) => {
  const file = write();
  const session = await offlineContext(browser);
  const target = session.page;
  await fakeFileSystem(target, { [file.name]: file.html });
  await target.goto(file.url);
  await ready(target);
  const main = target.locator('#ak-main-content');
  const host = target.locator('.ak-ed-host');

  await append(target);
  await target.emulateMedia({ media: 'print' });
  // Unsaved work is not in the file, so print still gives the file's page.
  await expect(main).toBeVisible();
  await expect(main).not.toContainText('Đã duyệt.');
  await expect(host).toBeHidden();
  await expect(target.locator('.ak-ed-bar')).toBeHidden();

  await target.emulateMedia({ media: 'screen' });
  await target.locator('.ak-ed-save').click();
  await expect(target.locator('.ak-ed-status')).toContainText(file.name, { timeout: 20_000 });
  expect(topBlock(embeddedSpec(await diskContent(target, file.name)), 'intro').text).toBe(AFTER);
  for (const mode of ['edit', 'read'] as const) {
    await setMode(target, mode);
    await target.emulateMedia({ media: 'print' });
    await expect(main).toBeHidden();
    await expect(host).toContainText('Đã duyệt.');
    await expect(target.locator('.ak-ed-bar')).toBeHidden();
    await expect(target.locator('.ak-ed-widget-head')).toBeHidden();
    await target.emulateMedia({ media: 'screen' });
  }
  // Read mode after a save shows what the file holds, read-only.
  await expect(host).toBeVisible();
  await expect(host).toContainText('Đã duyệt.');
  await expect(target.locator('.ak-ed-doc')).toHaveAttribute('contenteditable', 'false');
  await session.context.close();
});

test('scripts off: the original and the saved file both read completely', async ({ browser }) => {
  const original = write();
  const changed = spec();
  (changed.blocks[1] as { text: string }).text = AFTER;
  const saved = write(compileEditable(changed, { editorCompiler: bundle }).html);
  for (const [file, text] of [
    [original, BEFORE],
    [saved, AFTER],
  ] as const) {
    const session = await offlineContext(browser, { javaScriptEnabled: false });
    await session.page.goto(file.url);
    const main = session.page.locator('#ak-main-content');
    await expect(main).toBeVisible();
    await expect(main).toContainText(text);
    await expect(main).toContainText('1.204');
    await expect(session.page.locator('.ak-ed-bar')).toHaveCount(0);
    expect(session.requests).toEqual([]);
    await session.context.close();
  }
});
