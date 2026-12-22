/**
 * The editor under a host: what a refused save says, which language the
 * interface speaks, and whether the recovery card leaves Docs Studio usable.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, type FrameLocator, type Page, test } from '@playwright/test';
import { stringify } from 'yaml';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('docs-gate-host');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const spec = (locale?: string) => ({
  version: 1,
  meta: { title: 'Note', ...(locale === undefined ? {} : { locale }) },
  blocks: [{ type: 'text', id: 'intro', text: 'First.' }],
});

type Reply = { status: string; message?: string };
const READ_ONLY: Reply = { status: 'error', message: 'the disk is read only' };

/** A host that serves the page in a frame and refuses every save. */
async function refusingHost(
  source: ReturnType<typeof spec>,
  locale: string | undefined,
  reply: Reply = READ_ONLY,
): Promise<{ server: Server; url: string }> {
  let origin = '';
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    if (request.url === '/page') {
      const html = compileEditable(source, { editorCompiler: bundle }).html;
      const end = html.lastIndexOf('</body>');
      const marker = JSON.stringify({ origin, base: 'r1', name: 'note.yaml', locale });
      response.end(
        `${html.slice(0, end)}<script type="application/json" id="ak-edit-host">${marker}</script>${html.slice(end)}`,
      );
      return;
    }
    response.end(`<!doctype html><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%}</style><iframe src="/page"></iframe><script>
      window.saved = [];
      addEventListener('message', (event) => {
        const data = event.data;
        if (data?.type !== 'ak-render:save' && data?.type !== 'ak-render:save-copy') return;
        saved.push(data.spec);
        event.source.postMessage({ type: 'ak-render:saved', request: data.request, ...${JSON.stringify(reply)} }, event.origin);
      });
    </script>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { server, url: `${origin}/` };
}

const framed = (page: Page) => page.frameLocator('iframe');

async function typeAndSave(frame: FrameLocator, page: Page, edit: string, save: string) {
  await frame.getByRole('button', { name: edit, exact: true }).click();
  await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' More.');
  await frame.getByRole('button', { name: save, exact: true }).click();
}

const CASES = [
  {
    name: 'a refused save says the file was not saved',
    document: 'en',
    host: undefined,
    edit: 'Edit',
    save: 'Save',
    status: 'Not saved: the disk is read only',
  },
  {
    name: 'a document without a language takes the interface language of its host',
    document: undefined,
    host: 'vi',
    edit: 'Sửa',
    save: 'Lưu',
    status: 'Chưa lưu được: the disk is read only',
  },
  {
    name: 'the language of the document wins over the one of the host',
    document: 'en',
    host: 'vi',
    edit: 'Edit',
    save: 'Save',
    status: 'Not saved: the disk is read only',
  },
] as const;

for (const item of CASES) {
  test(`a host that is gone does not read as a failed build: ${item.name}`, async ({ page }) => {
    const { server, url } = await refusingHost(spec(item.document), item.host);
    try {
      await page.goto(url);
      const frame = framed(page);
      await frame.getByRole('button', { name: item.edit, exact: true }).click();
      // The frame's page is replaced by one whose save call throws.
      await frame.locator('body').evaluate(() => {
        window.parent.postMessage = () => {
          throw new Error('the disk is read only');
        };
      });
      await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' More.');
      await frame.getByRole('button', { name: item.save, exact: true }).click();
      await expect(frame.locator('.ak-ed-status')).toContainText(item.status);
    } finally {
      server.close();
    }
  });
}

for (const item of CASES) {
  test(item.name, async ({ page }) => {
    const source = spec(item.document);
    const { server, url } = await refusingHost(source, item.host);
    try {
      await page.goto(url);
      const frame = framed(page);
      await typeAndSave(frame, page, item.edit, item.save);
      await expect(frame.locator('.ak-ed-status')).toContainText(item.status);
      const saved = (await page.evaluate(
        () => (window as unknown as { saved: unknown[] }).saved,
      )) as { meta: Record<string, unknown> }[];
      // The host's language is never written into the document.
      expect(saved[0]?.meta).toEqual(source.meta);
      if (item.document === undefined)
        await expect(frame.locator('.ak-ed-bar')).toHaveAttribute('lang', 'vi');
    } finally {
      server.close();
    }
  });
}

const REFUSALS = [
  {
    locale: 'en',
    edit: 'Edit',
    save: 'Save',
    sentence: 'This file is <b>too large</b> to save here.',
    plain: 'The file was not saved',
    saveAs: 'Save as a new document',
  },
  {
    locale: 'vi',
    edit: 'Sửa',
    save: 'Lưu',
    sentence: 'Tệp này <b>quá lớn</b> nên không lưu được ở đây.',
    plain: 'Tệp chưa được lưu',
    saveAs: 'Lưu thành tài liệu mới',
  },
] as const;

for (const item of REFUSALS) {
  for (const given of [true, false]) {
    const what = given ? 'the sentence of the host' : 'a plain sentence';
    test(`a write the host refuses shows ${what}, ${item.locale}`, async ({ page }) => {
      const { server, url } = await refusingHost(
        spec(item.locale),
        undefined,
        given ? { status: 'refused', message: item.sentence } : { status: 'refused' },
      );
      try {
        await page.goto(url);
        const frame = framed(page);
        const status = frame.locator('.ak-ed-status');
        const expected = given ? item.sentence : item.plain;
        await typeAndSave(frame, page, item.edit, item.save);
        const shown = async (path: string) => {
          // The whole status is the refusal and the draft line, nothing else.
          await expect
            .poll(async () => (await status.textContent())?.split(' · ')[0], { message: path })
            .toBe(expected);
          await expect(status.locator('b')).toHaveCount(0);
        };
        await shown('save');
        await expect(frame.getByRole('button', { name: item.save, exact: true })).toBeEnabled();
        await frame.locator('.ak-ed-save-group [data-action="more"]').click();
        await frame.locator(`#ak-ed-save-menu [aria-label="${item.saveAs}"]`).click();
        await expect
          .poll(() => page.evaluate(() => (window as unknown as { saved: unknown[] }).saved.length))
          .toBe(2);
        await shown('save as');
      } finally {
        server.close();
      }
    });
  }
}

