/**
 * The toolbar sits over the page: it keeps one height while the status line
 * goes from unchanged to unsaved to a kept draft, so it never jumps over the
 * text being typed. A warning, a failure or a problem to fix is shown in
 * full, and the bar goes back to its height when it clears.
 */

import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { expect, type Frame, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import { browserWorkspace } from './browser-workspace.js';
import { offlineContext, ready, setMode, useGateEngine } from './docs-gate-support.js';

useGateEngine();
const workspace = browserWorkspace('docs-gate-bar');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const WIDTHS = [360, 390, 640, 641, 700, 768, 900, 1100, 1101, 1200, 1280, 1366, 1440, 1920];

for (const locale of ['en', 'vi'] as const) {
  test(`the toolbar keeps its height while the status changes, ${locale}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const path = join(workspace.dir(), `bar-${locale}.html`);
    const spec = {
      version: 1,
      meta: { title: 'Note', locale },
      blocks: [{ type: 'text', id: 'intro', text: 'First.' }],
    };
    writeFileSync(path, compileEditable(spec, { editorCompiler: bundle }).html, 'utf8');
    const wrong: string[] = [];
    const screens = [
      ...WIDTHS.map((width) => ({ width, touch: false })),
      ...[360, 390, 768, 1024].map((width) => ({ width, touch: true })),
    ];
    for (const { width, touch } of screens) {
      const { context, page } = await offlineContext(browser, {
        viewport: { width, height: 900 },
        hasTouch: touch,
        isMobile: touch,
      });
      await page.goto(`file://${path}`);
      await ready(page);
      await setMode(page, 'edit');
      await page.locator('.ak-ed-doc [data-block-id="intro"]').click();
      const measure = () =>
        page.evaluate(() => {
          const status = document.querySelector('.ak-ed-status') as HTMLElement;
          return {
            bar: (document.querySelector('.ak-ed-bar') as HTMLElement).offsetHeight,
            cut: status.scrollHeight > status.clientHeight + 1,
            said: status.textContent,
          };
        });
      const clean = await measure();
      await page.keyboard.press('End');
      await page.keyboard.type(' More.');
      const unsaved = await measure();
      await expect(page.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
      const kept = await measure();
      const at = touch ? `${width} touch` : `${width}`;
      for (const [name, now] of Object.entries({ clean, unsaved, kept })) {
        if (now.bar !== clean.bar) wrong.push(`${at} ${name}: ${now.bar}px, was ${clean.bar}px`);
        if (now.cut) wrong.push(`${at} ${name}: status cut off: ${now.said}`);
      }
      await context.close();
    }
    expect(wrong).toEqual([]);
  });
}

const LONG_NAME = `quarterly-operating-review-${'south-east-asia-'.repeat(8)}final-v12.yaml`;

