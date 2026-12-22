/**
 * One block is named: the toolbar says it, an outline shows it and the block
 * commands act on it, on the first press, however the user got there.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';
import { offlineContext, ready, setMode, useGateEngine } from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-target');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const SPEC = {
  version: 1,
  meta: { title: 'Release notes' },
  blocks: [
    { type: 'hero', id: 'hero', title: 'Release notes' },
    { type: 'text', id: 'intro', text: 'First paragraph.' },
    { type: 'stats', id: 'numbers', title: 'Numbers', items: [{ label: 'Users', value: '12' }] },
    { type: 'text', id: 'middle', text: 'Middle paragraph.' },
    { type: 'text', id: 'closing', text: 'Closing paragraph.' },
  ],
};

let counter = 0;
async function open(
  browser: Browser,
  options: Parameters<typeof offlineContext>[1] = {},
  spec: object = SPEC,
) {
  counter += 1;
  const path = join(workspace.dir(), `target-${counter}.html`);
  writeFileSync(path, compileEditable(spec, { editorCompiler: bundle }).html, 'utf8');
  const session = await offlineContext(browser, {
    viewport: { width: 1280, height: 1400 },
    ...options,
  });
  await session.page.goto(`file://${path}`);
  await ready(session.page);
  await setMode(session.page, 'edit');
  return session;
}

const block = (page: Page, id: string) => page.locator(`.ak-ed-doc [data-block-id="${id}"]`);
const tool = (page: Page, action: string) =>
  page.locator(`.ak-ed-format [data-action="${action}"]`);
const status = (page: Page) => page.locator('.ak-ed-status');
const panel = (page: Page) => page.locator('#ak-ed-inspector');
const editButton = (page: Page) => block(page, 'numbers').getByRole('button', { name: /Edit/u });

type State = {
  ids: string[];
  texts: string[];
  named: string;
  outlined: string[];
  cursor: string | null;
  node: boolean;
  from: number;
  to: number;
  starts: Record<string, [number, number]>;
  panelOpen: boolean;
  said: string;
};

function read(page: Page): Promise<State> {
  return page.evaluate(() => {
    type Node = { attrs: { blockId?: string }; textContent: string; nodeSize: number };
    const { editor } = document.querySelector('.ak-ed-doc') as unknown as {
      editor: {
        state: {
          doc: { forEach: (walk: (node: Node, pos: number) => void) => void };
          selection: { from: number; to: number; node?: Node };
        };
      };
    };
    const { doc, selection } = editor.state;
    const ids: string[] = [];
    const texts: string[] = [];
    const starts: Record<string, [number, number]> = {};
    let cursor: string | null = null;
    doc.forEach((node, pos) => {
      const id = node.attrs.blockId ?? '';
      ids.push(id);
      texts.push(node.textContent.trim());
      starts[id] = [pos, pos + node.nodeSize];
      if (selection.from >= pos && selection.from < pos + node.nodeSize) cursor = id;
    });
    const remove = document.querySelector<HTMLElement>('.ak-ed-format [data-action="remove"]');
    return {
      ids,
      texts,
      named: remove?.dataset.target ?? '',
      outlined: [...document.querySelectorAll<HTMLElement>('.ak-ed-doc .ak-ed-target')].map(
        (element) => element.dataset.blockId ?? '',
      ),
      cursor,
      node: selection.node !== undefined,
      from: selection.from,
      to: selection.to,
      starts,
      panelOpen: !(document.getElementById('ak-ed-inspector') as HTMLElement).hidden,
      said: document.querySelector('.ak-ed-status')?.textContent ?? '',
    };
  });
}

const COMMANDS: [string, (page: Page) => Promise<void>, 'remove' | 'up' | 'down' | 'duplicate'][] =
  [
    ['delete button', (page) => tool(page, 'remove').click(), 'remove'],
    ['up button', (page) => tool(page, 'up').click(), 'up'],
    ['down button', (page) => tool(page, 'down').click(), 'down'],
    ['duplicate button', (page) => tool(page, 'duplicate').click(), 'duplicate'],
    ['delete keys', (page) => page.keyboard.press('ControlOrMeta+Shift+Backspace'), 'remove'],
    ['up keys', (page) => page.keyboard.press('Alt+ArrowUp'), 'up'],
    ['down keys', (page) => page.keyboard.press('Alt+ArrowDown'), 'down'],
    ['duplicate keys', (page) => page.keyboard.press('ControlOrMeta+Shift+d'), 'duplicate'],
  ];

function after(list: string[], at: number, kind: 'remove' | 'up' | 'down' | 'duplicate') {
  const next = [...list];
  const [item] = next.splice(at, 1) as [string];
  if (kind === 'up') next.splice(at - 1, 0, item);
  if (kind === 'down') next.splice(at + 1, 0, item);
  if (kind === 'duplicate') next.splice(at, 0, item, item);
  return next;
}

for (const [where, steps] of [
  ['mid-text', 7],
  ['at the start', 0],
] as const) {
  test(`after Enter ${where} every command acts on the cursor's block at once`, async ({
    browser,
  }) => {
    for (const [way, act, kind] of COMMANDS) {
      const { context, page } = await open(browser);
      await block(page, 'middle').click();
      await page.keyboard.press('Home');
      for (let index = 0; index < steps; index += 1) await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      const before = await read(page);
      expect(before.named, way).toBe(before.cursor);
      expect(before.outlined, way).toEqual([before.cursor]);
      await act(page);
      const now = await read(page);
      const at = before.ids.indexOf(before.cursor as string);
      expect(now.texts, way).toEqual(after(before.texts, at, kind));
      expect(now.said, way).not.toContain('Nothing changed');
      await context.close();
    }
  });
}

async function drag(page: Page, from: [string, number, number], to: [string, number, number]) {
  const point = async ([id, x, y]: [string, number, number]) => {
    const box = await block(page, id).boundingBox();
    if (box === null) throw new Error(`no box for ${id}`);
    return { x: box.x + x, y: y < 0 ? box.y + box.height + y : box.y + y };
  };
  const start = await point(from);
  const end = await point(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

test('a drag across blocks never deletes a block outside the selection', async ({ browser }) => {
  for (const [way, from, to] of [
    ['upwards into the block above', ['middle', 60, 10], ['numbers', 20, -3]],
    ['downwards into the block below', ['intro', 30, 10], ['middle', 90, 10]],
  ] as [string, [string, number, number], [string, number, number]][]) {
    const { context, page } = await open(browser);
    await drag(page, from, to);
    await page.waitForTimeout(150);
    const before = await read(page);
    expect(before.outlined, way).toEqual([before.named]);
    const [start, end] = before.starts[before.named] as [number, number];
    expect(start < before.to && end > before.from, `${way}: named in selection`).toBe(true);
    await tool(page, 'remove').click();
    const now = await read(page);
    expect(now.ids, way).toEqual(before.ids.filter((id) => id !== before.named));
    expect(now.said, way).not.toContain('Nothing changed');
    await context.close();
  }
});

const SHORT = 'Short one.';
const LONG = 'This is the target sentence, which is clearly the longer of the two.';
const text = (id: string, value: string) => ({ type: 'text', id, text: value });
const page3 = (...blocks: object[]) => ({ version: 1, meta: { title: 'Note' }, blocks });

type Doc = {
  attrs: { blockId?: string };
  isAtom: boolean;
  isText: boolean;
  nodeSize: number;
  descendants: (visit: (node: Doc, pos: number) => boolean) => void;
  nodesBetween: (from: number, to: number, visit: (node: Doc, pos: number) => void) => void;
};
type Editing = { editor: { state: { doc: Doc; selection: { from: number; to: number } } } };

/** Whether any text or widget of the named block is inside the selection. */
const namedHasSelection = (page: Page) =>
  page.evaluate(() => {
    const id = (document.querySelector('[data-action="remove"]') as HTMLElement).dataset.target;
    const { state } = (document.querySelector('.ak-ed-doc') as unknown as Editing).editor;
    const { from, to } = state.selection;
    let held = false;
    state.doc.descendants((node, pos) => {
      if (node.attrs.blockId !== id) return true;
      if (node.isAtom) held = from <= pos && to >= pos + node.nodeSize;
      else
        state.doc.nodesBetween(pos + 1, pos + node.nodeSize - 1, (child, at) => {
          if (child.isText && at < to && at + child.nodeSize > from) held = true;
        });
      return false;
    });
    return held;
  });

