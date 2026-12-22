/**
 * Release gate for editable HTML: one person's whole journey through a single
 * file, from the generated report to the clean reading copy and an agent's
 * later patch.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { createMemoryDocumentStore } from '../../src/document/memory-store.js';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { compile } from '../../src/render/render.js';
import { patch } from '../../src/spec/patch.js';
import { specHash } from '../../src/spec/spec-hash.js';
import { browserWorkspace } from './browser-workspace.js';
import {
  compose,
  currentSpec,
  diskContent,
  downloaded,
  EDITOR_MARKERS,
  ENGINE,
  embeddedSpec,
  fakeFileSystem,
  offlineContext,
  placeCaretAtEnd,
  ready,
  type Spec,
  setMode,
  topBlock,
  useGateEngine,
  watchNetwork,
} from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

// A 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const REMOVED = 'NOI-BO-da-xoa-truoc-khi-cong-bo';
const SNAPSHOT_NAME = 'Ban-goc-rieng-tu';

function report() {
  return {
    version: 1,
    meta: { title: 'Báo cáo quý 4', locale: 'vi' },
    blocks: [
      { type: 'hero', title: 'Báo cáo quý 4' },
      { type: 'heading', level: 2, text: 'Kết luận' },
      { type: 'text', id: 'ket-luan', text: 'Doanh thu tăng ổn định.' },
      { type: 'text', id: 'noi-bo', text: REMOVED },
      {
        type: 'chart',
        id: 'bieu-do',
        kind: 'bar',
        labels: ['T1', 'T2'],
        series: [{ label: 'Đơn', values: [3, 5] }],
      },
    ],
  };
}

async function snapshot(target: Page, name: string): Promise<void> {
  await target.locator('.ak-ed-history-btn').click();
  const panel = target.locator('#ak-ed-history');
  await panel.locator('.ak-ed-snap-name').fill(name);
  await panel.locator('.ak-ed-snap-form button').click();
  await expect(panel.locator('.ak-ed-snap-name-label', { hasText: name })).toHaveCount(1);
  await panel.locator('.ak-ed-panel-close').click();
}

async function restore(target: Page, name: string): Promise<void> {
  await target.locator('.ak-ed-history-btn').click();
  const panel = target.locator('#ak-ed-history');
  const entry = panel.locator('.ak-ed-snap', {
    has: target.locator('.ak-ed-snap-name-label', { hasText: new RegExp(`^${name}$`, 'u') }),
  });
  await entry.locator('.ak-ed-snap-actions button').nth(1).click();
  await entry.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
  await expect(panel.locator('.ak-ed-panel-message')).toContainText(name);
  await panel.locator('.ak-ed-panel-close').click();
}

async function insertBlock(target: Page, after: string, label: string): Promise<void> {
  await placeCaretAtEnd(target, after);
  await target.locator('.ak-ed-bar [data-action="insert"]').click();
  await target.getByRole('option', { name: label }).click();
}

async function saveMenuButton(target: Page, item: number): Promise<void> {
  const menu = target.locator('#ak-ed-save-menu');
  if (!(await menu.isVisible())) await target.locator('.ak-ed-more').click();
  await menu.locator('.ak-ed-save-item > button').nth(item).click();
}

test('generate, edit in Vietnamese, save, reload, restore, export, reopen and publish', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const directory = workspace.dir();
  const path = join(directory, 'bao-cao.html');
  const original = compileEditable(report(), { editorCompiler: bundle }).html;
  writeFileSync(path, original, 'utf8');
  const url = `file://${path}`;

  const author = await offlineContext(browser);
  const target = author.page;
  const errors: string[] = [];
  target.on('pageerror', (error) => errors.push(error.message));
  await fakeFileSystem(target, { 'bao-cao.html': original });
  await target.goto(url);
  await ready(target);
  await snapshot(target, SNAPSHOT_NAME);

  // Vietnamese text: composed syllables, then a decomposed (NFD) word as a
  // macOS keyboard may send it. Both must come back exactly as typed.
  await placeCaretAtEnd(target, 'ket-luan');
  await target.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { gateComposition: seen });
    for (const type of ['compositionstart', 'compositionend']) {
      document.addEventListener(type, () => seen.push(type), true);
    }
  });
  await target.keyboard.insertText(' ');
  await compose(target, ['D', 'Du', 'Dư', 'Dượ', 'Được']);
  await target.keyboard.insertText(' ');
  await compose(target, ['d', 'đ', 'đu', 'đuy', 'đuyệ', 'đuyệt']);
  await target.keyboard.insertText(' ');
  const nfd = 'nghiệm thu'.normalize('NFD');
  await target.keyboard.insertText(`${nfd}.`);
  if (ENGINE === 'chromium') {
    expect(
      await target.evaluate(() =>
        (window as unknown as { gateComposition: string[] }).gateComposition.includes(
          'compositionend',
        ),
      ),
    ).toBe(true);
  }
  const sentence = `Doanh thu tăng ổn định. Được đuyệt ${nfd}.`;
  expect(topBlock(await currentSpec(target), 'ket-luan').text).toBe(sentence);

  // Remove the internal note, then add a widget and an image.
  await target.locator('.ak-ed-doc [data-block-id="noi-bo"]').click();
  await target.locator('.ak-ed-bar [data-action="remove"]').click();
  await insertBlock(target, 'ket-luan', 'Hàng KPI');
  const chooser = target.waitForEvent('filechooser');
  await insertBlock(target, 'ket-luan', 'Hình ảnh');
  await (await chooser).setFiles({ name: 'so-do.png', mimeType: 'image/png', buffer: PNG });
  const inspector = target.locator('#ak-ed-inspector');
  await inspector.getByLabel('Văn bản thay thế').fill('Sơ đồ doanh thu');
  await inspector.getByLabel('Văn bản thay thế').press('Tab');
  await expect(target.locator('.ak-ed-status')).not.toHaveAttribute('data-state', 'invalid');
  await snapshot(target, 'Đã sửa');
  const edited = await currentSpec(target);
  expect(edited.blocks.map((block) => block.type)).toEqual(
    expect.arrayContaining(['kpi', 'image']),
  );
  expect(JSON.stringify(edited)).not.toContain(REMOVED);

  // Save to the confirmed file.
  await target.locator('.ak-ed-save').click();
  await expect(target.locator('.ak-ed-status')).toContainText('bao-cao.html', { timeout: 20_000 });
  const saved = await diskContent(target, 'bao-cao.html');
  expect(embeddedSpec(saved)).toEqual(edited);

  // Read mode in the same tab shows what the file now holds, not what it held
  // when the tab opened.
  await setMode(target, 'read');
  await expect(target.locator('body')).toContainText('Được đuyệt');
  await expect(target.locator(`:text-is("${REMOVED}")`).filter({ visible: true })).toHaveCount(0);

  // Reload from disk.
  writeFileSync(path, saved, 'utf8');
  await target.addInitScript((content) => {
    (window as unknown as { gateDisk: Record<string, string> }).gateDisk['bao-cao.html'] = content;
  }, saved);
  await target.reload();
  await ready(target);
  await expect(target.locator('#ak-main-content')).toContainText('Được đuyệt');
  await expect(target.locator('#ak-main-content img')).toHaveAttribute('alt', 'Sơ đồ doanh thu');
  expect(await currentSpec(target)).toEqual(edited);

  // Restore the old revision, then return to the edited one.
  await restore(target, SNAPSHOT_NAME);
  const restored = await currentSpec(target);
  expect(topBlock(restored, 'ket-luan').text).toBe('Doanh thu tăng ổn định.');
  expect(topBlock(restored, 'noi-bo').text).toBe(REMOVED);
  expect(restored.assets).toBeUndefined();
  await restore(target, 'Đã sửa');
  expect(await currentSpec(target)).toEqual(edited);

  // Export an editable copy with history, and the published reading copy.
  await target.locator('.ak-ed-more').click();
  await target.locator('.ak-ed-save-check').check();
  const editable = await downloaded(target, () => saveMenuButton(target, 1));
  const published = await downloaded(target, () => saveMenuButton(target, 2));
  expect(editable.name).toBe('bao-cao-editable.html');
  expect(published.name).toBe('bao-cao-published.html');
  expect(errors).toEqual([]);
  expect(author.requests).toEqual([]);
  await author.context.close();

  // A fresh profile opens the editable copy: content, media and history come along.
  const second = await offlineContext(browser);
  const editablePath = join(directory, editable.name);
  writeFileSync(editablePath, editable.html, 'utf8');
  await second.page.goto(`file://${editablePath}`);
  await ready(second.page);
  expect(await currentSpec(second.page)).toEqual(edited);
  await expect(second.page.locator('#ak-main-content img')).toHaveAttribute(
    'alt',
    'Sơ đồ doanh thu',
  );
  await restore(second.page, SNAPSHOT_NAME);
  expect(topBlock(await currentSpec(second.page), 'noi-bo').text).toBe(REMOVED);
  expect(second.requests).toEqual([]);
  await second.context.close();

  // The reading copy: current content only, no editor, history or drafts.
  expect(published.html).toBe(compile(edited).html);
  for (const marker of [...EDITOR_MARKERS, REMOVED, SNAPSHOT_NAME]) {
    expect(published.html.includes(marker), marker).toBe(false);
  }
  const third = await offlineContext(browser);
  const publishedPath = join(directory, published.name);
  writeFileSync(publishedPath, published.html, 'utf8');
  await third.page.goto(`file://${publishedPath}`);
  await expect(third.page.locator('#ak-main-content')).toContainText('Được đuyệt');
  await expect(third.page.locator('.ak-ed-bar')).toHaveCount(0);
  expect(await third.page.evaluate(() => 'akEditor' in window)).toBe(false);
  expect(third.requests).toEqual([]);
  await third.context.close();

  // The agent wrote against the original. Its stale patch is refused; a patch
  // made on the saved file changes only the figures and keeps the human edit.
  const current: Spec = embeddedSpec(saved);
  const figures = [{ op: 'replace', path: '/blocks/@bieu-do/series/0/values', value: [4, 9] }];
  const stale = patch(current, figures, { baseHash: specHash(embeddedSpec(original)) });
  expect(stale.applied).toBe(false);
  expect(stale.diagnostics[0]?.code).toBe('SPEC_PATCH_CONFLICT');
  expect(stale.spec).toEqual(current);
  const fresh = patch(current, figures, { baseHash: specHash(current) });
  expect(fresh.ok).toBe(true);
  expect(topBlock(fresh.spec as Spec, 'ket-luan').text).toBe(sentence);

  const store = createMemoryDocumentStore();
  const first = await store.save({
    id: 'bao-cao',
    spec: embeddedSpec(original),
    baseRevision: null,
    actor: { kind: 'agent' },
  });
  if (!first.ok) throw new Error(first.message);
  const person = await store.save({
    id: 'bao-cao',
    spec: current,
    baseRevision: first.document.revision.id,
    actor: { kind: 'person' },
  });
  expect(person.ok).toBe(true);
  const late = await store.save({
    id: 'bao-cao',
    spec: report(),
    baseRevision: first.document.revision.id,
    actor: { kind: 'agent' },
  });
  expect(late.ok === false && late.code).toBe('REVISION_CONFLICT');
  const head = await store.load('bao-cao');
  expect(head.ok && head.document.spec).toEqual(current);
});

test('a browser without the file API downloads the saved copy and never claims the file changed', async ({
  browser,
}) => {
  const path = join(workspace.dir(), 'khong-api.html');
  writeFileSync(path, compileEditable(report(), { editorCompiler: bundle }).html, 'utf8');
  const session = await offlineContext(browser);
  const target = session.page;
  await target.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  });
  await watchNetwork(session.context, session.requests);
  await target.goto(`file://${path}`);
  await ready(target);
  await placeCaretAtEnd(target, 'ket-luan');
  await target.keyboard.insertText(' Thêm.');
  const copy = await downloaded(target, () => target.locator('.ak-ed-save').click());
  expect(copy.name).toBe('khong-api.html');
  expect(topBlock(embeddedSpec(copy.html), 'ket-luan').text).toBe('Doanh thu tăng ổn định. Thêm.');
  await expect(target.locator('.ak-ed-status')).toContainText('thư mục tải xuống');
  // Still unsaved: the original file was not written.
  await expect(target.locator('.ak-ed-save')).toBeEnabled();
  expect(session.requests).toEqual([]);
  await session.context.close();
});
