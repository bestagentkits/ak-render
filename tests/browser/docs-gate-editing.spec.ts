/**
 * Release-gate checks that nothing a person typed is lost on the way to the
 * file, a draft or the history, and that the toolbar stays usable on a phone.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Browser, expect, type Frame, type Page, test } from '@playwright/test';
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
const workspace = browserWorkspace('docs-gate-editing');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const TEXT = 'Số liệu đã được đối chiếu.';

function spec() {
  return {
    version: 1,
    meta: { title: 'Ghi chú phát hành', locale: 'en' },
    blocks: [
      { type: 'hero', title: 'Ghi chú phát hành' },
      { type: 'text', id: 'intro', text: TEXT },
      {
        type: 'chart',
        id: 'trend',
        kind: 'bar',
        title: 'Orders',
        labels: ['T1', 'T2'],
        series: [{ label: 'Orders', values: [3, 5] }],
      },
    ],
  };
}

let counter = 0;
function write() {
  counter += 1;
  const name = `editing-${counter}.html`;
  const path = join(workspace.dir(), name);
  const html = compileEditable(spec(), { editorCompiler: bundle }).html;
  writeFileSync(path, html, 'utf8');
  return { name, url: `file://${path}`, html };
}

async function open(browser: Browser, options: Parameters<typeof offlineContext>[1] = {}) {
  const file = write();
  const session = await offlineContext(browser, options);
  await fakeFileSystem(session.page, { [file.name]: file.html });
  await session.page.goto(file.url);
  await ready(session.page);
  return { ...session, file };
}

/** Open the chart's settings and retype its title, leaving the caret in the field. */
async function retitle(target: Page, title: string): Promise<void> {
  await setMode(target, 'edit');
  await target
    .locator('.ak-ed-widget[data-type="chart"]')
    .getByRole('button', { name: /Edit/u })
    .click();
  const field = target.locator('#ak-ed-inspector').getByLabel('Title');
  await field.fill('');
  await field.pressSequentially(title);
  await expect(field).toBeFocused();
}

const chartTitle = async (target: Page) => topBlock(await currentSpec(target), 'trend').title;

test('opening History keeps a setting that was still being typed', async ({ browser }) => {
  const { page: target, context } = await open(browser);
  await retitle(target, 'Typed title');
  await target.locator('.ak-ed-history-btn').click();
  await expect(target.locator('#ak-ed-history')).toBeVisible();
  expect(await chartTitle(target)).toBe('Typed title');
  await expect(target.locator('.ak-ed-status')).not.toContainText('No changes');
  await context.close();
});

test('Save and export from inside a setting write the typed value', async ({ browser }) => {
  const { page: target, context, file } = await open(browser);
  const saved = async () =>
    topBlock(embeddedSpec(await diskContent(target, file.name)), 'trend').title;

  await retitle(target, 'By shortcut');
  await target.keyboard.press('Control+s');
  await expect.poll(saved, { timeout: 20_000 }).toBe('By shortcut');

  await retitle(target, 'By export');
  await target.locator('.ak-ed-save-group [data-action="more"]').click();
  const { html } = await downloaded(target, () =>
    target.locator('#ak-ed-save-menu [aria-label$="published page"]').click(),
  );
  expect(html).toContain('By export');

  await retitle(target, 'By button');
  await target.locator('.ak-ed-save').click();
  await expect.poll(saved, { timeout: 20_000 }).toBe('By button');
  await context.close();
});

test('the status never calls a saved copy unsaved', async ({ browser }) => {
  const { page: target, context, file } = await open(browser);
  await placeCaretAtEnd(target, 'intro');
  await target.keyboard.insertText(' Done.');
  // Let the draft be stored first, as it is for anyone who pauses before saving.
  await target.waitForTimeout(1500);
  await target.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { statusSeen: seen });
    const status = document.querySelector('.ak-ed-status') as HTMLElement;
    new MutationObserver(() => seen.push(status.textContent ?? '')).observe(status, {
      childList: true,
    });
  });
  await target.keyboard.press('Control+s');
  await expect(target.locator('.ak-ed-status')).toContainText(file.name, { timeout: 20_000 });
  // Past the draft debounce, so every status of this save has been shown.
  await target.waitForTimeout(1500);
  const seen = await target.evaluate(
    () => (window as unknown as { statusSeen: string[] }).statusSeen,
  );
  expect(seen.filter((text) => text.includes(file.name) && /unsaved/iu.test(text))).toEqual([]);
  await context.close();
});

