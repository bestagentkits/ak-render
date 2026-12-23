/**
 * Site data cleared while an editable page is open: every storage action of
 * the History panel and the recovery card says it did not happen, keeps the
 * open edits, and leaves no older success message behind.
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';

let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const TEXT = {
  en: {
    failed: 'Browser storage stopped working',
    keep: 'still in this tab',
    saved: 'saved in this browser',
  },
  vi: {
    failed: 'Bộ nhớ của trình duyệt ngừng hoạt động',
    keep: 'vẫn còn trong thẻ này',
    saved: 'Đã lưu ảnh chụp',
  },
};

for (const locale of ['en', 'vi'] as const) {
  test(`cleared site data is reported by every history action, ${locale}`, async ({ page }) => {
    const html = compileEditable(
      {
        version: 1,
        meta: { title: 'Note', locale },
        blocks: [{ type: 'text', id: 'intro', text: 'First.' }],
      },
      { editorCompiler: bundle },
    ).html;
    const server = createServer((_request, response) => {
      response.setHeader('content-type', 'text/html; charset=utf-8');
      response.end(html);
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const text = TEXT[locale];
    try {
      const paragraph = page.locator('.ak-ed-doc [data-block-id="intro"]');
      const edit = page.locator('.ak-ed-bar [data-action="edit"]');
      const write = async (words: string) => {
        await edit.click();
        // The recovery card can lie over the first paragraph.
        await page.locator('.ak-ed-doc').focus();
        await page.keyboard.press('Control+End');
        await page.keyboard.type(words);
        await expect(page.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
      };
      await page.goto(origin);
      await write(' Draft.');
      await page.reload();
      const card = page.locator('.ak-ed-recover');
      await expect(card).toBeVisible();
      await write(' Open.');

      await page.locator('.ak-ed-history-btn').click();
      const panel = page.locator('.ak-ed-panel');
      const problem = panel.locator('.ak-ed-panel-problem');
      const message = panel.locator('.ak-ed-snap-form + .ak-ed-panel-message');
      const save = panel.locator('.ak-ed-snap-form button');
      await save.click();
      await expect(message).toContainText(text.saved);
      await expect(problem).toBeHidden();

      const session = await page.context().newCDPSession(page);
      await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });

      const failed = async (action: string) => {
        await expect(problem, action).toContainText(text.failed);
        await expect(problem, action).toContainText(text.keep);
        await expect(message, action).not.toContainText(text.saved);
        await expect(paragraph, action).toContainText('Open.');
      };
      /** Hide the report, so that the next action has to raise it again. */
      const forget = () =>
        problem.evaluate((node) => {
          (node as HTMLElement).hidden = true;
          node.textContent = '';
        });

      await save.click();
      await failed('save a snapshot');

      const snapshot = panel.locator('.ak-ed-snap').first();
      await forget();
      await snapshot.locator('.ak-ed-snap-actions button').first().click();
      await failed('compare a snapshot');

      await forget();
      await snapshot.locator('.ak-ed-snap-actions button').nth(1).click();
      await snapshot.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
      await failed('restore a snapshot');

      const file = panel.locator('.ak-ed-snap[data-kind="file"]');
      await forget();
      await file.locator('.ak-ed-snap-actions button').nth(1).click();
      await file.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
      await failed('restore the file on disk');

      await forget();
      await panel.locator('.ak-ed-panel-head button').click();
      await page.locator('.ak-ed-history-btn').click();
      await failed('open the panel');

      // Reading the media usage fails too by now: the section stays, so that
      // freeing space can still be asked for and answer for itself.
      await forget();
      await panel.locator('.ak-ed-free').click();
      await failed('free space');

      // The card: discarding cannot happen, so it stays and says why.
      await panel.locator('.ak-ed-panel-head button').click();
      const discard = card.locator('.ak-ed-recover-actions button').nth(2);
      await discard.click();
      await discard.click();
      await expect(card).toBeVisible();
      await expect(card.getByRole('alert')).toContainText(text.failed);
      await expect(paragraph).toContainText('Open.');
      expect(errors).toEqual([]);
    } finally {
      server.close();
    }
  });
}
