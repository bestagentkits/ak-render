/**
 * A block command acts on the block the toolbar names, or on nothing. The
 * browser can move the text selection on its own after a click on a block, so
 * these checks move it the same way and press the buttons.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';
import {
  currentSpec,
  offlineContext,
  ready,
  setMode,
  topBlock,
  useGateEngine,
} from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-commands');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const ORDER = ['hero', 'intro', 'numbers', 'middle', 'closing'];

function spec(locale: 'en' | 'vi') {
  return {
    version: 1,
    meta: { title: 'Release notes', locale },
    blocks: [
      { type: 'hero', id: 'hero', title: 'Release notes' },
      { type: 'text', id: 'intro', text: 'First paragraph.' },
      { type: 'stats', id: 'numbers', title: 'Numbers', items: [{ label: 'Users', value: '12' }] },
      { type: 'text', id: 'middle', text: 'Middle paragraph.' },
      { type: 'text', id: 'closing', text: 'Closing paragraph.' },
    ],
  };
}

let counter = 0;
async function open(
  browser: Browser,
  locale: 'en' | 'vi' = 'en',
  options: Parameters<typeof offlineContext>[1] = {},
) {
  counter += 1;
  const path = join(workspace.dir(), `commands-${counter}.html`);
  writeFileSync(path, compileEditable(spec(locale), { editorCompiler: bundle }).html, 'utf8');
  const session = await offlineContext(browser, options);
  await session.page.goto(`file://${path}`);
  await ready(session.page);
  await setMode(session.page, 'edit');
  return session;
}

const block = (target: Page, id: string) => target.locator(`.ak-ed-doc [data-block-id="${id}"]`);
const tool = (target: Page, action: string) =>
  target.locator(`.ak-ed-format [data-action="${action}"]`);
const status = (target: Page) => target.locator('.ak-ed-status');

async function order(target: Page): Promise<string[]> {
  const current = (await currentSpec(target)) as { blocks: { id: string }[] };
  return current.blocks.map((entry) => entry.id);
}

/** Put the DOM selection in another block, the way the browser does unasked. */
async function strayTo(target: Page, id: string): Promise<void> {
  await target.evaluate(async (blockId) => {
    // Later than any click: nothing the user did explains this change.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const found = document.querySelector(`.ak-ed-doc [data-block-id="${blockId}"]`) as Element;
    const text = document.createTreeWalker(found, NodeFilter.SHOW_TEXT).nextNode() as Text;
    getSelection()?.collapse(text, 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }, id);
}

/** Move the editor's own selection, so it disagrees with what the toolbar names. */
async function selectElsewhere(target: Page, text: string): Promise<void> {
  await target.evaluate((needle) => {
    const { editor } = document.querySelector('.ak-ed-doc') as unknown as {
      editor: {
        state: { doc: { descendants: (walk: (node: Node, pos: number) => void) => void } };
        commands: { setTextSelection: (pos: number) => void };
      };
    };
    type Node = { isTextblock: boolean; textContent: string };
    let at = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === needle) at = pos + 1;
    });
    editor.commands.setTextSelection(at);
  }, text);
}

const COMMANDS = [
  { action: 'remove', expected: ['hero', 'intro', 'middle', 'closing'] },
  { action: 'up', expected: ['hero', 'numbers', 'intro', 'middle', 'closing'] },
  { action: 'down', expected: ['hero', 'intro', 'middle', 'numbers', 'closing'] },
] as const;

for (const { action, expected } of COMMANDS) {
  test(`${action} acts on the named block after the browser moves the selection`, async ({
    browser,
  }) => {
    const { context, page } = await open(browser);
    await block(page, 'numbers').click();
    await expect(tool(page, action)).toHaveAttribute('data-target', 'numbers');
    await strayTo(page, 'hero');
    await expect(tool(page, action)).toHaveAttribute('data-target', 'numbers');
    await tool(page, action).click();
    expect(await order(page)).toEqual(expected);
    await context.close();
  });
}

test('clicking the selected block again still holds it against a late selection move', async ({
  browser,
}) => {
  const { context, page } = await open(browser);
  await block(page, 'numbers').click();
  // Past the double-click window, so this is a second single click.
  await page.waitForTimeout(600);
  await block(page, 'numbers').click();
  await strayTo(page, 'hero');
  await tool(page, 'remove').click();
  expect(await order(page)).toEqual(['hero', 'intro', 'middle', 'closing']);
  await expect(status(page)).not.toContainText('Nothing changed');
  await context.close();
});

test('duplicate copies the named block after the browser moves the selection', async ({
  browser,
}) => {
  const { context, page } = await open(browser);
  await block(page, 'numbers').click();
  await strayTo(page, 'closing');
  await tool(page, 'duplicate').click();
  const current = (await currentSpec(page)) as { blocks: { type: string }[] };
  expect(current.blocks.map((entry) => entry.type)).toEqual([
    'hero',
    'text',
    'stats',
    'stats',
    'text',
    'text',
  ]);
  await context.close();
});

