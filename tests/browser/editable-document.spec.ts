import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import type { JsonValue } from '../../src/json.js';
import { compile } from '../../src/render/render.js';
import { reportSpec } from '../unit/document-fixtures.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('editable-document');

function notesSpec(): JsonValue {
  return {
    version: 1,
    meta: { title: 'Launch notes', locale: 'en' },
    blocks: [
      { type: 'hero', title: 'Launch notes', description: 'What ships this week.' },
      { type: 'heading', level: 2, text: 'Summary' },
      { type: 'text', id: 'intro', text: 'The new importer is ready for review.' },
      {
        type: 'checklist',
        items: [
          { text: 'Write the guide', done: true },
          { text: 'Record the demo', done: false },
        ],
      },
      {
        type: 'kpi',
        items: [
          { label: 'Imports', value: '1,204' },
          { label: 'Errors', value: '3' },
        ],
      },
    ],
  };
}

function page(name: string, spec: JsonValue, editable = true): string {
  const html = compile(spec, editable ? { editable: true } : {}).html;
  return `file://${workspace.write(name, html)}`;
}

type EditorState = { mode: string; dirty: boolean; problems: unknown[] };

async function editorSpec(target: Page): Promise<Record<string, unknown>> {
  return target.evaluate(() =>
    (window as unknown as { akEditor: { spec: () => Record<string, unknown> } }).akEditor.spec(),
  );
}

async function editorStatus(target: Page): Promise<EditorState> {
  return target.evaluate(() =>
    (window as unknown as { akEditor: { status: () => EditorState } }).akEditor.status(),
  );
}

function blocksOf(spec: Record<string, unknown>): Record<string, unknown>[] {
  return spec.blocks as Record<string, unknown>[];
}