for (const locale of ['en', 'vi'] as const) {
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1440, 700],
  ] as const) {
    test(`Docs Studio stays usable with the recovery card open at ${width} px, ${locale}`, async ({
      page,
    }) => {
      const root = join(workspace.dir(), `studio-${locale}-${width}`);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'note.yaml'), stringify(spec(locale)));
      const studio = await startDocsStudio({ root, editorCompiler: bundle });
      try {
        await page.setViewportSize({ width, height });
        page.on('dialog', (dialog) => void dialog.accept());
        await page.goto(studio.url);
        await page.locator('.doc').first().dispatchEvent('click');
        const frame = page.frameLocator('#frame-host iframe');
        await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
        await page.keyboard.press('End');
        await page.keyboard.type(' Unsaved.');
        await expect(frame.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
        await page.reload();
        const card = frame.locator('.ak-ed-recover');
        await expect(card).toBeVisible();
        await expect(frame.locator('.ak-ed-doc')).toBeVisible();
        const toolbar = frame.locator('.ak-ed-bar');
        await expect
          .poll(() =>
            toolbar.evaluate((bar) => {
              const card = document.querySelector('.ak-ed-recover') as HTMLElement;
              const box = card.getBoundingClientRect();
              const covered = [...bar.querySelectorAll('button')].filter((control) => {
                const at = control.getBoundingClientRect();
                if (at.width === 0) return false;
                const hit = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
                return !control.contains(hit);
              });
              return {
                covered: covered.map((control) => control.textContent),
                cardInside: box.top >= 0 && box.bottom <= bar.getBoundingClientRect().top,
              };
            }),
          )
          .toEqual({ covered: [], cardInside: true });
        for (const selector of ['.ak-ed-save', '[data-action="edit"]', '[data-action="read"]'])
          await expect(toolbar.locator(selector)).toBeInViewport({ ratio: 1 });
        // Every answer on the card is reached with the keyboard and shown.
        const answers = card.locator('button:visible');
        const wanted = await answers.count();
        const reached = new Set<string>();
        await toolbar.locator('[data-action="read"]').focus();
        for (let press = 0; press < 80 && reached.size < wanted; press += 1) {
          await page.keyboard.press('Shift+Tab');
          const at = await card.evaluate((node) =>
            node.contains(document.activeElement)
              ? (document.activeElement?.textContent ?? '')
              : '',
          );
          if (at === '') continue;
          reached.add(at);
          await expect(card.locator(':focus')).toBeInViewport({ ratio: 1 });
        }
        expect(reached.size).toBe(wanted);
      } finally {
        await studio.close();
      }
    });
  }
}

const WRONG_DOCUMENT = {
  en: {
    save: 'Save',
    sentence:
      'Nothing was written: this is no longer the document you opened. Choose it again from the list.',
  },
  vi: {
    save: 'Lưu',
    sentence: 'Chưa ghi gì: đây không còn là tài liệu bạn đã mở. Hãy chọn lại trong danh sách.',
  },
} as const;

for (const locale of ['en', 'vi'] as const) {
  test(`Docs Studio refusing a save shows only its sentence, ${locale}`, async ({ page }) => {
    const root = join(workspace.dir(), `studio-refusal-${locale}`);
    mkdirSync(root, { recursive: true });
    const file = join(root, 'note.yaml');
    const written = stringify(spec(locale));
    writeFileSync(file, written);
    const studio = await startDocsStudio({ root, editorCompiler: bundle });
    try {
      page.on('dialog', (dialog) => void dialog.accept());
      await page.goto(studio.url);
      await page.evaluate((lang) => localStorage.setItem('ak-docs-lang', lang), locale);
      await page.reload();
      // The server itself refuses: the page asks to write a document it did not open.
      let reply: { message?: string } = {};
      await page.route('**/api/save', async (route) => {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        const response = await route.fetch({
          postData: JSON.stringify({ ...body, opened: 'other.yaml' }),
        });
        reply = (await response.json()) as { message?: string };
        await route.fulfill({ response });
      });
      await page.locator('.doc').first().dispatchEvent('click');
      const frame = page.frameLocator('#frame-host iframe');
      await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
      await page.keyboard.press('End');
      await page.keyboard.type(' Kept.');
      await frame.getByRole('button', { name: WRONG_DOCUMENT[locale].save, exact: true }).click();
      const expected: string = WRONG_DOCUMENT[locale].sentence;
      await expect
        .poll(async () => (await frame.locator('.ak-ed-status').textContent())?.split(' · ')[0])
        .toBe(expected);
      // The server's own words stay out of the page.
      expect(reply.message).toContain('nothing was written');
      await expect(frame.locator('.ak-ed-status')).not.toContainText(String(reply.message));
      await expect(frame.locator('.ak-ed-status')).not.toContainText('note.yaml');
      await expect(
        frame.getByRole('button', { name: WRONG_DOCUMENT[locale].save, exact: true }),
      ).toBeEnabled();
      await expect(frame.locator('html')).toHaveAttribute('data-ak-edit-status', 'dirty');
      expect(readFileSync(file, 'utf8')).toBe(written);
    } finally {
      await studio.close();
    }
  });
}