test('typing without a pause is still drafted', async ({ browser }) => {
  const { page: target, context } = await open(browser);
  await placeCaretAtEnd(target, 'intro');
  const savedAt = () =>
    target.evaluate(
      () =>
        (
          window as unknown as { akEditor: { history: () => { draft: { savedAt?: string } } } }
        ).akEditor.history().draft.savedAt ?? '',
    );
  const started = Date.now();
  while (Date.now() - started < 6000 && (await savedAt()) === '') {
    await target.keyboard.type('ab ', { delay: 60 });
  }
  expect(await savedAt()).not.toBe('');
  await context.close();
});

/** The recovered draft's text for `intro`, after accepting the recovery card. */
async function recovered(target: Page): Promise<unknown> {
  await ready(target);
  await target.locator('.ak-ed-recover .ak-ed-btn--primary').click();
  // The draft replaces the content only once what was open is kept.
  await expect(target.locator('.ak-ed-recover')).toBeHidden();
  return topBlock(await currentSpec(target), 'intro').text;
}

test('text typed just before a reload is in the recovered draft', async ({ browser }) => {
  for (let round = 0; round < 4; round += 1) {
    const { page: target, context } = await open(browser);
    target.on('dialog', (dialog) => void dialog.accept());
    await placeCaretAtEnd(target, 'intro');
    await target.keyboard.type(' First.');
    await target.waitForTimeout(1300);
    await target.keyboard.type(' Last words.');
    await target.reload();
    expect(await recovered(target)).toBe(`${TEXT} First. Last words.`);
    await context.close();
  }
});

for (const event of ['pagehide', 'visibilitychange'] as const) {
  test(`${event} alone keeps what was typed a moment before`, async ({ browser }) => {
    const file = write();
    const session = await offlineContext(browser);
    const target = session.page;
    await target.clock.install();
    await target.goto(file.url);
    await ready(target);
    await placeCaretAtEnd(target, 'intro');
    // No timer runs from here on: only the event itself can keep the text.
    await target.clock.pauseAt(Date.now() + 60_000);
    await target.keyboard.type(' One. Two.');
    const kept = await target.evaluate((name) => {
      if (name === 'visibilitychange') {
        Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
        document.dispatchEvent(new Event(name));
      } else window.dispatchEvent(new PageTransitionEvent(name));
      return Object.keys(localStorage)
        .filter((key) => key.startsWith('ak-render:journal:'))
        .map((key) => localStorage.getItem(key) ?? '')
        .join('');
    }, event);
    expect(kept).toContain('One. Two.');
    await session.context.close();
  });
}

