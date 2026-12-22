/**
 * Restoring a draft keeps what is open first, and restoring while storage is
 * closed says so and leaves the panel usable.
 */

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';

let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const TEXT = {
  en: {
    restore: 'Restore draft',
    refused: 'The draft was not restored',
    kept: 'Work before restoring',
    failed: 'Browser storage stopped working',
  },
  vi: {
    restore: 'Khôi phục bản nháp',
    refused: 'Chưa khôi phục bản nháp',
    kept: 'Nội dung trước khi khôi phục',
    failed: 'Bộ nhớ của trình duyệt ngừng hoạt động',
  },
};

async function serve(locale: 'en' | 'vi'): Promise<{ server: Server; origin: string }> {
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
  return { server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const paragraph = (page: Page) => page.locator('.ak-ed-doc [data-block-id="intro"]');

async function write(page: Page, words: string): Promise<void> {
  await page.locator('.ak-ed-bar [data-action="edit"]').click();
  // The recovery card can lie over the first paragraph.
  await page.locator('.ak-ed-doc').focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(words);
  await expect(page.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
}

/** A draft from one tab, then new typing in a second tab that offers it. */
async function twoVersions(context: BrowserContext, origin: string): Promise<Page> {
  const first = await context.newPage();
  await first.goto(origin);
  await write(first, ' OLD.');
  await first.close();
  const page = await context.newPage();
  await page.goto(origin);
  await expect(page.locator('.ak-ed-recover')).toBeVisible();
  await write(page, ' NEW WORK.');
  return page;
}

for (const locale of ['en', 'vi'] as const) {
  const text = TEXT[locale];

  test(`restoring a draft keeps the typed text as a snapshot, ${locale}`, async ({ context }) => {
    const { server, origin } = await serve(locale);
    try {
      const page = await twoVersions(context, origin);
      await page.locator('.ak-ed-recover').getByRole('button', { name: text.restore }).click();
      await expect(paragraph(page)).toHaveText('First. OLD.');
      await page.locator('.ak-ed-history-btn').click();
      const kept = page.locator('.ak-ed-panel .ak-ed-snap', { hasText: text.kept });
      await expect(kept).toHaveCount(1);
      await kept.locator('.ak-ed-snap-actions button').nth(1).click();
      await kept.locator('.ak-ed-confirm .ak-ed-btn--primary').click();
      await expect(paragraph(page)).toHaveText('First. NEW WORK.');
    } finally {
      server.close();
    }
  });

  test(`a draft is not restored when the open text cannot be kept, ${locale}`, async ({
    context,
  }) => {
    const { server, origin } = await serve(locale);
    try {
      const page = await twoVersions(context, origin);
      const session = await context.newCDPSession(page);
      await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
      const card = page.locator('.ak-ed-recover');
      await card.getByRole('button', { name: text.restore }).click();
      await expect(card.getByRole('alert')).toContainText(text.refused);
      await expect(paragraph(page)).toHaveText('First. NEW WORK.');
    } finally {
      server.close();
    }
  });

  test(`a snapshot restore on closed storage says so and stays usable, ${locale}`, async ({
    page,
  }) => {
    const { server, origin } = await serve(locale);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.goto(origin);
      await write(page, ' One.');
      await page.locator('.ak-ed-history-btn').click();
      const panel = page.locator('.ak-ed-panel');
      await panel.locator('.ak-ed-snap-form button').click();
      const snapshot = panel.locator('.ak-ed-snap:not([data-kind="file"])').first();
      await expect(snapshot).toBeVisible();
      const session = await page.context().newCDPSession(page);
      await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
      await snapshot.locator('.ak-ed-snap-actions button').nth(1).click();
      const yes = snapshot.locator('.ak-ed-confirm .ak-ed-btn--primary');
      await yes.click();
      await expect(panel.locator('.ak-ed-panel-problem')).toContainText(text.failed);
      await expect(yes).toBeEnabled();
      await expect(paragraph(page)).toHaveText('First. One.');
      await panel.locator('.ak-ed-panel-head button').click();
      await expect(panel).toBeHidden();
      expect(errors).toEqual([]);
    } finally {
      server.close();
    }
  });
}