/** The id of every block, nested ones too. */
const allIds = (page: Page) =>
  page.evaluate(() => {
    const { state } = (document.querySelector('.ak-ed-doc') as unknown as Editing).editor;
    const ids: string[] = [];
    state.doc.descendants((node) => {
      if (node.attrs.blockId) ids.push(node.attrs.blockId);
      return true;
    });
    return ids;
  });

async function deletesTheNamed(page: Page, expected: string, way: string) {
  await page.waitForTimeout(150);
  const before = await read(page);
  expect(before.named, way).toBe(expected);
  expect(before.outlined, way).toEqual([expected]);
  expect(await namedHasSelection(page), `${way}: the named block has selected content`).toBe(true);
  const held = await allIds(page);
  await tool(page, 'remove').click();
  const left = await allIds(page);
  expect(
    held.filter((id) => !left.includes(id)),
    way,
  ).toEqual([expected]);
}

test('a drag starting after the last character does not name that block', async ({ browser }) => {
  const spec = page3(text('above', SHORT), text('target', LONG), text('below', 'Below.'));
  for (const [way, from, to] of [
    ['backward', ['target', 700, 10], ['above', 600, 10]],
    ['forward', ['above', 600, 10], ['target', 700, 10]],
  ] as [string, [string, number, number], [string, number, number]][]) {
    const { context, page } = await open(browser, {}, spec);
    await drag(page, from, to);
    await deletesTheNamed(page, 'target', way);
    await context.close();
  }
});