test('at 390 px the toolbar is one row, clear of the settings sheet', async ({ browser }) => {
  const { page: target, context } = await open(browser, {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  await setMode(target, 'edit');
  const bar = target.locator('.ak-ed-bar');
  const box = async () => (await bar.boundingBox()) as { y: number; height: number };
  // One row of controls and at most two lines of status.
  expect((await box()).height).toBeLessThanOrEqual(100);
  const more = bar.locator('[data-action="tools"]');
  const actions = [
    'bold',
    'italic',
    'code',
    'link',
    'undo',
    'redo',
    'insert',
    'up',
    'down',
    'duplicate',
    'remove',
  ];
  await expect(bar.locator('[data-action="bold"]')).toBeHidden();
  // Touch: the menu shows every action inside the screen.
  await more.tap();
  for (const name of actions) {
    await expect(bar.locator(`[data-action="${name}"]`)).toBeInViewport({ ratio: 1 });
  }
  await expect(bar.locator('.ak-ed-history-btn')).toBeInViewport({ ratio: 1 });
  await expect(bar.locator('[data-action="download"]')).toBeInViewport({ ratio: 1 });
  await more.tap();
  await expect(bar.locator('[data-action="bold"]')).toBeHidden();
  // Keyboard: open, reach an action with Tab, close with Escape.
  await more.focus();
  await target.keyboard.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(bar.locator('[data-action="bold"]')).toBeFocused();
  await target.keyboard.press('Escape');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toBeFocused();

  await target
    .locator('.ak-ed-widget[data-type="chart"]')
    .getByRole('button', { name: /Edit/u })
    .click();
  const sheet = (await target.locator('#ak-ed-inspector').boundingBox()) as {
    y: number;
    height: number;
  };
  expect(sheet.y + sheet.height).toBeLessThanOrEqual((await box()).y);
  await setMode(target, 'read');
  await expect(target.locator('#ak-ed-inspector')).toBeHidden();
  await context.close();
});

/** The page inside a frame with a host marker, as Docs Studio serves it. */
async function hosted(target: Page, html: string, name: string): Promise<Frame> {
  const marker = JSON.stringify({ origin: 'null', base: 'r1', name });
  const end = html.lastIndexOf('</body>');
  const framed = `${html.slice(0, end)}<script type="application/json" id="ak-edit-host">${marker}</script>${html.slice(end)}`;
  writeFileSync(join(workspace.dir(), name), framed, 'utf8');
  const shell = join(workspace.dir(), `shell-${name}`);
  writeFileSync(
    shell,
    `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;display:block}</style><iframe src="${name}"></iframe>`,
    'utf8',
  );
  await target.goto(`file://${shell}`);
  return (await (await target.waitForSelector('iframe')).contentFrame()) as Frame;
}

for (const locale of ['en', 'vi'] as const) {
  for (const [width, height] of [
    [390, 844],
    [768, 1024],
    [1024, 640],
    [1440, 700],
  ] as const) {
    for (const host of [false, true]) {
      const where = host ? 'under a host' : 'on disk';
      test(`the recovery card leaves Save reachable at ${width} px, ${locale}, ${where}`, async ({
        browser,
      }) => {
        const session = await offlineContext(browser, { viewport: { width, height } });
        const target = session.page;
        target.on('dialog', (dialog) => void dialog.accept());
        counter += 1;
        const name = `card-${counter}.html`;
        const source = spec();
        source.meta.locale = locale;
        const html = compileEditable(source, { editorCompiler: bundle }).html;
        writeFileSync(join(workspace.dir(), name), html, 'utf8');
        const show = async (): Promise<Page | Frame> => {
          if (host) return hosted(target, html, name);
          await target.goto(`file://${join(workspace.dir(), name)}`);
          return target;
        };
        let page = await show();
        await page.locator('.ak-ed-bar [data-action="edit"]').click();
        await page.locator('.ak-ed-doc [data-block-id="intro"]').click();
        await target.keyboard.press('End');
        await target.keyboard.type(' Unsaved.');
        await expect(page.locator('.ak-ed-status')).toHaveAttribute('data-draft', 'saved');
        page = await show();
        const recovery = page.locator('.ak-ed-recover');
        await expect(recovery).toBeVisible();
        if (host) await expect(recovery).toHaveClass(/ak-ed-recover--docked/u);
        // Read has the short toolbar, Edit the tall one; the card clears both.
        for (const mode of ['read', 'edit']) {
          if (mode === 'edit') await page.locator('.ak-ed-bar [data-action="edit"]').click();
          await expect(recovery).toBeVisible();
          await expect
            .poll(
              () =>
                page.locator('.ak-ed-bar').evaluate((bar) =>
                  [...bar.querySelectorAll('button')].flatMap((control) => {
                    const box = control.getBoundingClientRect();
                    if (box.width === 0 || getComputedStyle(control).visibility !== 'visible')
                      return [];
                    const hit = document.elementFromPoint(
                      box.x + box.width / 2,
                      box.y + box.height / 2,
                    );
                    return hit?.closest('.ak-ed-recover')
                      ? [control.dataset.action ?? control.textContent]
                      : [];
                  }),
                ),
              { message: `buttons under the card in ${mode}` },
            )
            .toEqual([]);
          await expect(page.locator('.ak-ed-save')).toBeInViewport({ ratio: 1 });
          const card = await recovery.boundingBox();
          const bar = await page.locator('.ak-ed-bar').boundingBox();
          expect((card?.y ?? 0) + (card?.height ?? 0)).toBeLessThanOrEqual(bar?.y ?? 0);
        }
        await session.context.close();
      });
    }
  }
}
