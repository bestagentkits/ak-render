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
});