for (const locale of ['en', 'vi'] as const) {
  const words =
    locale === 'en'
      ? { name: 'Stats', said: /Nothing changed: the selection was no longer in/u }
      : { name: '', said: /Chưa thay đổi gì: vùng chọn không còn ở/u };
  test(`a command refuses when a script moved the selection away, ${locale}`, async ({
    browser,
  }) => {
    const { context, page } = await open(browser, locale);
    for (const { action, expected } of COMMANDS) {
      await block(page, 'numbers').click();
      await expect(tool(page, action)).toHaveAttribute('data-target', 'numbers');
      await selectElsewhere(page, 'First paragraph.');
      await tool(page, action).click();
      expect(await order(page), action).toEqual(ORDER);
      await expect(status(page)).toContainText(words.said);
      await expect(status(page)).toContainText(words.name);
      // The named block is selected again, so the second press does the work.
      await tool(page, action).click();
      expect(await order(page), action).toEqual(expected);
      await page.locator('.ak-ed-format [data-action="undo"]').click();
      expect(await order(page), action).toEqual(ORDER);
    }
    await context.close();
  });
}

test('delete works by mouse, touch, keyboard and shortcut, and undo brings the block back', async ({
  browser,
}) => {
  const gone = ['hero', 'intro', 'middle', 'closing'];
  const ways: [string, Parameters<typeof open>[2], (page: Page) => Promise<void>][] = [
    [
      'mouse',
      {},
      async (page) => {
        await block(page, 'numbers').click();
        await strayTo(page, 'hero');
        await tool(page, 'remove').click();
      },
    ],
    [
      'touch',
      { hasTouch: true, viewport: { width: 768, height: 900 } },
      async (page) => {
        await block(page, 'numbers').tap();
        await strayTo(page, 'hero');
        await tool(page, 'remove').tap();
      },
    ],
    [
      'keyboard on the button',
      {},
      async (page) => {
        await block(page, 'numbers').click();
        await strayTo(page, 'hero');
        await tool(page, 'remove').focus();
        await page.keyboard.press('Enter');
      },
    ],
    [
      'shortcut',
      {},
      async (page) => {
        await block(page, 'numbers').click();
        await strayTo(page, 'hero');
        await page.keyboard.press('ControlOrMeta+Shift+Backspace');
      },
    ],
  ];
  for (const [way, options, act] of ways) {
    const { context, page } = await open(browser, 'en', options);
    await act(page);
    expect(await order(page), way).toEqual(gone);
    await page.locator('.ak-ed-format [data-action="undo"]').click();
    expect(await order(page), `${way}, undone`).toEqual(ORDER);
    await context.close();
  }
});

test('a command says so when the named block is gone', async ({ browser }) => {
  const { context, page } = await open(browser);
  await block(page, 'numbers').click();
  await tool(page, 'duplicate').dispatchEvent('pointerdown');
  // Something else removes the block between the press and the click.
  await page.locator('.ak-ed-doc').evaluate((element) => {
    (
      element as unknown as { editor: { commands: { deleteBlock: () => void } } }
    ).editor.commands.deleteBlock();
  });
  await tool(page, 'duplicate').dispatchEvent('click');
  expect(await order(page)).toEqual(['hero', 'intro', 'middle', 'closing']);
  await expect(status(page)).toContainText('that block is no longer there');
  await context.close();
});

test('the shortcuts and Enter refuse on a block the toolbar does not name', async ({ browser }) => {
  const { context, page } = await open(browser);
  for (const key of ['Alt+ArrowUp', 'ControlOrMeta+Shift+d', 'ControlOrMeta+Shift+Backspace']) {
    await block(page, 'numbers').click();
    await selectElsewhere(page, 'Middle paragraph.');
    await page.keyboard.press(key);
    expect(await order(page), key).toEqual(ORDER);
    await expect(status(page)).toContainText('Nothing changed');
  }
  await context.close();
});

test('settings open the block whose button was pressed, and the name follows the keys', async ({
  browser,
}) => {
  const { context, page } = await open(browser);
  await block(page, 'intro').click();
  await block(page, 'numbers').getByRole('button', { name: /Edit/u }).click();
  await page.locator('#ak-ed-inspector').getByLabel('Title').fill('Changed');
  await page.locator('#ak-ed-inspector').getByLabel('Title').press('Tab');
  expect(topBlock(await currentSpec(page), 'numbers').title).toBe('Changed');
  await page.keyboard.press('Escape');
  await block(page, 'closing').click();
  await expect(tool(page, 'remove')).toHaveAttribute('data-target', 'closing');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowUp');
  await expect(tool(page, 'remove')).toHaveAttribute('data-target', 'middle');
  await tool(page, 'remove').click();
  expect(await order(page)).toEqual(['hero', 'intro', 'numbers', 'closing']);
  expect(topBlock(await currentSpec(page), 'numbers').title).toBe('Changed');
  await context.close();
});