test('Shift with the arrows names a block that has selected content', async ({ browser }) => {
  const stats = {
    type: 'stats',
    id: 'numbers',
    title: 'Numbers',
    items: [{ label: 'Users', value: '12' }],
  };
  const list = {
    type: 'list',
    id: 'points',
    items: [{ text: 'First point of the list.' }, { text: 'Second.' }],
  };
  const section = {
    type: 'section',
    id: 'part',
    title: 'Part',
    blocks: [text('one', SHORT), text('two', LONG)],
  };
  const cases: [string, object, string, string[], string][] = [
    [
      'forward from the end of a paragraph',
      page3(text('above', SHORT), text('target', LONG)),
      'above',
      ['End', 'Shift+ArrowDown'],
      'target',
    ],
    [
      'backward to the end of a paragraph',
      page3(text('above', SHORT), text('target', LONG)),
      'target',
      ['End', 'Shift+ArrowUp'],
      'target',
    ],
    [
      'forward into a list',
      page3(text('above', SHORT), list),
      'above',
      ['End', 'Shift+ArrowDown'],
      'points',
    ],
    [
      'forward over a widget',
      page3(text('above', SHORT), stats, text('below', 'Below.')),
      'above',
      ['End', 'Shift+ArrowDown', 'Shift+ArrowDown'],
      'numbers',
    ],
    ['forward inside a section', page3(section), 'one', ['End', 'Shift+ArrowDown'], 'two'],
    ['backward inside a section', page3(section), 'two', ['End', 'Shift+ArrowUp'], 'two'],
  ];
  for (const [way, spec, start, keys, expected] of cases) {
    const { context, page } = await open(browser, {}, spec);
    await block(page, start).click();
    for (const key of keys) await page.keyboard.press(key);
    await deletesTheNamed(page, expected, way);
    await context.close();
  }
});