test.describe('editable document', () => {
  test('an ordinary page carries no editor', async ({ page: target }) => {
    await target.goto(page('plain', notesSpec(), false));
    await expect(target.locator('.ak-ed-bar')).toHaveCount(0);
    await expect(target.locator('#ak-edit-source')).toHaveCount(0);
    const html = await target.content();
    expect(html).not.toContain('Tiptap');
    expect(await target.evaluate(() => 'akEditor' in window)).toBe(false);
  });

  test('opens in Read mode with the saved content and a toolbar', async ({ page: target }) => {
    const errors: string[] = [];
    target.on('pageerror', (error) => errors.push(error.message));
    await target.goto(page('read', notesSpec()));
    await expect(target.locator('#ak-main-content')).toBeVisible();
    await expect(target.getByRole('toolbar', { name: 'Document editor' })).toBeVisible();
    await expect(target.getByRole('button', { name: 'Read' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(target.locator('.ak-ed-status')).toHaveText(/No changes/);
    expect(errors).toEqual([]);
  });

  test('edits text in place and projects it back with stable ids', async ({ page: target }) => {
    await target.goto(page('edit', notesSpec()));
    const before = await editorSpec(target);
    await target.getByRole('button', { name: 'Edit' }).click();
    await expect(target.locator('#ak-main-content')).toBeHidden();
    const intro = target.locator('.ak-ed-doc [data-block-id="intro"]');
    await intro.click();
    await target.keyboard.press('End');
    await target.keyboard.type(' Ship it Friday.');
    await expect(target.locator('.ak-ed-status')).toHaveText(/Unsaved changes/);
    const after = await editorSpec(target);
    const ids = (spec: Record<string, unknown>) => blocksOf(spec).map((block) => block.id);
    expect(ids(after)).toEqual(ids(before));
    expect(blocksOf(after)[2]).toEqual({
      type: 'text',
      id: 'intro',
      text: 'The new importer is ready for review. Ship it Friday.',
    });
    // The kpi block is configured in the inspector, not typed into: it comes
    // back exactly as it was.
    expect(blocksOf(after)[4]).toEqual(blocksOf(before)[4]);
    await expect(target.locator('.ak-ed-widget[data-type="kpi"]')).toHaveCount(1);

    await target.keyboard.press('ControlOrMeta+z');
    await expect(target.locator('.ak-ed-status')).toHaveText(/No changes/);
    expect(await editorSpec(target)).toEqual(before);
  });

  test('applies marks from the keyboard and the toolbar', async ({ page: target }) => {
    await target.goto(page('marks', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    const intro = target.locator('.ak-ed-doc [data-block-id="intro"]');
    await intro.click();
    await target.keyboard.press('Home');
    await target.keyboard.press('Shift+ArrowRight');
    await target.keyboard.press('Shift+ArrowRight');
    await target.keyboard.press('Shift+ArrowRight');
    await target.keyboard.press('ControlOrMeta+b');
    let text = blocksOf(await editorSpec(target))[2]?.text;
    expect(text).toEqual([
      { text: 'The', marks: ['strong'] },
      { text: ' new importer is ready for review.' },
    ]);
    await target.getByRole('button', { name: 'Italic' }).click();
    text = blocksOf(await editorSpec(target))[2]?.text;
    expect(text).toEqual([
      { text: 'The', marks: ['strong', 'em'] },
      { text: ' new importer is ready for review.' },
    ]);
  });

  test('inserts a block from the slash menu', async ({ page: target }) => {
    await target.goto(page('insert', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.press('End');
    await target.keyboard.press('Enter');
    await target.keyboard.type('/call');
    const menu = target.getByRole('listbox', { name: 'Insert block' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('option')).toHaveCount(1);
    await target.keyboard.press('Enter');
    await expect(menu).toBeHidden();
    await target.keyboard.type('Heads up');
    await target.keyboard.press('Enter');
    await target.keyboard.type('Freeze starts at noon.');
    const blocks = blocksOf(await editorSpec(target));
    const callout = blocks.find((block) => block.type === 'callout');
    expect(callout).toMatchObject({
      type: 'callout',
      title: 'Heads up',
      text: 'Freeze starts at noon.',
    });
    expect(typeof callout?.id).toBe('string');
    expect(blocks.indexOf(callout as Record<string, unknown>)).toBe(3);
  });

  test('toggles checklist items and turns a line into a heading', async ({ page: target }) => {
    await target.goto(page('structure', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    await target.locator('.ak-ed-doc input[type="checkbox"]').nth(1).check();
    let blocks = blocksOf(await editorSpec(target));
    expect(blocks[3]?.items).toEqual([
      { text: 'Write the guide', done: true },
      { text: 'Record the demo', done: true },
    ]);
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.press('End');
    await target.keyboard.press('Enter');
    await target.keyboard.type('### Next steps');
    blocks = blocksOf(await editorSpec(target));
    expect(blocks[3]).toMatchObject({ type: 'heading', level: 3, text: 'Next steps' });
  });

  test('switches between Read, Edit and Review', async ({ page: target }) => {
    await target.goto(page('modes', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    await expect(target.locator('.ak-ed-doc')).toHaveAttribute('contenteditable', 'true');
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.type('Now ');

    await target.getByRole('button', { name: 'Review' }).click();
    await expect(target.locator('.ak-ed-doc')).toHaveAttribute('contenteditable', 'false');
    await expect(target.locator('[data-block-id="intro"][data-review="changed"]')).toBeVisible();
    await expect(target.locator('[data-block-id="intro"]')).toHaveAttribute(
      'data-review-label',
      'Changed',
    );
    await expect(target.getByRole('group', { name: 'Mode' })).toBeVisible();
    await expect(target.locator('.ak-ed-status')).toHaveText(/1 block changed/);

    // Read with unsaved changes shows the edited copy, not the stale page.
    await target.getByRole('button', { name: 'Read' }).click();
    await expect(target.locator('.ak-ed-doc')).toHaveAttribute('contenteditable', 'false');
    await expect(target.locator('[data-review]')).toHaveCount(0);
    await expect(target.locator('.ak-ed-doc [data-block-id="intro"]')).toContainText('Now ');
    expect((await editorStatus(target)).mode).toBe('read');
  });

  test('refuses typed and pasted link addresses with control characters', async ({
    page: target,
  }) => {
    await target.goto(page('control-links', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    const intro = target.locator('.ak-ed-doc [data-block-id="intro"]');
    await intro.click();
    await target.keyboard.press('Home');
    await target.keyboard.press('Shift+ArrowRight');
    await target.keyboard.press('Shift+ArrowRight');
    await target.keyboard.press('Shift+ArrowRight');
    await target.getByRole('button', { name: 'Link', exact: true }).click();
    const address = target.getByRole('textbox', { name: 'Link address' });
    for (const href of ['\u0001javascript:alert(5)', 'https://a.example/\u0085x', '/ok\u007f']) {
      await address.fill(href);
      await address.press('Enter');
      await expect(address).toBeVisible();
      expect(await address.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false);
    }
    await target.keyboard.press('Escape');

    await intro.click();
    await target.keyboard.press('End');
    // `&#x8d;` stays U+008D: HTML remaps most `&#x80;`–`&#x9f;` references.
    await target.evaluate(() => {
      const data = new DataTransfer();
      data.setData(
        'text/html',
        '<a href="&#x01;javascript:alert(2)">one</a> <a href="&#x8d;https://a.example">two</a> <a href=" /lead">three</a>',
      );
      data.setData('text/plain', 'one two three');
      document
        .querySelector('.ak-ed-doc [data-block-id="intro"]')
        ?.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
    });
    await expect(intro).toContainText('one two three');
    await expect(target.locator('.ak-ed-doc a')).toHaveCount(0);
    const text = JSON.stringify(blocksOf(await editorSpec(target))[2]);
    expect(text).not.toContain('href');
    expect(text).not.toContain('javascript');
  });

  test('labels review changes on the block, in the page language', async ({ page: target }) => {
    await target.goto(page('review-vi', reportSpec()));
    await expect(target.getByRole('group', { name: 'Chế độ' })).toBeVisible();
    await expect(target.getByRole('toolbar', { name: 'Trình soạn thảo tài liệu' })).toBeVisible();
    await target.getByRole('button', { name: 'Sửa' }).click();
    // A locked block offers no drag handle yet, so it does not look draggable.
    const locked = target.locator('.ak-ed-locked').first();
    expect(await locked.evaluate((element) => getComputedStyle(element).cursor)).toBe('default');
    await target.locator('.ak-ed-hero-title').click();
    await target.keyboard.press('End');
    await target.keyboard.insertText(' mới');
    await target.getByRole('button', { name: 'Duyệt' }).click();
    const changed = target.locator('.ak-ed-doc [data-review="changed"]').first();
    await expect(changed).toHaveAttribute('data-review-label', 'Đã đổi');
    const badge = await changed.evaluate((element) => {
      const after = getComputedStyle(element, '::after');
      return {
        position: getComputedStyle(element).position,
        content: after.content,
        top: after.top,
        right: after.right,
      };
    });
    // Anchored to the changed block itself, not to the page corner.
    expect(badge).toEqual({ position: 'relative', content: '"Đã đổi"', top: '0px', right: '0px' });
  });

  test('shows tooltips on hover and on keyboard focus', async ({ page: target }) => {
    await target.goto(page('tips', notesSpec()));
    const edit = target.getByRole('button', { name: 'Edit' });
    await edit.hover();
    await expect(target.getByRole('tooltip', { name: /Edit text and blocks/ })).toBeVisible();
    await target.mouse.move(0, 0);
    await target.getByRole('button', { name: 'Read' }).focus();
    await target.keyboard.press('Tab');
    await expect(edit).toBeFocused();
    await expect(target.getByRole('tooltip', { name: /Edit text and blocks/ })).toBeVisible();
  });

  test('downloads the updated page source', async ({ page: target }) => {
    await target.goto(page('download', notesSpec()));
    const download = target.getByRole('button', { name: 'Download copy' });
    await expect(download).toBeDisabled();
    await target.getByRole('button', { name: 'Edit' }).click();
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.press('End');
    await target.keyboard.type('!');
    await expect(download).toBeEnabled();
    const [file] = await Promise.all([target.waitForEvent('download'), download.click()]);
    expect(file.suggestedFilename()).toBe('launch-notes.page.json');
    const saved = JSON.parse(readFileSync((await file.path()) as string, 'utf8'));
    expect(saved).toEqual(await editorSpec(target));
    expect(compile(saved).html).toContain('ready for review.!');
  });

  test('types Vietnamese and keeps locked blocks in a Vietnamese page', async ({
    page: target,
  }) => {
    await target.goto(page('vietnamese', reportSpec()));
    const before = await editorSpec(target);
    await target.getByRole('button', { name: 'Sửa' }).click();
    const title = target.locator('.ak-ed-hero-title');
    await title.click();
    await target.keyboard.press('End');
    await target.keyboard.insertText(' — bản nháp tiếng Việt');
    const after = await editorSpec(target);
    expect(blocksOf(after)[0]?.title).toBe('Báo cáo quý 3 — bản nháp tiếng Việt');
    for (const index of [3, 4, 10]) expect(blocksOf(after)[index]).toEqual(blocksOf(before)[index]);
    await expect(target.locator('.ak-ed-status')).toHaveText(/Chưa lưu|thay đổi/);
  });

  test('without JavaScript the saved content shows and no editor appears', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const target = await context.newPage();
    await target.goto(page('nojs', notesSpec()));
    await expect(target.locator('#ak-main-content')).toBeVisible();
    await expect(target.locator('#ak-main-content')).toContainText('ready for review');
    await expect(target.locator('.ak-ed-bar')).toHaveCount(0);
    await context.close();
  });

  test('prints the saved page, not the editor', async ({ page: target }) => {
    await target.goto(page('print', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    await target.emulateMedia({ media: 'print' });
    await expect(target.locator('#ak-main-content')).toBeVisible();
    await expect(target.locator('.ak-ed-bar')).toBeHidden();
    await expect(target.locator('.ak-ed-host')).toBeHidden();
  });

  const order = async (target: Page) => blocksOf(await editorSpec(target)).map((block) => block.id);
  const handleOf = (target: Page) => target.locator('.ak-ed-drag');

  /** Press the handle of `id` and hold it over `over`, `where` of the way down. */
  async function hold(target: Page, id: string, over: string, where: number): Promise<void> {
    await target.locator(`.ak-ed-doc [data-block-id="${id}"]`).hover();
    const handle = await handleOf(target).boundingBox();
    if (handle === null) throw new Error('no drag handle');
    // In steps, as a hand moves: a jump would skip the gap before the handle.
    await target.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2, {
      steps: 20,
    });
    await target.mouse.down();
    const box = await target.locator(`.ak-ed-doc [data-block-id="${over}"]`).boundingBox();
    if (box === null) throw new Error(`no block ${over}`);
    await target.mouse.move(box.x + box.width / 2, box.y + box.height * where, { steps: 8 });
  }

  test('drags a block to a new place and undoes it in one step', async ({ page: target }) => {
    const errors: string[] = [];
    target.on('pageerror', (error) => errors.push(error.message));
    await target.goto(page('drag', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    const before = await editorSpec(target);
    const ids = await order(target);
    const hero = ids[0] as string;
    const list = ids[3] as string;

    await hold(target, 'intro', hero, 0.2);
    await expect(target.locator('.ak-ed-drop')).toBeVisible();
    await expect(target.locator('.ak-ed-drag-chip')).toBeVisible();
    await target.mouse.up();
    await expect(target.locator('.ak-ed-drop')).toBeHidden();
    expect(await order(target)).toEqual(['intro', hero, ids[1], list, ids[4]]);
    // Ids and contents travel with the block.
    const byId = (spec: Record<string, unknown>) =>
      new Map(blocksOf(spec).map((block) => [block.id, block]));
    expect(byId(await editorSpec(target))).toEqual(byId(before));

    await target.keyboard.press('ControlOrMeta+z');
    expect(await editorSpec(target)).toEqual(before);
    await expect(target.locator('.ak-ed-status')).toHaveText(/No changes/);

    // Text typed just before a drag is not undone with it.
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.press('End');
    await target.keyboard.type('!');
    await hold(target, 'intro', list, 0.9);
    await target.mouse.up();
    expect(await order(target)).toEqual([hero, ids[1], list, 'intro', ids[4]]);
    await target.getByRole('button', { name: 'Undo' }).click();
    expect(await order(target)).toEqual(ids);
    expect(JSON.stringify(await editorSpec(target))).toContain('review.!');
    expect(errors).toEqual([]);
  });

  test('a drag cancelled with Escape or dropped in place changes nothing', async ({
    page: target,
  }) => {
    await target.goto(page('drag-cancel', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    const ids = await order(target);
    await hold(target, 'intro', ids[0] as string, 0.2);
    await target.keyboard.press('Escape');
    await expect(target.locator('.ak-ed-drop')).toBeHidden();
    await target.mouse.up();
    expect(await order(target)).toEqual(ids);

    await hold(target, 'intro', 'intro', 0.8);
    await expect(target.locator('.ak-ed-drop')).toBeHidden();
    await target.mouse.up();
    expect(await order(target)).toEqual(ids);
    await expect(target.locator('.ak-ed-status')).toHaveText(/No changes/);
  });

  test('shows the drag handle on focus, and keeps the keyboard moves', async ({ page: target }) => {
    await target.goto(page('drag-keys', notesSpec()));
    await expect(handleOf(target)).toHaveCount(0);
    await target.getByRole('button', { name: 'Edit' }).click();
    const ids = await order(target);
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.mouse.move(0, 0);
    await expect(handleOf(target)).toBeVisible();
    await expect(handleOf(target)).toHaveAccessibleName('Drag to move: Text');

    await target.keyboard.press('Alt+ArrowUp');
    expect(await order(target)).toEqual([ids[0], 'intro', ids[1], ids[3], ids[4]]);
    await target.getByRole('button', { name: 'Move down' }).click();
    expect(await order(target)).toEqual(ids);

    await handleOf(target).focus();
    await target.keyboard.press('ArrowDown');
    await target.keyboard.press('ArrowDown');
    expect(await order(target)).toEqual([ids[0], ids[1], ids[3], ids[4], 'intro']);
    await expect(handleOf(target)).toBeFocused();

    await target.getByRole('button', { name: 'Review' }).click();
    await expect(handleOf(target)).toBeHidden();
  });

  test('keeps a section child inside its section', async ({ page: target }) => {
    await target.goto(
      page('drag-section', {
        version: 1,
        meta: { title: 'Sections', locale: 'en' },
        blocks: [
          { type: 'text', id: 'top', text: 'Above the section.' },
          {
            type: 'section',
            id: 'part',
            title: 'Part one',
            blocks: [
              { type: 'text', id: 'first', text: 'First.' },
              { type: 'text', id: 'second', text: 'Second.' },
            ],
          },
        ],
      }),
    );
    await target.getByRole('button', { name: 'Edit' }).click();
    // Held far above the section, the block goes to the top of it, not out.
    await hold(target, 'second', 'top', 0.1);
    await target.mouse.up();
    const section = blocksOf(await editorSpec(target))[1] as { blocks: { id: string }[] };
    expect(section.blocks.map((block) => block.id)).toEqual(['second', 'first']);
    expect(await order(target)).toEqual(['top', 'part']);
  });

  test('drags with a finger on a narrow screen', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    const target = await context.newPage();
    await target.goto(page('drag-touch', notesSpec()));
    await target.getByRole('button', { name: 'Edit' }).tap();
    const ids = await order(target);
    await target.locator('.ak-ed-doc [data-block-id="intro"]').tap();
    const handle = await handleOf(target).boundingBox();
    const top = await target.locator(`.ak-ed-doc [data-block-id="${ids[0]}"]`).boundingBox();
    if (handle === null || top === null) throw new Error('no handle or block');
    expect(Math.min(handle.width, handle.height)).toBeGreaterThanOrEqual(44);
    expect(handle.x).toBeGreaterThanOrEqual(0);
    expect(handle.x + handle.width).toBeLessThanOrEqual(375);

    const touch = await context.newCDPSession(target);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number, y?: number) =>
      touch.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: x === undefined || y === undefined ? [] : [{ x, y }],
      });
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await send('touchStart', x, y);
    for (let step = 1; step <= 8; step += 1) {
      await send('touchMove', x, y + ((top.y + 8 - y) * step) / 8);
    }
    await expect(target.locator('.ak-ed-drop')).toBeVisible();
    await send('touchEnd');
    expect(await order(target)).toEqual(['intro', ids[0], ids[1], ids[3], ids[4]]);
    await context.close();
  });

  function sectionSpec(): JsonValue {
    return {
      version: 1,
      meta: { title: 'Sections', locale: 'en' },
      blocks: [
        { type: 'text', id: 'top', text: 'Above the section.' },
        {
          type: 'section',
          id: 'part',
          title: 'Part one',
          blocks: [
            {
              type: 'text',
              id: 'first',
              text: 'First, a line long enough to fill the measure of it.',
            },
            { type: 'text', id: 'second', text: 'Second.' },
          ],
        },
      ],
    };
  }

  for (const width of [768, 900]) {
    test(`keeps a child's handle on the way to it at ${width}px`, async ({ page: target }) => {
      await target.setViewportSize({ width, height: 900 });
      await target.goto(page(`drag-corridor-${width}`, sectionSpec()));
      await target.getByRole('button', { name: 'Edit' }).click();
      const handle = handleOf(target);
      const center = async (): Promise<{ x: number; y: number }> => {
        const box = await handle.boundingBox();
        if (box === null) throw new Error('no drag handle');
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      for (const [id, other, where] of [
        ['first', 'second', 0.9],
        ['second', 'first', 0.1],
      ] as const) {
        const child = target.locator(`.ak-ed-doc [data-block-id="${id}"]`);
        for (const fx of [0.1, 0.5, 0.9]) {
          for (const fy of [0.2, 0.5, 0.8]) {
            await target.mouse.move(0, 0);
            const box = await child.boundingBox();
            if (box === null) throw new Error(`no block ${id}`);
            await target.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
            await expect(handle).toHaveAttribute('data-side', 'edge');
            await expect.poll(async () => Math.abs((await center()).y - box.y)).toBeLessThan(12);
            const end = await center();
            await target.mouse.move(end.x, end.y, { steps: 20 });
            // Two frames: the handle is placed on the next one.
            await target.evaluate(
              () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
            );
            expect(await center(), `${id} from ${fx} x ${fy}`).toEqual(end);
            await expect(handle).toHaveAccessibleName('Drag to move: Text');
          }
        }
        // The handle reached that way moves the child, inside its section.
        await target.mouse.down();
        const past = await target.locator(`.ak-ed-doc [data-block-id="${other}"]`).boundingBox();
        if (past === null) throw new Error(`no block ${other}`);
        await target.mouse.move(past.x + past.width / 2, past.y + past.height * where, {
          steps: 8,
        });
        await target.mouse.up();
        const section = blocksOf(await editorSpec(target))[1] as { blocks: { id: string }[] };
        expect(section.blocks.map((block) => block.id)).toEqual(['second', 'first']);
        await target.getByRole('button', { name: 'Undo' }).click();
      }
      await target.locator('.ak-ed-section-title').hover();
      await expect(handle).toHaveAccessibleName('Drag to move: Section');
    });
  }

  function longSpec(): JsonValue {
    return {
      version: 1,
      meta: { title: 'Long', locale: 'en' },
      blocks: Array.from({ length: 24 }, (_, index) => ({
        type: 'text',
        id: `line-${index}`,
        text: `Line ${index}. ${'Each block wraps over several lines of the measure. '.repeat(3)}`,
      })),
    };
  }

  test('keeps the drop marks under the pointer through a wheel scroll', async ({
    page: target,
  }) => {
    await target.setViewportSize({ width: 1280, height: 800 });
    await target.goto(page('drag-wheel', longSpec()));
    await target.getByRole('button', { name: 'Edit' }).click();
    // Held well away from both edges, where the page does not scroll by itself.
    await hold(target, 'line-1', 'line-3', 0.8);
    const line = target.locator('.ak-ed-drop');
    const chip = target.locator('.ak-ed-drag-chip');
    const top = async (of: typeof line) => (await of.boundingBox())?.y ?? Number.NaN;
    const chipAt = await top(chip);
    await target.mouse.wheel(0, 200);
    // The wheel is applied after the call returns.
    await target.waitForFunction(() => window.scrollY >= 200);
    await expect.poll(async () => Math.abs((await top(chip)) - chipAt)).toBeLessThan(2);
    // The line is again within a block's height of the pointer.
    await expect.poll(async () => Math.abs((await top(line)) - chipAt - 18)).toBeLessThan(60);
    await target.mouse.up();
  });

  for (const [width, height] of [
    [1280, 800],
    [375, 740],
  ] as const) {
    test(`a block moved by key stays above the toolbar at ${width}px`, async ({ page: target }) => {
      await target.setViewportSize({ width, height });
      await target.goto(page(`drag-reveal-${width}`, longSpec()));
      await target.getByRole('button', { name: 'Edit' }).click();
      const clear = async () => {
        const handle = await handleOf(target).boundingBox();
        const bar = await target.locator('.ak-ed-bar').boundingBox();
        const block = await target.locator('.ak-ed-doc [data-block-id="line-1"]').boundingBox();
        if (handle === null || bar === null || block === null) return false;
        return (
          handle.y >= 0 &&
          handle.y + handle.height <= bar.y &&
          block.y + block.height <= bar.y &&
          Math.abs(handle.y - block.y) < 40
        );
      };
      await target.locator('.ak-ed-doc [data-block-id="line-1"]').click();
      for (const key of ['Alt+ArrowDown', 'ArrowDown']) {
        if (key === 'ArrowDown') await handleOf(target).focus();
        for (let press = 0; press < 9; press += 1) {
          await target.keyboard.press(key);
          await expect.poll(clear, { message: `${key} ${press}` }).toBe(true);
        }
      }
    });
  }

  const long = (what: string, times: number) =>
    `${what}. ${'Each block wraps over several lines of the measure. '.repeat(times)}`;

  for (const width of [1280, 1440]) {
    test(`reaches the margin handle of an unselected block at ${width}px`, async ({
      page: target,
    }) => {
      // Thirty-six paths of sixty steps each.
      test.slow();
      await target.setViewportSize({ width, height: 900 });
      await target.goto(
        page(`drag-margin-${width}`, {
          version: 1,
          meta: { title: 'Margin', locale: 'en' },
          blocks: [
            { type: 'text', id: 'other', text: 'The block that stays selected.' },
            { type: 'text', id: 'short', text: 'One line.' },
            { type: 'text', id: 'tall', text: long('Tall', 9) },
            {
              type: 'section',
              id: 'part',
              title: 'Part one',
              blocks: [
                { type: 'text', id: 'child', text: 'A child.' },
                { type: 'text', id: 'child-tall', text: long('Tall child', 9) },
              ],
            },
          ],
        }),
      );
      await target.getByRole('button', { name: 'Edit' }).click();
      const handle = handleOf(target);
      const at = async (of: ReturnType<typeof handleOf>) => {
        const box = await of.boundingBox();
        if (box === null) throw new Error('not on the page');
        return box;
      };
      const block = (id: string) => target.locator(`.ak-ed-doc [data-block-id="${id}"]`);
      const frames = () =>
        target.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
      const flat = async () =>
        JSON.stringify(await editorSpec(target)).match(/"id":"[a-z-]+"/g) ?? [];
      const before = await flat();

      for (const [id, sibling, where] of [
        ['short', 'tall', 0.9],
        ['tall', 'short', 0.1],
        ['child', 'child-tall', 0.9],
        ['child-tall', 'child', 0.1],
      ] as const) {
        await block('other').click();
        await block(id).evaluate((element) =>
          element.scrollIntoView({ block: 'center', behavior: 'instant' }),
        );
        const box = await at(block(id));
        if (id.includes('tall')) expect(box.height).toBeGreaterThan(130);
        // Where the block's own handle stands.
        await target.mouse.move(box.x + 20, box.y + 5, { steps: 5 });
        await frames();
        await expect(handle).toHaveAttribute('data-side', 'gutter');
        const own = await at(handle);
        expect(Math.abs(own.y - box.y)).toBeLessThan(12);
        const x = own.x + own.width / 2;
        const y = own.y + own.height / 2;
        // Low left, centre and high right: the paths that leave the box differently.
          for (const [fx, fy] of [
            [0.1, 0.8],
            [0.5, 0.5],
            [0.9, 0.2],
          ] as const) {
            await target.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
            await target.mouse.move(x, y, { steps: 60 });
            await frames();
            expect(await at(handle), `${id} from ${fx} x ${fy}`).toEqual(own);
            await expect(handle).toHaveAccessibleName('Drag to move: Text');
          }
        }
        // Resting in the gap, or on the handle, for longer than the linger.
        await target.mouse.move(box.x + box.width / 2, y);
        await target.mouse.move(own.x + own.width + 4, y, { steps: 60 });
        await target.waitForTimeout(450);
        expect(await at(handle)).toEqual(own);

        await target.mouse.move(x, y, { steps: 4 });
        await target.mouse.down();
        const past = await at(block(sibling));
        await target.mouse.move(past.x + past.width / 2, past.y + past.height * where, {
          steps: 20,
        });
        await target.mouse.up();
        const moved = await flat();
        expect(moved, `dragging ${id}`).not.toEqual(before);
        const pair = [`"id":"${id}"`, `"id":"${sibling}"`];
        expect(moved.filter((entry) => pair.includes(entry))).toEqual(
          before.filter((entry) => pair.includes(entry)).reverse(),
        );
        await target.getByRole('button', { name: 'Undo' }).click();
        expect(await flat()).toEqual(before);
      }

      // Gone from the editor for good, the handle is back at the selected block.
      await block('other').click();
      await block('other').evaluate((element) =>
        element.scrollIntoView({ block: 'center', behavior: 'instant' }),
      );
      await block('short').hover();
      await frames();
      await target.mouse.move(5, 5, { steps: 20 });
      const selected = await at(block('other'));
      await expect.poll(async () => Math.abs((await at(handle)).y - selected.y)).toBeLessThan(12);
    });
  }
});