/** A host that frames the page and refuses every save with a long message. */
async function refusingHost(html: string, message: string) {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8');
    if (request.url === '/page') {
      const end = html.lastIndexOf('</body>');
      const origin = `http://${request.headers.host}`;
      const marker = JSON.stringify({ origin, base: 'r1', name: LONG_NAME });
      response.end(
        `${html.slice(0, end)}<script type="application/json" id="ak-edit-host">${marker}</script>${html.slice(end)}`,
      );
      return;
    }
    response.end(`<!doctype html><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style><iframe src="/page"></iframe><script>
      addEventListener('message', (event) => {
        const data = event.data;
        if (data?.type !== 'ak-render:save') return;
        event.source.postMessage({ type: 'ak-render:saved', request: data.request, status: 'error', message: ${JSON.stringify(message)} }, event.origin);
      });
    </script>`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/` };
}

const layout = (frame: Frame) =>
  frame.evaluate(() => {
    const box = (selector: string) =>
      (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
    const status = document.querySelector('.ak-ed-status') as HTMLElement;
    const bar = box('.ak-ed-bar');
    const range = getSelection()?.rangeCount ? getSelection()?.getRangeAt(0) : undefined;
    const caret =
      range?.getClientRects()[0] ?? range?.startContainer.parentElement?.getBoundingClientRect();
    const buttons = [...document.querySelectorAll<HTMLElement>('.ak-ed-bar button')].filter(
      (node) => node.getClientRects().length > 0,
    );
    return {
      bar: (document.querySelector('.ak-ed-bar') as HTMLElement).offsetHeight,
      barTop: bar.top,
      caretBottom: caret?.bottom ?? 0,
      cutDown: status.scrollHeight > status.clientHeight + 1,
      cutAcross: status.scrollWidth > status.clientWidth + 1,
      offScreen:
        bar.left < 0 ||
        bar.right > innerWidth ||
        buttons.some((node) => {
          const at = node.getBoundingClientRect();
          return at.left < 0 || at.right > innerWidth || at.top < 0 || at.bottom > innerHeight;
        }),
      /** Live regions that say the file name: a screen reader hears each. */
      heard: [...document.querySelectorAll('[aria-live],[role="status"],[role="alert"]')].filter(
        (node) => node.textContent?.includes('quarterly-operating-review'),
      ).length,
    };
  });

const SCREENS = [
  ...[360, 390, 768, 1280, 1440, 1920].map((width) => ({ width, touch: false })),
  ...[360, 390, 768, 1024].map((width) => ({ width, touch: true })),
];

for (const locale of ['en', 'vi'] as const) {
  test(`a long failure is read in full and the bar returns after it, ${locale}`, async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    const html = compileEditable(
      {
        version: 1,
        meta: { title: 'Note', locale },
        blocks: Array.from({ length: 30 }, (_, index) => ({
          type: 'text',
          id: `p${index}`,
          text: `Paragraph ${index}.`,
        })),
      },
      { editorCompiler: bundle },
    ).html;
    const message = `EACCES: permission denied, open '/srv/shared/${LONG_NAME}'`;
    const lead = locale === 'vi' ? 'Chưa lưu được' : 'Not saved';
    const { server, url } = await refusingHost(html, message);
    const wrong: string[] = [];
    try {
      for (const { width, touch } of SCREENS) {
        const context = await browser.newContext({
          viewport: { width, height: 800 },
          hasTouch: touch,
        });
        const page = await context.newPage();
        await page.goto(url);
        const frame = page.frames()[1] as Frame;
        await frame.locator('.ak-ed-bar [data-action="edit"]').click();
        await frame.locator('.ak-ed-doc [data-block-id="p29"]').click();
        await page.keyboard.press('End');
        await page.keyboard.type(' More.');
        const status = frame.locator('.ak-ed-status');
        await expect(status).toHaveAttribute('data-draft', 'saved');
        const before = await layout(frame);
        const at = touch ? `${width} touch` : `${width}`;
        // Where the caret is when typing: low on the screen, just above the bar.
        await frame.evaluate(() => {
          const caret = getSelection()?.getRangeAt(0).getClientRects()[0] as DOMRect;
          const top = (document.querySelector('.ak-ed-bar') as HTMLElement).getBoundingClientRect()
            .top;
          scrollBy({ top: caret.bottom - top + 6, behavior: 'instant' });
        });
        await page.keyboard.press('ControlOrMeta+s');
        await expect(status).toContainText(`${lead}: ${message}`);
        await page.waitForTimeout(150);
        const said = await layout(frame);
        if (said.cutDown || said.cutAcross) wrong.push(`${at}: the message is cut off`);
        if (said.offScreen) wrong.push(`${at}: the bar or a button is off screen`);
        if (said.caretBottom > said.barTop + 1) wrong.push(`${at}: the bar covers the caret`);
        if (said.heard !== 1) wrong.push(`${at}: heard ${said.heard} times`);
        await page.keyboard.type(' Again.');
        await expect(status).not.toContainText(lead);
        await expect(status).toHaveAttribute('data-draft', 'saved');
        const after = await layout(frame);
        if (after.bar !== before.bar) wrong.push(`${at}: stayed ${after.bar}px, was ${before.bar}`);
        await context.close();
      }
    } finally {
      server.close();
    }
    expect(wrong).toEqual([]);
  });

  test(`a problem to fix is read in full, ${locale}`, async ({ browser }) => {
    test.setTimeout(240_000);
    const path = join(workspace.dir(), `fix-${locale}.html`);
    const spec = {
      version: 1,
      meta: { title: 'Note', locale },
      blocks: [
        {
          type: 'stats',
          id: 'numbers',
          title: 'Numbers',
          items: [{ label: 'Users', value: '12' }],
        },
      ],
    };
    writeFileSync(path, compileEditable(spec, { editorCompiler: bundle }).html, 'utf8');
    const wrong: string[] = [];
    for (const { width, touch } of SCREENS) {
      const { context, page } = await offlineContext(browser, {
        viewport: { width, height: 800 },
        hasTouch: touch,
        isMobile: touch,
      });
      await page.goto(`file://${path}`);
      await ready(page);
      await setMode(page, 'edit');
      await page
        .locator('.ak-ed-widget[data-type="stats"]')
        .getByRole('button', { name: /Edit|Sửa/u })
        .click();
      const label = page.locator('#ak-ed-inspector').getByLabel(/^(Label|Nhãn)/u);
      await label.first().fill('');
      await label.first().press('Tab');
      const status = page.locator('.ak-ed-status');
      await expect(status).toHaveAttribute('data-state', 'invalid');
      await expect(status).toHaveAttribute('data-draft', 'saved');
      const cut = await status.evaluate(
        (node) =>
          node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1,
      );
      if (cut)
        wrong.push(`${width}${touch ? ' touch' : ''}: cut off: ${await status.textContent()}`);
      await context.close();
    }
    expect(wrong).toEqual([]);
  });
}