test('with nothing named, the block buttons do nothing and say nothing false', async ({
  browser,
}) => {
  const spec = page3(text('above', SHORT), text('target', LONG));
  for (const select of [['ControlOrMeta+a'], ['End', 'Shift+ArrowRight']]) {
    const { context, page } = await open(browser, {}, spec);
    await block(page, 'above').click();
    for (const key of select) await page.keyboard.press(key);
    await page.waitForTimeout(150);
    const way = select.join(' then ');
    expect((await read(page)).outlined, way).toEqual([]);
    for (const action of ['remove', 'duplicate', 'up', 'down']) {
      await expect(tool(page, action), way).toHaveAttribute('aria-disabled', 'true');
      await tool(page, action).focus();
      await page.keyboard.press('Enter');
      await tool(page, action).click({ force: true });
    }
    await page.locator('.ak-ed-doc').focus();
    await page.keyboard.press('ControlOrMeta+Shift+Backspace');
    const now = await read(page);
    expect(now.ids, way).toEqual(['above', 'target']);
    expect(now.said, way).not.toContain('Nothing changed');
    await context.close();
  }
});

test('with block settings open, and after closing them, commands act on that block', async ({
  browser,
}) => {
  const gone = ['hero', 'intro', 'middle', 'closing'];
  const ways: [string, (page: Page) => Promise<void>][] = [
    ['panel open', async () => {}],
    ['closed with Escape', (page) => page.keyboard.press('Escape')],
    ['closed with the button', (page) => panel(page).locator('.ak-ed-inspector-close').click()],
    [
      'closed after a change',
      async (page) => {
        await panel(page).getByLabel('Title').fill('Changed');
        await panel(page).locator('.ak-ed-inspector-close').click();
      },
    ],
  ];
  for (const [way, close] of ways) {
    const { context, page } = await open(browser);
    await block(page, 'middle').click();
    await editButton(page).click();
    await expect(tool(page, 'remove'), way).toHaveAttribute('data-target', 'numbers');
    await close(page);
    await expect(tool(page, 'remove'), way).toHaveAttribute('data-target', 'numbers');
    await tool(page, 'remove').click();
    expect((await read(page)).ids, way).toEqual(gone);
    await context.close();
  }
});

test('choosing another block closes the settings of the first', async ({ browser }) => {
  const { context, page } = await open(browser);
  await editButton(page).click();
  await expect(panel(page)).toBeVisible();
  await block(page, 'closing').click();
  await expect(panel(page)).toBeHidden();
  await expect(tool(page, 'remove')).toHaveAttribute('data-target', 'closing');
  await context.close();
});

test('a command that runs takes the refusal off the screen', async ({ browser }) => {
  const { context, page } = await open(browser);
  await block(page, 'middle').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  // The empty line the split left behind.
  await block(page, 'middle').click();
  // Something moves the selection without the user.
  await page.evaluate(() => {
    const { editor } = document.querySelector('.ak-ed-doc') as unknown as {
      editor: { commands: { setTextSelection: (pos: number) => void } };
    };
    editor.commands.setTextSelection(1);
  });
  await tool(page, 'remove').click();
  await expect(status(page)).toContainText('Nothing changed');
  // The block removed is empty, so the content of the page does not change.
  await tool(page, 'remove').click();
  await expect(status(page)).not.toContainText('Nothing changed');
  await context.close();
});

for (const width of [390, 768, 1440]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the named block is outlined at ${width}px, ${colorScheme}`, async ({ browser }) => {
      const { context, page } = await open(browser, {
        viewport: { width, height: 900 },
        colorScheme,
        hasTouch: width < 1000,
      });
      await block(page, 'closing').click();
      const outline = () =>
        block(page, 'closing').evaluate((element) => {
          const style = getComputedStyle(element);
          return style.outlineStyle === 'none' ? 0 : Number.parseFloat(style.outlineWidth);
        });
      await expect(block(page, 'closing')).toHaveClass(/ak-ed-target/u);
      expect(await outline()).toBeGreaterThanOrEqual(2);
      await page.emulateMedia({ media: 'print', colorScheme });
      expect(await outline()).toBe(0);
      await page.emulateMedia({ media: 'screen', colorScheme });
      await setMode(page, 'read');
      await expect(page.locator('.ak-ed-target')).toHaveCount(0);
      await context.close();
    });
  }
}

/** A small seeded generator, so a failing sequence can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

for (const seed of [3, 17, 101, 2026, 9001, 31337]) {
  test(`random editing keeps name, outline and command together, seed ${seed}`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const next = random(seed);
    const { context, page } = await open(browser);
    const log: string[] = [];
    const pick = <T>(list: T[]) => list[next(list.length)] as T;
    const some = async () => pick((await read(page)).ids);
    await block(page, 'middle').click();
    for (let step = 0; step < 50; step += 1) {
      const before = await read(page);
      const kind = pick([
        ...['click', 'click', 'drag', 'enter', 'backspace', 'arrow', 'arrow'],
        ...['settings', 'close', 'undo', 'command', 'command', 'command', 'command'],
      ]);
      let did = kind;
      let command: (typeof COMMANDS)[number] | undefined;
      if (kind === 'click') {
        const id = await some();
        did = `click ${id}`;
        await block(page, id).click({ position: { x: 12, y: 8 } });
      } else if (kind === 'drag') {
        const [from, to] = [await some(), await some()];
        did = `drag ${from} to ${to}`;
        await drag(page, [from, 20 + next(60), 8], [to, 20 + next(120), 8]);
      } else if (kind === 'enter') await page.keyboard.press('Enter');
      else if (kind === 'backspace') await page.keyboard.press('Backspace');
      else if (kind === 'arrow') {
        const key = pick(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']);
        did = key;
        await page.keyboard.press(key);
      } else if (kind === 'settings') {
        const button = page.locator('.ak-ed-doc').getByRole('button', { name: /Edit/u });
        if ((await button.count()) > 0) await button.first().click();
      } else if (kind === 'close') {
        if (before.panelOpen) await panel(page).locator('.ak-ed-inspector-close').click();
      } else if (kind === 'undo') {
        if (await tool(page, 'undo').isEnabled()) await tool(page, 'undo').click();
      } else {
        command = pick(COMMANDS);
        // Keys reach the document only while it has the focus.
        if (command[0].endsWith('keys') && before.panelOpen) command = COMMANDS[0];
        did = command?.[0] ?? did;
        await command?.[1](page);
      }
      log.push(did);
      await page.waitForTimeout(kind === 'click' || kind === 'drag' ? 180 : 30);
      const now = await read(page);
      const trail = `seed ${seed}: ${log.join(', ')}`;
      expect(now.outlined, trail).toEqual(now.named === '' ? [] : [now.named]);
      expect(now.said, trail).not.toContain('Nothing changed: the selection');
      if (kind === 'backspace' && before.node) {
        const lost = before.ids.filter((id) => !now.ids.includes(id));
        expect(
          lost.filter((id) => id !== before.named),
          trail,
        ).toEqual([]);
      }
      if (command === undefined) continue;
      const lost = before.ids.filter((id) => !now.ids.includes(id));
      expect(
        lost.filter((id) => id !== before.named),
        trail,
      ).toEqual([]);
      if (now.ids.join() === before.ids.join()) continue;
      // By id: the editor may add an empty paragraph after a last widget.
      const at = before.ids.indexOf(before.named);
      const kept = now.ids.filter((id) => before.ids.includes(id));
      if (command[2] === 'remove') expect(kept, trail).toEqual(after(before.ids, at, 'remove'));
      else if (command[2] === 'duplicate') {
        expect(kept, trail).toEqual(before.ids);
        expect(before.ids, trail).not.toContain(now.ids[at + 1]);
      } else expect(kept, trail).toEqual(after(before.ids, at, command[2]));
    }
    await context.close();
  });
}
