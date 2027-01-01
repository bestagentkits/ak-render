import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import {
  buildDeckEditorCompiler,
  buildEditorCompiler,
} from '../../scripts/editor-compiler-bundle.mjs';
import {
  createMemoryBackend,
  createSnapshot,
  exportHistory,
} from '../../src/document/local-history.js';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import type { JsonValue } from '../../src/json.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { STUDIO_STRINGS } from '../../src/studio/docs/docs-studio-strings.js';
import { refuseEntries } from '../unit/read-only-folder.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('docs-studio');
let bundle: string;
let deckCompiler: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
  deckCompiler = await buildDeckEditorCompiler();
});

const DOCUMENT_ID = 'quarterly-report';

const report = (text: string) => ({
  version: 1,
  meta: { title: 'Quarterly report', locale: 'en' },
  blocks: [
    { type: 'hero', id: 'top', title: 'Quarterly report' },
    { type: 'text', id: 'intro', text },
    { type: 'text', id: 'extra', text: 'A paragraph to remove.' },
    { type: 'kpi', id: 'numbers', items: [{ label: 'Imports', value: '1,204' }] },
    {
      type: 'tabs',
      id: 'detail',
      items: [
        { title: 'North', blocks: [{ type: 'text', id: 'north', text: 'North is ahead.' }] },
        { title: 'South', blocks: [{ type: 'text', id: 'south', text: 'South is flat.' }] },
      ],
    },
  ],
});

/** An editable page as the editor exports it, carrying three named versions. */
async function offlinePage(): Promise<string> {
  const backend = createMemoryBackend();
  let head: string | null = null;
  for (const [index, name] of ['first draft', 'reviewed', 'approved'].entries()) {
    const made = await createSnapshot(backend, {
      documentId: DOCUMENT_ID,
      baseRevision: head,
      spec: report(`Revenue note ${name}.`) as unknown as JsonValue,
      name,
      actor: { kind: 'person', name: 'Lan' },
      at: `2026-12-0${index + 1}T10:00:00Z`,
    });
    if (!made.ok) throw new Error(made.message);
    head = made.snapshot.id;
  }
  return compileEditable(report('Revenue note approved.'), {
    editorCompiler: bundle,
    documentId: DOCUMENT_ID,
    editableHistory: (await exportHistory(backend, DOCUMENT_ID)) as unknown as JsonValue,
  }).html;
}

async function withStudio(
  name: string,
  task: (context: { page: Page; studio: DocsStudio; root: string }) => Promise<void>,
  page: Page,
) {
  const root = join(workspace.dir(), name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const studio = await startDocsStudio({ root, editorCompiler: bundle, deckCompiler });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.goto(studio.url);
    await task({ page, studio, root });
    expect(errors).toEqual([]);
  } finally {
    await studio.close();
  }
}

async function importPage(page: Page, root: string): Promise<void> {
  const file = join(root, '..', `${test.info().testId}.html`);
  writeFileSync(file, await offlinePage());
  await page.locator('#import-file').setInputFiles({
    name: 'quarterly.html',
    mimeType: 'text/html',
    buffer: readFileSync(file),
  });
  await expect(page.locator('#title')).toHaveText('Quarterly report');
}

// A choice still loading has a frame of its own, out of sight.
const editor = (page: Page) => page.frameLocator('#frame-host iframe:not(.loading)');

async function deleteBlock(page: Page, id: string): Promise<void> {
  const frame = editor(page);
  // A document opens ready to write in.
  await expect(frame.getByRole('button', { name: 'Edit', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await frame.locator(`.ak-ed-doc [data-block-id="${id}"]`).click();
  await frame.getByRole('button', { name: 'Delete block' }).click();
}

const embedded = (html: string, id: string) =>
  JSON.parse(
    new RegExp(`<script type="application/json" id="${id}">([^<]*)</script>`).exec(html)?.[1] ??
      'null',
  );

test('offline page to Studio to editable page, widgets and chosen history intact', async ({
  page,
}) => {
  await withStudio(
    'round-trip',
    async ({ root }) => {
      await importPage(page, root);
      const file = join(root, 'quarterly.yaml');
      // Studio owns history, so the framed editor offers none of its own.
      await expect(editor(page).getByRole('button', { name: 'Save', exact: true })).toBeVisible();
      await expect(editor(page).getByRole('button', { name: 'History' })).toBeHidden();

      // One theme button drives the app and the framed page, not the document.
      const written = readFileSync(file, 'utf8');
      for (let turn = 0; turn < 2; turn += 1) {
        await page.getByRole('button', { name: 'Theme' }).click();
        const scheme = await page.locator('html').getAttribute('data-theme');
        await expect(editor(page).locator('html')).toHaveAttribute('data-theme', scheme ?? '');
      }
      expect(readFileSync(file, 'utf8')).toBe(written);

      await deleteBlock(page, 'extra');
      await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
      await expect
        .poll(() => parse(readFileSync(file, 'utf8')).blocks.map((b: { id: string }) => b.id))
        .toEqual(['top', 'intro', 'numbers', 'detail']);

      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const dialog = page.locator('#export-dialog');
      await dialog.getByRole('radio', { name: /^Editable copy/ }).check();
      await dialog.getByRole('radio', { name: /versions I tick/ }).check();
      await dialog.getByRole('checkbox', { name: /first draft/ }).check();
      await dialog.getByRole('checkbox', { name: /approved/ }).check();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        dialog.locator('button[type="submit"]').click(),
      ]);
      const out = join(root, 'exported.html');
      await download.saveAs(out);
      const html = readFileSync(out, 'utf8');
      expect(
        embedded(html, 'ak-edit-history').snapshots.map(
          (record: { meta: { name: string } }) => record.meta.name,
        ),
      ).toEqual(['first draft', 'approved']);
      expect(embedded(html, 'ak-edit-source').blocks.map((b: { type: string }) => b.type)).toEqual([
        'hero',
        'text',
        'kpi',
        'tabs',
      ]);

      // The exported file works on its own, with no server.
      const offline = await page.context().newPage();
      const errors: string[] = [];
      offline.on('pageerror', (error) => errors.push(error.message));
      await offline.goto(`file://${out}`);
      await expect(offline.locator('#ak-main-content')).toContainText('1,204');
      await offline.getByRole('tab', { name: 'South' }).click();
      await expect(offline.getByText('South is flat.')).toBeVisible();
      await expect(offline.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
      await expect(offline.getByRole('button', { name: 'History' })).toBeVisible();
      expect(errors).toEqual([]);
      await offline.close();
    },
    page,
  );
});

test('an outside edit turns Save into an explicit choice, and keys drive the list', async ({
  page,
}) => {
  await withStudio(
    'conflict',
    async ({ root }) => {
      await importPage(page, root);
      const file = join(root, 'quarterly.yaml');
      await deleteBlock(page, 'extra');
      const outside = `# outside\n${readFileSync(file, 'utf8').replace('approved.', 'changed outside.')}`;
      writeFileSync(file, outside);
      await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
      const question = editor(page).getByRole('alertdialog');
      await expect(question).toBeVisible();
      await question.getByRole('button', { name: 'Cancel' }).click();
      expect(readFileSync(file, 'utf8')).toBe(outside);
      await expect(page.locator('#banner')).toBeVisible(soon);

      await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
      await question.getByRole('button', { name: 'Overwrite' }).click();
      await expect.poll(() => readFileSync(file, 'utf8')).not.toContain('A paragraph to remove.');
      expect(readFileSync(file, 'utf8')).toContain('# outside');

      await page.locator('#title').click();
      await page.keyboard.press('/');
      await expect(page.locator('#q')).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(page.locator('.doc').first()).toBeFocused();
    },
    page,
  );
});

const SHOTS = process.env.AK_DOCS_SHOTS;

test('Vietnamese shell by keyboard: screenshots, axe, replace and recover', async ({ browser }) => {
  const context = await browser.newContext({ locale: 'vi-VN' });
  const page = await context.newPage();
  await withStudio(
    'vietnamese',
    async ({ root }) => {
      const shoot = async (name: string) => {
        if (SHOTS === undefined) return;
        for (const width of [390, 1024, 1440]) {
          for (const scheme of ['light', 'dark'] as const) {
            await page.setViewportSize({ width, height: 844 });
            await page.emulateMedia({ colorScheme: scheme });
            await page.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.png`) });
          }
        }
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.emulateMedia({ colorScheme: 'light' });
      };
      const axe = async () => {
        const found = await new AxeBuilder({ page }).exclude('iframe').analyze();
        expect(found.violations.map((item) => `${item.id} ${item.nodes[0]?.target}`)).toEqual([]);
      };

      await expect(page.locator('#new')).toHaveText('Tài liệu mới');
      await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
      await axe();
      await shoot('empty');

      // Create a document with the keyboard alone.
      await page.locator('#new').focus();
      await page.keyboard.press('Enter');
      await page.keyboard.type('Báo cáo quý');
      await axe();
      await page.keyboard.press('Enter');
      const file = join(root, 'bao-cao-quy.yaml');
      await expect(page.locator('#title')).toHaveText('Báo cáo quý');
      expect(parse(readFileSync(file, 'utf8')).meta.locale).toBe('vi');
      await expect(editor(page).locator('[data-ak-theme-toggle]')).toBeHidden();
      await expect(editor(page).getByRole('button', { name: 'Lịch sử' })).toHaveCount(0);
      await axe();
      await shoot('open');

      await page.locator('#history-toggle').focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#revisions li')).toContainText(['Phiên bản đầu tiên']);
      await expect(page.locator('#revisions')).not.toContainText(/person|system|r-[a-z0-9]{6}/);
      await axe();
      await shoot('history');
      await page.keyboard.press('Escape');

      // A broken file is replaced with one click and a consent.
      writeFileSync(file, 'version: 1\nblocks: [\n');
      const replace = page.getByRole('button', { name: 'Ghi đè tệp' });
      await expect(replace).toBeVisible();
      await shoot('broken');
      await replace.click();
      await page.locator('#confirm-yes').click();
      await expect.poll(() => readFileSync(file, 'utf8')).toContain('Báo cáo quý');

      // A damaged history record is recovered only on request.
      const revisions = join(root, '.ak-docs/bao-cao-quy.yaml/revisions');
      const newest = readdirSync(revisions).sort().at(-1) as string;
      writeFileSync(join(revisions, newest), '{');
      writeFileSync(file, readFileSync(file, 'utf8').replace('Bắt đầu', 'Đã sửa'));
      const recover = page.getByRole('button', { name: 'Khôi phục lịch sử' });
      await expect(recover).toBeVisible();
      await recover.click();
      await page.locator('#confirm-yes').click();
      await expect(page.locator('#banner')).toBeHidden();
      // The poll can hide the banner before the reopen; Write marks its end.
      await expect(page.locator('#write')).toBeVisible();

      // On a phone the list gives way to the open document.
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('#sidebar')).toBeHidden();
      await page.locator('#list-toggle').focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#q')).toBeFocused();
      await shoot('list');
    },
    page,
  );
  await context.close();
});

test('a file that never validated gets a plain explanation in both languages', async ({ page }) => {
  await withStudio(
    'never-valid',
    async ({ root }) => {
      writeFileSync(join(root, 'bad.yaml'), 'version: 1\nblocks:\n  - type: nope\n');
      writeFileSync(join(root, 'two.yaml'), 'version: 1\nblocks: []\n---\nversion: 1\n');
      await page.reload();
      await page.getByRole('button', { name: /bad\.yaml/ }).click();
      const panel = page.locator('#problem');
      await expect(panel).toContainText('bad.yaml cannot be opened');
      await expect(panel).toContainText('“nope”');
      await expect(panel).toContainText('Reload');
      await expect(page.locator('#banner')).toBeHidden();
      await expect(page.locator('#frame-host iframe')).toHaveCount(0);

      await page.locator('#language').click();
      await expect(panel).toContainText('Không mở được bad.yaml');
      await expect(panel).toContainText('loại khối “nope”');

      // The parser's own English is a detail, never the sentence itself.
      await page.getByRole('button', { name: /two\.yaml/ }).click();
      await expect(panel.locator('#problem-text')).toContainText('nhiều hơn một tài liệu');
      await expect(panel.locator('#problem-text')).not.toContainText('YAMLException');
      await expect(panel.locator('#problem-text')).not.toContainText('invalid YAML');
      await expect(panel.locator('details')).toContainText('invalid YAML');

      // Fixing the file and reloading opens it.
      await page.getByRole('button', { name: /bad\.yaml/ }).click();
      // Its own problem is on screen before the file is fixed.
      await expect(panel.locator('#problem-text')).not.toContainText('nhiều hơn một tài liệu');
      await expect(page.locator('#path')).toHaveText('bad.yaml');
      writeFileSync(
        join(root, 'bad.yaml'),
        'version: 1\nmeta: { title: Fixed }\nblocks:\n  - { type: text, text: ok }\n',
      );
      // The next look at the folder may open it before the button is reached.
      await panel
        .getByRole('button', { name: 'Tải lại từ đĩa' })
        .click({ timeout: 1000 })
        .catch(() => {});
      await expect(editor(page).locator('#ak-main-content')).toContainText('ok');
      await expect(panel).toBeHidden();
    },
    page,
  );
});

test('opening a document takes no typing until the person asks to write', async ({ page }) => {
  await withStudio(
    'focus',
    async ({ root }) => {
      await importPage(page, root);
      const file = join(root, 'quarterly.yaml');
      const before = readFileSync(file, 'utf8');
      await expect(editor(page).getByRole('button', { name: 'Edit', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const write = page.getByRole('button', { name: 'Write', exact: true });
      await expect(write).toBeFocused();
      await page.keyboard.type('zz');
      await page.keyboard.press('/');
      await expect(page.locator('#q')).toBeFocused();
      await expect(editor(page).locator('.ak-ed-doc')).not.toContainText('zz');
      await expect(editor(page).getByRole('button', { name: 'Save', exact: true })).toBeDisabled();

      await write.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.type(' Added by keyboard.');
      await expect(editor(page).locator('.ak-ed-doc')).toContainText('Added by keyboard.');
      expect(readFileSync(file, 'utf8')).toBe(before);
    },
    page,
  );
});

test('on a phone the document list never strands keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await withStudio(
    'phone-list',
    async ({ root }) => {
      await importPage(page, root);
      const sidebar = page.locator('#sidebar');
      const toggle = page.locator('#list-toggle');
      const openList = async () => {
        await toggle.focus();
        await page.keyboard.press('Enter');
        await expect(sidebar).toBeVisible();
      };
      /** Whether the focused control is the thing painted where it sits. */
      const seen = () =>
        page.evaluate(() => {
          const node = document.activeElement as HTMLElement;
          const box = node.getBoundingClientRect();
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return box.height > 0 && (hit === node || node.contains(hit));
        });

      await openList();
      await page.keyboard.press('Escape');
      await expect(sidebar).toBeHidden();
      await expect(toggle).toBeFocused();

      await openList();
      for (let step = 0; step < 12 && (await sidebar.isVisible()); step += 1) {
        expect(await seen(), `tab stop ${step}`).toBe(true);
        await page.keyboard.press('Tab');
      }
      await expect(sidebar).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(sidebar).toBeHidden();
    },
    page,
  );
});

for (const lang of ['en', 'vi'] as const) {
  test(`a failed open gives the open document its controls back (${lang})`, async ({ page }) => {
    await withStudio(
      `controls-back-${lang}`,
      async ({ root }) => {
        writeFileSync(join(root, 'a.yaml'), JSON.stringify(report('First.')));
        writeFileSync(join(root, 'b.yaml'), JSON.stringify(report('Second.')));
        await page.reload();
        if (lang === 'vi') await page.locator('#language').click();
        await page.locator('.doc').filter({ hasText: 'a.yaml' }).click();
        // The open has finished, its list included, before the other file goes.
        await expect(page.locator('#write')).toBeFocused();
        await page.waitForLoadState('networkidle');
        rmSync(join(root, 'b.yaml'));
        await page.locator('.doc').filter({ hasText: 'b.yaml' }).click();
        await expect(page.locator('#toast')).toBeVisible();
        await expect(page.locator('#path')).toHaveText('a.yaml');
        for (const control of ['#write', '#history-toggle', '#export', '#rename']) {
          await expect(page.locator(control)).toBeVisible();
          await expect(page.locator(control)).toBeEnabled();
        }
        await page.locator('#write').click();
        await page.keyboard.type('Still here ');
        await expect(editor(page).locator('body')).toContainText('Still here');
      },
      page,
    );
  });
}

test('opening, editing and saving a local file asks nothing beyond Studio', async ({ page }) => {
  const asked: string[] = [];
  const sent: string[] = [];
  page.context().on('request', (request) => asked.push(request.url()));
  // Studio serves from this process, so what it asks of others would show here.
  const real = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    sent.push(String(input instanceof Request ? input.url : input));
    return real(input, init);
  };
  try {
    await withStudio(
      'own-address',
      async ({ root, studio }) => {
        const file = join(root, 'a.yaml');
        writeFileSync(file, JSON.stringify(report('First.')));
        await page.reload();
        await page.locator('.doc').filter({ hasText: 'a.yaml' }).click();
        await deleteBlock(page, 'extra');
        await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => readFileSync(file, 'utf8')).not.toContain('A paragraph to remove.');
        await page.locator('#history-toggle').click();
        await expect(page.locator('.rev')).toHaveCount(2);
        await page.waitForLoadState('networkidle');
        const own = new URL(studio.url).origin;
        expect(asked.length).toBeGreaterThan(5);
        // Addresses that never leave the browser carry their scheme, not a host.
        expect(
          asked.filter((url) => !/^(data|blob|about):/.test(url) && new URL(url).origin !== own),
        ).toEqual([]);
        expect(sent).toEqual([]);
      },
      page,
    );
  } finally {
    globalThis.fetch = real;
  }
});

for (const when of ['before', 'after'] as const) {
  test(`a second choice fails and the file on screen stays named, held reply ${when}`, async ({
    page,
  }) => {
    await withStudio(
      `second-choice-${when}`,
      async ({ root }) => {
        const titled = (title: string) => {
          const spec = report('Words.');
          const blocks = spec.blocks.map((block) =>
            block.type === 'hero' ? { ...block, title } : block,
          );
          return JSON.stringify({ ...spec, meta: { title, locale: 'en' }, blocks });
        };
        for (const name of ['a', 'b', 'c']) {
          writeFileSync(join(root, `${name}.yaml`), titled(`Doc ${name.toUpperCase()}`));
        }
        await page.reload();
        const pick = (name: string) => page.locator('.doc').filter({ hasText: name }).click();
        await pick('c.yaml');
        await expect(page.locator('#write')).toBeFocused();
        await page.waitForLoadState('networkidle');
        const idOf = async (name: string) =>
          (await page.locator('.doc').filter({ hasText: name }).getAttribute('data-id')) as string;
        const ids = { a: await idOf('a.yaml'), b: await idOf('b.yaml') };
        // Holds the second request about the next file: its page is mounted by then.
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let reached = () => {};
        const waiting = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let fail = () => {};
        const failing = new Promise<void>((resolve) => {
          fail = resolve;
        });
        let asked = 0;
        await page.route('**/api/document?id=*', async (route) => {
          const id = new URL(route.request().url()).searchParams.get('id');
          if (id === ids.b) {
            await failing;
            await route.fulfill({ status: 500, json: { message: 'b cannot be read' } });
            return;
          }
          if (id === ids.a && ++asked === 2) {
            reached();
            await gate;
          }
          await route.continue();
        });
        await pick('a.yaml');
        await waiting;
        await pick('b.yaml');
        if (when === 'before') release();
        fail();
        await expect(page.locator('#toast')).toBeVisible();
        release();
        await expect(page.locator('#title')).toHaveText('Doc C');
        await expect(page.locator('#path')).toHaveText('c.yaml');
        await expect(editor(page).locator('h1').first()).toHaveText('Doc C');
        await expect(page.locator('.doc[aria-current="true"]')).toContainText('c.yaml');
        await expect(page.locator('#write')).toBeVisible();
        writeFileSync(join(root, 'c.yaml'), titled('Changed outside'));
        await expect(page.locator('#banner-text')).toContainText('c.yaml');
      },
      page,
    );
  });
}

test('the list says a never-opened invalid file needs a fix', async ({ page }) => {
  await withStudio(
    'list-state',
    async ({ root }) => {
      const file = join(root, 'bad.yaml');
      writeFileSync(file, 'version: 1\nmeta: { title: Bad }\nblocks:\n  - type: nope\n');
      writeFileSync(
        join(root, 'good.yaml'),
        'version: 1\nmeta: { title: Good }\nblocks:\n  - { type: text, text: ok }\n',
      );
      await page.reload();
      const bad = page.getByRole('button', { name: /bad\.yaml/ });
      await expect(bad).toContainText('needs a fix');
      await expect(bad).not.toContainText('not opened yet');
      await expect(page.getByRole('button', { name: /good\.yaml/ })).toContainText(
        'not opened yet',
      );
      await page.locator('#language').click();
      await expect(bad).toContainText('cần sửa lỗi');

      writeFileSync(
        file,
        'version: 1\nmeta: { title: Fixed now }\nblocks:\n  - { type: text, text: ok }\n',
      );
      await page.reload();
      await expect(bad).toContainText('chưa mở lần nào');
    },
    page,
  );
});

/** What an element says up front: everything but its technical detail. */
const upFront = (page: Page, selector: string) =>
  page.locator(selector).evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const detail of copy.querySelectorAll('details')) detail.remove();
    return copy.textContent ?? '';
  });
const ENGLISH =
  /invalid YAML|already exists|editable page|cannot be read|unknown block|refused|denied/i;

test('banners explain a broken or damaged file in Vietnamese, parser text aside', async ({
  page,
}) => {
  await withStudio(
    'banners',
    async ({ root }) => {
      const file = join(root, 'report.yaml');
      const good = 'version: 1\nmeta: { title: Report }\nblocks:\n  - { type: text, text: ok }\n';
      writeFileSync(file, good);
      await page.evaluate(() => localStorage.setItem('ak-docs-lang', 'vi'));
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('ok');

      writeFileSync(file, 'version: 1\nblocks: [\n');
      const banner = page.locator('#banner');
      await expect(banner).toContainText('có lỗi ở dòng');
      expect(await upFront(page, '#banner')).not.toMatch(ENGLISH);
      await expect(banner.locator('details')).toContainText('invalid YAML');

      writeFileSync(file, good.replace('type: text, text: ok', 'type: nope'));
      await expect(banner).toContainText('loại khối “nope”');
      expect(await upFront(page, '#banner')).not.toMatch(ENGLISH);

      const revisions = join(root, '.ak-docs/report.yaml/revisions');
      writeFileSync(join(revisions, readdirSync(revisions).sort().at(-1) as string), '{');
      writeFileSync(file, 'version: 1\nblocks: [\n');
      await page.reload();
      await expect(banner).toContainText('Không đọc được bản ghi lịch sử');
      await expect(banner).toContainText('có lỗi ở dòng');
      expect(await upFront(page, '#banner')).not.toMatch(ENGLISH);
      await expect(banner.locator('details')).toContainText('invalid YAML');
    },
    page,
  );
});

test('no server English reaches a Vietnamese reader outside the technical detail', async ({
  page,
}) => {
  await withStudio(
    'raw-text',
    async ({ root }) => {
      writeFileSync(
        join(root, 'a.yaml'),
        'version: 1\nmeta: { title: A }\nblocks:\n  - { type: text, text: ok }\n',
      );
      await page.evaluate(() => localStorage.setItem('ak-docs-lang', 'vi'));
      await page.reload();
      await expect(page.locator('#title')).toHaveText('A');
      const toast = page.locator('#toast');

      await page.locator('#new').click();
      await page.locator('#name-form input[name="path"]').fill('a.yaml');
      await page.locator('#name-submit').click();
      const dialog = page.locator('#name-dialog');
      await expect(dialog.locator('details')).toContainText('already exists');
      expect(await upFront(page, '#name-error')).toBe('Đã có tệp cùng tên.');
      await page.keyboard.press('Escape');

      await page.locator('#import-file').setInputFiles({
        name: 'plain.html',
        mimeType: 'text/html',
        buffer: Buffer.from('<p>hello</p>'),
      });
      await expect(toast).toContainText('Không nhập được');
      expect(await upFront(page, '#toast')).not.toMatch(ENGLISH);
      await expect(toast.locator('details')).toContainText('editable page');

      const refuse = (pattern: string) =>
        page.route(pattern, (route) =>
          route.fulfill({
            status: 422,
            contentType: 'application/json',
            body: JSON.stringify({ status: 'error', message: 'compile refused the page' }),
          }),
        );
      await refuse('**/api/export?*');
      let downloads = 0;
      page.on('download', () => {
        downloads += 1;
      });
      await page.locator('#export').click();
      await page.locator('#export-form button[type="submit"]').click();
      await expect(toast).toContainText('Đã có lỗi xảy ra');
      await expect(toast.locator('details')).toContainText('compile refused');
      expect(downloads).toBe(0);
      await page.keyboard.press('Escape');

      await refuse('**/api/view?*');
      await page.locator('#history-toggle').click();
      await page.getByRole('button', { name: 'Xem trước', exact: true }).first().click();
      const preview = page.locator('#preview-dialog');
      await expect(preview.locator('#preview-problem')).toContainText('Đã có lỗi xảy ra');
      await expect(preview.locator('#preview-problem details')).toContainText('compile refused');
      await expect(preview.locator('#preview')).toBeHidden();
      await page.keyboard.press('Escape');

      await refuse('**/page/*');
      await page.reload();
      const panel = page.locator('#problem');
      await expect(panel).toContainText('Không mở được a.yaml');
      expect(await upFront(page, '#problem')).not.toMatch(ENGLISH);
      await expect(panel.locator('details')).toContainText('compile refused');
      await expect(page.locator('#frame-host iframe')).toHaveCount(0);
    },
    page,
  );
});

test('a history damaged while its page is loading still offers recovery', async ({ page }) => {
  await withStudio(
    'damaged-midway',
    async ({ root }) => {
      const file = join(root, 'report.yaml');
      const good = 'version: 1\nmeta: { title: Report }\nblocks:\n  - { type: text, text: ok }\n';
      writeFileSync(file, good);
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('ok');

      // The document is clean when asked about, and damaged when its page is built.
      await page.route('**/page/*', (route) => {
        const revisions = join(root, '.ak-docs/report.yaml/revisions');
        writeFileSync(join(revisions, readdirSync(revisions).sort().at(-1) as string), '{');
        writeFileSync(file, good.replace('text: ok', 'text: changed'));
        return route.continue();
      });
      await page.reload();
      await expect(page.getByRole('button', { name: 'Recover history' })).toBeVisible();
      await expect(page.locator('#problem')).toBeHidden();
      await expect(page.locator('#frame-host iframe')).toHaveCount(0);
    },
    page,
  );
});

const TWIN = [
  'version: 1',
  'meta: { title: Twin }',
  'blocks:',
  '  - { type: text, id: keep, text: Stays here. }',
  '  - { type: text, id: drop, text: A paragraph to remove. }',
  '',
].join('\n');

/** A second file and history that claim the same document id, as a copy does. */
function copyWithHistory(root: string, from: string, to: string): void {
  cpSync(join(root, from), join(root, to));
  cpSync(join(root, '.ak-docs', from), join(root, '.ak-docs', to), { recursive: true });
}

const save = (page: Page) =>
  editor(page).getByRole('button', { name: 'Save', exact: true }).click();

test('of two documents claiming one id, the one clicked is opened and saved', async ({ page }) => {
  await withStudio(
    'twins',
    async ({ root }) => {
      writeFileSync(join(root, 'a.yaml'), TWIN);
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('Stays here.');
      copyWithHistory(root, 'a.yaml', 'b.yaml');
      await page.reload();
      await expect(page.locator('.doc')).toHaveCount(2);

      await page.getByRole('button', { name: /b\.yaml/ }).click();
      await expect(page.locator('#path')).toHaveText('b.yaml');
      await deleteBlock(page, 'drop');
      await save(page);
      await expect
        .poll(() => readFileSync(join(root, 'b.yaml'), 'utf8'))
        .not.toContain('A paragraph to remove.');
      expect(readFileSync(join(root, 'a.yaml'), 'utf8')).toBe(TWIN);
      await expect(page.locator('#banner')).toBeHidden();
    },
    page,
  );
});

test('a copy made while its original is open does not strand the save', async ({ page }) => {
  await withStudio(
    'twin-later',
    async ({ root }) => {
      writeFileSync(join(root, 'a.yaml'), TWIN);
      await page.reload();
      await deleteBlock(page, 'drop');
      copyWithHistory(root, 'a.yaml', 'b.yaml');
      await save(page);
      await expect
        .poll(() => readFileSync(join(root, 'a.yaml'), 'utf8'))
        .not.toContain('A paragraph to remove.');
      expect(readFileSync(join(root, 'b.yaml'), 'utf8')).toBe(TWIN);
      await page.locator('#history-toggle').click();
      await expect(page.locator('#revisions li')).toHaveCount(2);
    },
    page,
  );
});

test('a wrong id file is repaired and the document opens and saves as before', async ({ page }) => {
  await withStudio(
    'wrong-id',
    async ({ root }) => {
      writeFileSync(join(root, 'a.yaml'), TWIN);
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('Stays here.');
      const noted = join(root, '.ak-docs/a.yaml/id');
      const before = readFileSync(noted, 'utf8');
      writeFileSync(noted, 'doc-somebody-else\n');
      await page.reload();
      await deleteBlock(page, 'drop');
      await save(page);
      await expect
        .poll(() => readFileSync(join(root, 'a.yaml'), 'utf8'))
        .not.toContain('A paragraph to remove.');
      expect(readFileSync(noted, 'utf8')).toBe(before);
      await expect(page.locator('#banner')).toBeHidden();
      await expect(page.locator('#problem')).toBeHidden();
    },
    page,
  );
});

const PLAIN =
  'version: 1\nmeta: { title: Plain }\nblocks:\n  - { type: text, id: body, text: Words. }\n';

async function vietnamese(page: Page): Promise<void> {
  await page.evaluate(() => localStorage.setItem('ak-docs-lang', 'vi'));
  await page.reload();
}

test('the page that could not be built is re-worded with the language', async ({ page }) => {
  await withStudio(
    'reword',
    async ({ root }) => {
      writeFileSync(join(root, 'a.yaml'), PLAIN);
      await page.route('**/page/*', (route) =>
        route.fulfill({ status: 422, contentType: 'application/json', body: '{"message":"no"}' }),
      );
      await page.reload();
      const panel = page.locator('#problem');
      await expect(panel).toContainText('Something went wrong');
      await page.locator('#language').click();
      await expect(panel).toContainText('Đã có lỗi xảy ra');
      await expect(panel).not.toContainText('Something went wrong');
    },
    page,
  );
});

test('the editor speaks the shell language without giving the file a locale', async ({ page }) => {
  await withStudio(
    'editor-language',
    async ({ root }) => {
      const file = join(root, 'a.yaml');
      writeFileSync(file, PLAIN);
      await vietnamese(page);
      const frame = editor(page);
      await expect(frame.getByRole('button', { name: 'Lưu', exact: true })).toBeVisible();
      await page.locator('#language').click();
      await expect(frame.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
      await expect(page.locator('#language')).toBeFocused();
      expect(readFileSync(file, 'utf8')).toBe(PLAIN);
    },
    page,
  );
});

test('a file fixed outside the Studio opens by itself', async ({ page }) => {
  await withStudio(
    'fixed-outside',
    async ({ root }) => {
      const file = join(root, 'a.yaml');
      writeFileSync(file, PLAIN.replace('type: text', 'type: nope'));
      await page.reload();
      await expect(page.locator('#problem')).toBeVisible();
      writeFileSync(file, PLAIN);
      await expect(editor(page).locator('.ak-ed-doc [data-block-id="body"]')).toBeVisible();
      await expect(page.locator('#problem')).toBeHidden();
    },
    page,
  );
});

test('a deck Studio cannot draw says what to run, and opens once it can', async ({ page }) => {
  const root = join(workspace.dir(), 'decks');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const file = join(root, 'talk.yaml');
  const deck = (slides: string) =>
    `kind: deck\nversion: 1\nmeta: { title: Talk }\nslides:${slides}\n`;
  writeFileSync(
    file,
    deck(
      '\n  - layout: title-content\n    objects: [{ type: block, slot: body, block: { type: point-cloud-3d, src: gone.csv, summary: Points. } }]',
    ),
  );
  const studio = await startDocsStudio({ root, deckCompiler });
  try {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(studio.url);
    const next = page.locator('#problem-next');
    await expect(next).toContainText('No page can be made of this deck');
    await expect(next).toContainText(`ak-render validate ${file}`);
    await expect(next).toContainText('ak-render document patch');
    await expect(next).not.toContainText('--out');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);

    writeFileSync(file, deck(' none'));
    await page.locator('#problem-reload').click();
    await expect(page.locator('#problem-text')).toContainText('slides');
    await expect(next).toContainText(`ak-render validate ${file}`);
    await expect(next).not.toContainText('document patch');

    writeFileSync(
      file,
      deck('\n  - layout: title-content\n    objects: [{ type: text, slot: title, text: One }]'),
    );
    await page.locator('#problem-reload').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(1);
    await expect(page.locator('#problem')).toBeHidden();
  } finally {
    await studio.close();
  }
});

test('a deleted deck names the command that brings it back and no button', async ({ page }) => {
  await withStudio(
    'deleted-deck',
    async ({ root }) => {
      const file = join(root, 'talk.yaml');
      writeFileSync(
        file,
        'kind: deck\nversion: 1\nmeta: { title: Talk }\nslides:\n  - { id: one, layout: title-content, objects: [] }\n',
      );
      await page.reload();
      const panel = page.locator('#problem');
      await expect(editor(page).locator('.ak-de-slide')).toHaveCount(1);
      rmSync(file);
      for (const [language, gone] of [
        ['en', 'is no longer there'],
        ['vi', 'Không còn thấy'],
      ] as const) {
        await page.evaluate((value) => localStorage.setItem('ak-docs-lang', value), language);
        await page.reload();
        await expect(panel).toContainText(gone);
        await expect(panel).toContainText('ak-render document restore');
        await expect(panel).not.toContainText(/Replace file|Ghi đè tệp|--confirm/u);
      }
      // Its name stays held, and a deck has no button that replaces its file.
      for (const [language, says] of [
        ['en', 'run the command shown there'],
        ['vi', 'chạy lệnh hiện ở đó'],
      ] as const) {
        await page.evaluate((value) => localStorage.setItem('ak-docs-lang', value), language);
        await page.reload();
        await page.locator('#new').click();
        await page.locator('#name-form input[name="path"]').fill('talk.yaml');
        await page.locator('#name-submit').click();
        await expect(page.locator('#name-error')).toContainText(says);
        await expect(page.locator('#name-error')).not.toContainText(/Replace file|Ghi đè tệp/u);
      }
    },
    page,
  );
});

test('a damaged deck whose file is gone says to bring a file back first', async ({ page }) => {
  await withStudio(
    'damaged-deck',
    async ({ root }) => {
      const file = join(root, 'talk.yaml');
      const deck = (title: string) =>
        `kind: deck\nversion: 1\nmeta: { title: ${title} }\nslides:\n  - { id: one, layout: title-content, objects: [] }\n`;
      const panel = page.locator('#problem');
      for (const title of ['One', 'Two']) {
        writeFileSync(file, deck(title));
        await page.reload();
        await expect(editor(page).locator('.ak-de-slide')).toHaveCount(1);
      }
      const [history] = readdirSync(join(root, '.ak-docs'));
      const revisions = join(root, '.ak-docs', history as string, 'revisions');
      const newest = readdirSync(revisions).sort().at(-1) as string;
      writeFileSync(join(revisions, newest), '{broken');
      rmSync(file);
      for (const [language, first] of [
        ['en', 'copy that file to talk.yaml'],
        ['vi', 'chép tệp đó thành talk.yaml'],
      ] as const) {
        await page.evaluate((value) => localStorage.setItem('ak-docs-lang', value), language);
        await page.reload();
        await expect(panel).toContainText(first);
        await expect(panel).toContainText('ak-render document export');
        await expect(panel).toContainText('ak-render document recover');
      }
    },
    page,
  );
});

test('an export says when damaged versions were left out', async ({ page }) => {
  await withStudio(
    'damaged-export',
    async ({ root }) => {
      const file = join(root, 'a.yaml');
      writeFileSync(file, PLAIN);
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('Words.');
      writeFileSync(file, PLAIN.replace('Words.', 'More words.'));
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('More words.');
      const revisions = join(root, '.ak-docs/a.yaml/revisions');
      writeFileSync(join(revisions, readdirSync(revisions).sort()[0] as string), '{');
      await page.locator('#export').click();
      await page.getByRole('radio', { name: /Editable copy/ }).check();
      await page.getByRole('radio', { name: 'All versions' }).check();
      const download = page.waitForEvent('download');
      await page.locator('#export-form button[type="submit"]').click();
      await download;
      await expect(page.locator('#toast')).toContainText('1 damaged version');
    },
    page,
  );
});

for (const { locale, exportLabel, lastGood, invalid, folder } of [
  {
    locale: 'en-US',
    exportLabel: 'Export',
    lastGood: 'Last good:',
    invalid: 'does not validate',
    folder: 'a folder, not a file',
  },
  {
    locale: 'vi-VN',
    exportLabel: 'Xuất',
    lastGood: 'Bản hợp lệ gần nhất:',
    invalid: 'không hợp lệ',
    folder: 'một thư mục',
  },
]) {
  test(`a refused export offers the saved versions by keyboard (${locale})`, async ({
    browser,
  }) => {
    const context = await browser.newContext({ locale, viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await withStudio(
      `refused-export-${locale}`,
      async ({ root }) => {
        const file = join(root, 'a.yaml');
        writeFileSync(file, PLAIN);
        await page.reload();
        await expect(editor(page).locator('#ak-main-content')).toContainText('Words.');
        const exportButton = page.getByRole('button', { name: exportLabel, exact: true });
        const chooser = page.locator('#export-from');

        writeFileSync(file, 'version: 1\nblocks:\n  - type: nope\n');
        await expect(page.locator('#banner')).toBeVisible(soon);
        await exportButton.focus();
        await page.keyboard.press('Enter');
        await expect(chooser).toBeVisible();
        await expect(page.locator('#export-refused')).toContainText(invalid);
        await expect(page.locator('#export-saved label').first()).toContainText(lastGood);
        await expect(page.locator('#export-saved input').first()).toBeFocused();
        // The version was saved while this test ran, so the label names the current year.
        await expect(page.locator('#export-saved label').first()).toContainText(
          String(new Date().getFullYear()),
        );
        expect(
          await page
            .locator('#export-dialog')
            .evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBe(0);
        if (SHOTS !== undefined) {
          await page.screenshot({ path: join(SHOTS, `refused-export-${locale}-390.png`) });
        }
        const download = page.waitForEvent('download');
        await page.keyboard.press('Enter');
        const saved = await (await download).path();
        expect(readFileSync(saved, 'utf8')).toContain('Words.');
        await expect(page.locator('#export-dialog')).toBeHidden();

        rmSync(file);
        mkdirSync(file);
        await expect(page.locator('#banner-text')).toContainText(folder, soon);
        await expect(page.locator('#replace')).toBeHidden();
        await exportButton.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('#export-refused')).toContainText(folder);
        const again = page.waitForEvent('download');
        await page.keyboard.press('Enter');
        await again;
      },
      page,
    );
    await context.close();
  });
}

test('a refused write is marked as a refusal for the page', async ({ page }) => {
  await withStudio(
    'refused',
    async ({ root }) => {
      writeFileSync(join(root, 'a.yaml'), PLAIN);
      await page.reload();
      await expect(editor(page).locator('#ak-main-content')).toContainText('Words.');
      await page.route('**/api/save', (route) =>
        route.fulfill({
          contentType: 'application/json',
          body: '{"status":"error","code":"WRONG_DOCUMENT","message":"x"}',
        }),
      );
      await editor(page)
        .locator('html')
        .evaluate((html) => {
          window.addEventListener('message', (event) => {
            if (event.data.type === 'ak-render:saved') html.dataset.reply = event.data.status;
          });
        });
      await editor(page).locator('.ak-ed-doc [data-block-id="body"]').click();
      await page.keyboard.type('x');
      await save(page);
      await expect(editor(page).locator('html')).toHaveAttribute('data-reply', 'refused');
    },
    page,
  );
});

test('on a phone the open list shows several documents', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await withStudio(
    'phone-rows',
    async ({ root }) => {
      for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
        writeFileSync(join(root, `${name}.yaml`), PLAIN);
      }
      await page.reload();
      await page.getByRole('button', { name: /a\.yaml/ }).click();
      await expect(page.locator('#write')).toBeVisible();
      await page.locator('#list-toggle').click();
      for (const name of ['a', 'b', 'c']) {
        await expect(
          page.getByRole('button', { name: new RegExp(`${name}\\.yaml`) }),
        ).toBeInViewport({
          ratio: 1,
        });
      }
      const shown = await page.locator('#docs').evaluate((node) => node.clientHeight);
      expect(shown).toBeGreaterThanOrEqual(170);
    },
    page,
  );
});

// A local file is looked at every three seconds: room for several looks.
const soon = { timeout: 15_000 };
const shell = STUDIO_STRINGS.en;

/** Holds the first request matching `url` until it is released. */
async function holdFirst(page: Page, url: RegExp) {
  let release = () => {};
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached = () => {};
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let used = false;
  await page.route(url, async (route) => {
    if (used) {
      await route.fallback();
      return;
    }
    used = true;
    reached();
    await open;
    await route.fallback();
  });
  return { release, waiting, answered: () => page.waitForResponse(url) };
}

const named = (title: string, text: string) => {
  const spec = report(text);
  const blocks = spec.blocks.map((block) => (block.type === 'hero' ? { ...block, title } : block));
  return JSON.stringify({ ...spec, meta: { title, locale: 'en' }, blocks });
};

/** Alpha is open with two saved versions; Beta waits in the list. */
async function alphaAndBeta(page: Page, root: string) {
  const alpha = join(root, 'alpha.yaml');
  const beta = join(root, 'beta.yaml');
  const choose = (title: string) => page.locator('.doc', { hasText: title }).click();
  const ready = (title: string) =>
    Promise.all([
      expect(page.locator('#title')).toHaveText(title),
      expect(editor(page).locator('h1').first()).toHaveText(title),
      expect(editor(page).getByRole('button', { name: 'Edit', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    ]);
  writeFileSync(alpha, named('Alpha', 'First words.'));
  writeFileSync(beta, named('Beta', 'Beta words.'));
  await page.reload();
  await choose('Beta');
  await ready('Beta');
  const betaId = new URL(page.url()).hash.slice(1);
  await choose('Alpha');
  await ready('Alpha');
  writeFileSync(alpha, named('Alpha', 'Second words.'));
  await page.reload();
  await ready('Alpha');
  const untouched = readFileSync(beta, 'utf8');
  return {
    page,
    root,
    alpha,
    beta,
    choose,
    ready,
    /** Holds Beta on its way, so it arrives only when released. */
    loadingBeta: () => holdFirst(page, new RegExp(`api/document\\?id=${betaId}`)),
    history: async () => {
      await page.locator('#history-toggle').click();
      await expect(page.locator('#revisions .rev')).toHaveCount(2);
    },
    row: (which: 'first' | 'last', name: string) =>
      page.locator('#revisions .rev')[which]().getByRole('button', { name }),
    breakAlpha: async () => {
      writeFileSync(alpha, 'version: 1\nblocks: [\n');
      await expect(page.locator('#replace')).toBeVisible(soon);
    },
    damageAlpha: async () => {
      const revisions = join(root, '.ak-docs/alpha.yaml/revisions');
      const newest = readdirSync(revisions).sort().at(-1) as string;
      writeFileSync(join(revisions, newest), '{');
      writeFileSync(alpha, named('Alpha', 'Third words.'));
      await expect(page.locator('#recover')).toBeVisible(soon);
    },
    onBeta: async () => {
      await ready('Beta');
      await expect(page.locator('#path')).toHaveText('beta.yaml');
    },
    untouched: () => expect(readFileSync(beta, 'utf8')).toBe(untouched),
  };
}

type Two = Awaited<ReturnType<typeof alphaAndBeta>>;

interface Action {
  name: string;
  /** The request held while the other document is chosen. */
  request: RegExp;
  /** The other document is chosen before the action is pressed. */
  chosenFirst?: boolean;
  prepare?: (two: Two) => Promise<unknown>;
  press: (two: Two) => Promise<unknown>;
  /** Leaving unsaved words is asked first. */
  asks?: boolean;
  /** A dialog stays up while the request runs, and is left with Escape. */
  modal?: boolean;
  after: (two: Two) => Promise<unknown>;
}

const saidOfAlpha = (two: Two) =>
  expect(two.page.locator('#toast, #said').filter({ hasText: '“Alpha”' })).toBeVisible();

const downloadAlpha = async (two: Two) => {
  await two.page.locator('#export').click();
  await two.page.locator('#export-form [type="submit"]').click();
};

const importQuarterly = async (two: Two) => {
  await two.page.locator('#import-file').setInputFiles({
    name: 'quarterly.html',
    mimeType: 'text/html',
    buffer: Buffer.from(await offlinePage()),
  });
};

const ACTIONS: Action[] = [
  {
    name: 'save',
    request: /api\/save/,
    asks: true,
    press: async (two) => {
      await deleteBlock(two.page, 'extra');
      await save(two.page);
    },
    after: async (two) => {
      expect(readFileSync(two.alpha, 'utf8')).not.toContain('A paragraph to remove.');
      await saidOfAlpha(two);
    },
  },
  {
    name: 'rename',
    modal: true,
    request: /api\/rename/,
    press: async (two) => {
      await two.page.locator('#rename').click();
      await two.page.locator('#name-form input[name="path"]').fill('alpha-final.yaml');
      await two.page.locator('#name-submit').click();
    },
    after: async (two) => {
      expect(existsSync(join(two.root, 'alpha-final.yaml'))).toBe(true);
      await saidOfAlpha(two);
    },
  },
  {
    name: 'restore',
    request: /api\/restore/,
    press: async (two) => {
      await two.history();
      await two.row('last', shell.restore).click();
      await two.page.locator('#confirm-yes').click();
    },
    after: async (two) => {
      expect(readFileSync(two.alpha, 'utf8')).toContain('First words.');
      await saidOfAlpha(two);
    },
  },
  {
    name: 'replace',
    request: /api\/save/,
    prepare: (two) => two.breakAlpha(),
    press: async (two) => {
      await two.page.locator('#replace').click();
      await two.page.locator('#confirm-yes').click();
    },
    after: async (two) => {
      expect(readFileSync(two.alpha, 'utf8')).toContain('Second words.');
      await saidOfAlpha(two);
    },
  },
  {
    name: 'recover',
    request: /api\/recover/,
    prepare: (two) => two.damageAlpha(),
    press: async (two) => {
      await two.page.locator('#recover').click();
      await two.page.locator('#confirm-yes').click();
    },
    after: saidOfAlpha,
  },
  {
    name: 'export',
    modal: true,
    request: /api\/export/,
    press: downloadAlpha,
    after: saidOfAlpha,
  },
  {
    name: 'create',
    modal: true,
    request: /api\/create/,
    press: async (two) => {
      await two.page.locator('#new').click();
      await two.page.locator('#name-form input[name="title"]').fill('Gamma');
      await two.page.locator('#name-form input[name="path"]').fill('gamma.yaml');
      await two.page.locator('#name-submit').click();
    },
    after: async (two) => {
      expect(existsSync(join(two.root, 'gamma.yaml'))).toBe(true);
      await expect(two.page.locator('#toast button')).toHaveText(shell.open);
    },
  },
  {
    name: 'import',
    request: /api\/import/,
    press: importQuarterly,
    after: async (two) => {
      expect(existsSync(join(two.root, 'quarterly.yaml'))).toBe(true);
      await expect(two.page.locator('#toast button')).toHaveText(shell.open);
    },
  },
  {
    name: 'open the renamed file',
    request: /api\/document\?id=moved\.yaml/,
    // A copy seen beside the file it was made from is offered, never taken.
    prepare: async (two) => {
      copyFileSync(two.alpha, join(two.root, 'moved.yaml'));
      await two.page.reload();
      await expect(two.page.locator('.doc')).toHaveCount(3);
      await two.ready('Alpha');
      rmSync(two.alpha);
      await expect(two.page.locator('#open-likely')).toBeVisible();
    },
    press: (two) => two.page.locator('#open-likely').click(),
    after: async (two) => {
      expect(existsSync(join(two.root, 'moved.yaml'))).toBe(true);
    },
  },
  {
    name: 'history list',
    request: /api\/history/,
    press: (two) => two.page.locator('#history-toggle').click(),
    after: async (two) => {
      // Beta has one version, and it is the only one listed.
      await expect(two.page.locator('#revisions .rev')).toHaveCount(1);
    },
  },
  {
    name: 'compare',
    request: /api\/diff/,
    press: async (two) => {
      await two.history();
      await two.row('first', shell.changes).click();
    },
    after: async (two) => {
      await expect(two.page.locator('#revisions .changes')).toHaveCount(0);
      await expect(two.page.locator('#said')).toBeHidden();
    },
  },
  {
    name: 'preview',
    request: /api\/view/,
    chosenFirst: true,
    prepare: (two) => two.history(),
    press: (two) => two.row('last', shell.preview).click(),
    after: async (two) => {
      await expect(two.page.locator('#preview-dialog')).toBeHidden();
    },
  },
];

for (const action of ACTIONS) {
  for (const first of ['reply', 'arrival'] as const) {
    test(`${action.name} in flight while another file opens, ${first} first`, async ({ page }) => {
      await withStudio(
        `held-${action.name.replaceAll(' ', '-')}-${first}`,
        async ({ root }) => {
          const two = await alphaAndBeta(page, root);
          const loading = await two.loadingBeta();
          await action.prepare?.(two);
          const request = await holdFirst(page, action.request);
          const pickBeta = async () => {
            if (action.modal && !action.chosenFirst) await page.keyboard.press('Escape');
            await two.choose('Beta');
            if (action.asks) await page.locator('#confirm-yes').click();
            await loading.waiting;
          };
          if (action.chosenFirst) await pickBeta();
          await action.press(two);
          await request.waiting;
          if (!action.chosenFirst) await pickBeta();
          const answered = request.answered();
          if (first === 'reply') {
            request.release();
            await (await answered).finished();
            loading.release();
          } else {
            loading.release();
            await two.onBeta();
            request.release();
            await (await answered).finished();
          }
          await page.waitForTimeout(600);
          await two.onBeta();
          await action.after(two);
          two.untouched();
          await expect(page.locator('dialog[open]')).toHaveCount(0);
        },
        page,
      );
    });
  }
}

const DIALOGS: { name: string; prepare?: Action['prepare']; open: Action['press'] }[] = [
  {
    name: 'rename',
    open: async (two) => {
      await two.page.locator('#rename').click();
      const path = two.page.locator('#name-form input[name="path"]');
      await expect(path).toHaveValue('alpha.yaml');
      await path.fill('alpha-final.yaml');
    },
  },
  { name: 'export', open: (two) => two.page.locator('#export').click() },
  {
    name: 'restore question',
    prepare: (two) => two.history(),
    open: (two) => two.row('last', shell.restore).click(),
  },
  {
    name: 'replace question',
    prepare: (two) => two.breakAlpha(),
    open: (two) => two.page.locator('#replace').click(),
  },
  {
    name: 'recover question',
    prepare: (two) => two.damageAlpha(),
    open: (two) => two.page.locator('#recover').click(),
  },
  {
    name: 'preview',
    prepare: (two) => two.history(),
    open: (two) => two.row('last', shell.preview).click(),
  },
];

for (const { name, prepare, open } of DIALOGS) {
  test(`the ${name} closes when another file arrives behind it`, async ({ page }) => {
    await withStudio(
      `dialog-${name.replaceAll(' ', '-')}`,
      async ({ root }) => {
        const two = await alphaAndBeta(page, root);
        const loading = await two.loadingBeta();
        await prepare?.(two);
        await two.choose('Beta');
        await loading.waiting;
        await open(two);
        await expect(page.locator('dialog[open]')).toHaveCount(1);
        loading.release();
        await two.onBeta();
        await expect(page.locator('dialog[open]')).toHaveCount(0);
        if (name !== 'preview') await expect(page.locator('#toast')).toHaveText(shell.nothingDone);
        expect(existsSync(two.alpha)).toBe(true);
        expect(existsSync(join(root, 'alpha-final.yaml'))).toBe(false);
        two.untouched();
      },
      page,
    );
  });
}

/** Alpha renamed, with words typed before the rename was answered: its reload is owed. */
async function renamedWhileTyping(page: Page, root: string) {
  const two = await alphaAndBeta(page, root);
  const rename = await holdFirst(page, /api\/rename/);
  await page.locator('#rename').click();
  await page.locator('#name-form input[name="path"]').fill('gamma.yaml');
  await page.locator('#name-submit').click();
  await rename.waiting;
  await page.keyboard.press('Escape');
  await page.locator('#write').click();
  await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' TYPED.');
  await expect(editor(page).locator('.ak-ed-doc')).toContainText('TYPED.');
  return { two, rename, offer: shell.bannerDone.replace('{0}', 'Alpha') };
}

const typed = (page: Page) => expect(editor(page).locator('.ak-ed-doc')).toContainText('TYPED.');

test('a file renamed outside while a reload waits is followed, and the reload works', async ({
  page,
}) => {
  await withStudio(
    'owed-renamed',
    async ({ root }) => {
      const { rename, offer } = await renamedWhileTyping(page, root);
      rename.release();
      await expect(page.locator('#banner-text')).toHaveText(offer);
      renameSync(join(root, 'gamma.yaml'), join(root, 'delta.yaml'));
      await expect(page.locator('#path')).toHaveText('delta.yaml', soon);
      await expect(page.locator('#banner-text')).toHaveText(
        shell.bannerRenamed.replace('{0}', 'gamma.yaml').replace('{1}', 'delta.yaml'),
      );
      await typed(page);
      await page.locator('#reload').click();
      await expect(page.locator('#banner')).toBeHidden();
      await expect(page.locator('#path')).toHaveText('delta.yaml');
      // The words are offered again, and saving them writes the renamed file.
      await editor(page).getByRole('button', { name: 'Restore draft' }).click();
      await typed(page);
      await save(page);
      await expect.poll(() => readFileSync(join(root, 'delta.yaml'), 'utf8')).toContain('TYPED.');
      expect(existsSync(join(root, 'gamma.yaml'))).toBe(false);
    },
    page,
  );
});

for (const [what, spoil, banner] of [
  ['deleted', (file: string) => rmSync(file), shell.bannerMissing],
  ['broken', (file: string) => writeFileSync(file, 'version: 1\nblocks: [\n'), shell.bannerInvalid],
] as const) {
  test(`a file ${what} while a reload waits offers Replace and keeps the words`, async ({
    page,
  }) => {
    await withStudio(
      `owed-${what}`,
      async ({ root }) => {
        const { rename, offer } = await renamedWhileTyping(page, root);
        rename.release();
        await expect(page.locator('#banner-text')).toHaveText(offer);
        spoil(join(root, 'gamma.yaml'));
        await expect(page.locator('#replace')).toBeVisible(soon);
        await expect(page.locator('#banner-text')).toContainText(
          banner.replace('{0}', 'gamma.yaml'),
        );
        await typed(page);
      },
      page,
    );
  });
}

test('the reload offered again and again leaves a message to run out', async ({ page }) => {
  await withStudio(
    'owed-toast',
    async ({ root }) => {
      const { rename, offer } = await renamedWhileTyping(page, root);
      rename.release();
      await expect(page.locator('#banner-text')).toHaveText(offer);
      await page.locator('#rename').click();
      await expect(page.locator('#toast')).toHaveText(shell.saveBeforeRename);
      // It lasts 5 seconds; a look at the file every 3 must not keep it up. The
      // limit only bounds the failure.
      await expect(page.locator('#toast')).toBeHidden({ timeout: 20_000 });
      await expect(page.locator('#reload')).toBeVisible();
    },
    page,
  );
});

test('a new file asked for while the renamed one reloads is opened', async ({ page }) => {
  await withStudio(
    'new-after-rename',
    async ({ root }) => {
      await alphaAndBeta(page, root);
      await holdFirst(page, /\/page\//);
      await page.locator('#rename').click();
      await page.locator('#name-form input[name="path"]').fill('gamma.yaml');
      const reload = page.waitForRequest(/\/page\//);
      await page.locator('#name-submit').click();
      await reload;
      await page.locator('#new').click();
      await page.locator('#name-form input[name="title"]').fill('Delta');
      await page.locator('#name-submit').click();
      await expect(page.locator('#title')).toHaveText('Delta');
      await expect(editor(page).locator('h1').first()).toHaveText('Delta');
    },
    page,
  );
});

/** How each way of spoiling gamma.yaml outside must end up being shown. */
const OUTSIDE = [
  {
    what: 'renamed',
    spoil: (root: string) => renameSync(join(root, 'gamma.yaml'), join(root, 'delta.yaml')),
    shown: async (page: Page) => {
      await expect(page.locator('#path')).toHaveText('delta.yaml', soon);
      await expect(page.locator('#frame-host iframe')).toHaveCount(1);
    },
  },
  {
    what: 'deleted',
    spoil: (root: string) => rmSync(join(root, 'gamma.yaml')),
    shown: (page: Page) => expect(page.locator('#replace')).toBeVisible(soon),
  },
  {
    what: 'broken',
    spoil: (root: string) => writeFileSync(join(root, 'gamma.yaml'), 'version: 1\nblocks: [\n'),
    shown: (page: Page) => expect(page.locator('#replace')).toBeVisible(soon),
  },
] as const;

/**
 * Requests stay few over more than one look at the file. A reload that asked
 * again as soon as it failed made hundreds in this time.
 */
async function asksLittle(page: Page): Promise<void> {
  let count = 0;
  const seen = (request: { url(): string }) => {
    if (request.url().includes('/api/')) count += 1;
  };
  page.on('request', seen);
  await page.waitForTimeout(4000);
  page.off('request', seen);
  expect(count).toBeLessThan(20);
}

for (const outside of OUTSIDE) {
  for (const width of [1440, 390]) {
    test(`a file ${outside.what} while a dialog holds the reload back, ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width < 800 ? 844 : 900 });
      await withStudio(
        `dialog-${outside.what}-${width}`,
        async ({ root }) => {
          writeFileSync(join(root, 'alpha.yaml'), named('Alpha', 'First words.'));
          writeFileSync(join(root, 'beta.yaml'), named('Beta', 'Beta words.'));
          await page.reload();
          if (width < 800) await page.locator('#list-toggle').click();
          await page.locator('.doc', { hasText: 'Alpha' }).click();
          await expect(page.locator('#write')).toBeVisible();
          const rename = await holdFirst(page, /api\/rename/);
          await page.locator('#rename').click();
          await page.locator('#name-form input[name="path"]').fill('gamma.yaml');
          await page.locator('#name-submit').click();
          await rename.waiting;
          await page.keyboard.press('Escape');
          await page.locator('#export').click();
          await expect(page.locator('#export-dialog')).toBeVisible();
          const answered = rename.answered();
          rename.release();
          await (await answered).finished();
          await expect(page.locator('#path')).toHaveText('gamma.yaml');
          outside.spoil(root);
          await page.keyboard.press('Escape');
          await asksLittle(page);
          await outside.shown(page);
          if (width < 800) {
            await page.locator('#list-toggle').click();
            await expect(page.locator('#list-toggle')).toHaveAttribute('aria-expanded', 'true');
            await asksLittle(page);
            await expect(page.locator('#list-toggle')).toHaveAttribute('aria-expanded', 'true');
          }
        },
        page,
      );
    });
  }

  test(`a file ${outside.what} after the typed words are undone`, async ({ page }) => {
    await withStudio(
      `undone-${outside.what}`,
      async ({ root }) => {
        const { rename, offer } = await renamedWhileTyping(page, root);
        rename.release();
        await expect(page.locator('#banner-text')).toHaveText(offer, soon);
        outside.spoil(root);
        const words = editor(page).locator('.ak-ed-doc');
        await expect(async () => {
          await page.keyboard.press('Control+z');
          await expect(words).not.toContainText('TYPED', { timeout: 100 });
        }).toPass();
        await asksLittle(page);
        await outside.shown(page);
      },
      page,
    );
  });
}

for (const outside of OUTSIDE.slice(1)) {
  test(`Reload on a file ${outside.what} outside offers the typed words back`, async ({ page }) => {
    await withStudio(
      `reload-${outside.what}`,
      async ({ root }) => {
        const { rename, offer } = await renamedWhileTyping(page, root);
        rename.release();
        await expect(page.locator('#banner-text')).toHaveText(offer, soon);
        outside.spoil(root);
        await outside.shown(page);
        await page.locator('#reload').click();
        await editor(page).getByRole('button', { name: 'Restore draft' }).click();
        await typed(page);
      },
      page,
    );
  });
}

test('a reload that keeps failing is tried once for each look', async ({ page }) => {
  await withStudio(
    'reload-fails',
    async ({ root }) => {
      await alphaAndBeta(page, root);
      // Every second answer about the file is refused: a look succeeds, and the
      // reload it starts does not.
      let asked = 0;
      await page.route(/api\/document\?/, async (route) => {
        asked += 1;
        if (asked % 2 === 0) await route.abort();
        else await route.continue();
      });
      await page.locator('#rename').click();
      await page.locator('#name-form input[name="path"]').fill('gamma.yaml');
      await page.locator('#name-submit').click();
      await expect(page.locator('#path')).toHaveText('gamma.yaml');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator('#list-toggle').click();
      await asksLittle(page);
      await expect(page.locator('#list-toggle')).toHaveAttribute('aria-expanded', 'true');
    },
    page,
  );
});

/** Every answer about the open file arrives later than the next look is due. */
async function slowLooks(page: Page, ms = 4000) {
  await page.route(/api\/document\?/, async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, ms));
    await route.fulfill({ response }).catch(() => {});
  });
}

test('answers slower than the looks still follow the file and settle a reload', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await withStudio(
    'slow-looks',
    async ({ root }) => {
      const two = await alphaAndBeta(page, root);
      await slowLooks(page);
      const delta = join(root, 'delta.yaml');
      renameSync(two.alpha, delta);
      await expect(page.locator('#path')).toHaveText('delta.yaml', { timeout: 20_000 });
      writeFileSync(delta, 'version: 1\nblocks: [\n');
      await expect(page.locator('#replace')).toBeVisible({ timeout: 20_000 });
      // Replacing the file owes the page a reload, which the next look takes.
      await page.locator('#replace').click();
      await page.locator('#confirm-yes').click();
      await expect(page.locator('#banner')).toBeHidden({ timeout: 30_000 });
      await expect(page.locator('#title')).toHaveText('Alpha');
      await expect(page.locator('#path')).toHaveText('delta.yaml');
      expect(readFileSync(delta, 'utf8')).toContain('Second words.');
    },
    page,
  );
});

test('a look that is never answered does not stop the next ones', async ({ page }) => {
  test.setTimeout(120_000);
  await withStudio(
    'silent-look',
    async ({ root }) => {
      const two = await alphaAndBeta(page, root);
      const silent = await holdFirst(page, /api\/document\?/);
      await silent.waiting;
      renameSync(two.alpha, join(root, 'delta.yaml'));
      await expect(page.locator('#path')).toHaveText('delta.yaml', { timeout: 45_000 });
      silent.release();
    },
    page,
  );
});

test('an answer from before a rename does not undo it', async ({ page }) => {
  await withStudio(
    'overtaken-look',
    async ({ root }) => {
      await alphaAndBeta(page, root);
      // Answered before the rename, delivered after it.
      let release = () => {};
      const open = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached = () => {};
      const waiting = new Promise<void>((resolve) => {
        reached = resolve;
      });
      let used = false;
      await page.route(/api\/document\?/, async (route) => {
        if (used) return route.fallback();
        used = true;
        const response = await route.fetch();
        reached();
        await open;
        await route.fulfill({ response });
      });
      await waiting;
      await page.locator('#rename').click();
      await page.locator('#name-form input[name="path"]').fill('gamma.yaml');
      await page.locator('#name-submit').click();
      await expect(page.locator('#path')).toHaveText('gamma.yaml');
      release();
      await page.waitForTimeout(4000);
      await expect(page.locator('#path')).toHaveText('gamma.yaml');
      await expect(page.locator('#banner')).toBeHidden();
    },
    page,
  );
});

/** Alpha is being saved, with its file spoilt, while Beta is chosen. */
const SPOILT = [
  {
    what: 'broken',
    why: 'fileInvalid',
    step: 'notSavedFix',
    spoil: (file: string) => writeFileSync(file, 'version: 1\nblocks: [\n'),
    clear: () => {},
  },
  {
    what: 'deleted',
    why: 'fileMissing',
    step: 'notSavedReplace',
    spoil: (file: string) => rmSync(file),
    clear: () => {},
  },
  {
    what: 'replaced by a folder',
    why: 'fileBlocked',
    step: 'notSavedClear',
    spoil: (file: string) => {
      rmSync(file);
      mkdirSync(file);
    },
    clear: (file: string) => rmSync(file, { recursive: true }),
  },
  {
    what: 'broken and large',
    why: 'fileInvalid',
    step: 'notSavedFix',
    spoil: (file: string) =>
      writeFileSync(file, `version: 1\nblocks: [\n${'# padding\n'.repeat(8000)}`),
    clear: () => {},
  },
  {
    what: 'replaced by a link',
    why: 'fileBlocked',
    step: 'notSavedClear',
    spoil: (file: string) => {
      writeFileSync(`${file}.other`, 'elsewhere');
      rmSync(file);
      symlinkSync(`${file}.other`, file);
    },
    clear: (file: string) => rmSync(file),
  },
  {
    what: 'replaced by a dead link',
    why: 'fileBlocked',
    step: 'notSavedClear',
    spoil: (file: string) => {
      rmSync(file);
      symlinkSync(`${file}.gone`, file);
    },
    clear: (file: string) => rmSync(file),
  },
] as const;

async function saveBehindBeta(page: Page, two: Two, meanwhile: () => void) {
  await page.locator('#write').click();
  await editor(page).locator('.ak-ed-doc [data-block-id="intro"]').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' TYPED.');
  const request = await holdFirst(page, /api\/save/);
  await save(page);
  await request.waiting;
  await two.choose('Beta');
  await page.locator('#confirm-yes').click();
  await two.onBeta();
  meanwhile();
  request.release();
}

for (const spoilt of SPOILT) {
  for (const lang of ['en', 'vi'] as const) {
    test(`a save refused because the file was ${spoilt.what} says so, ${lang}`, async ({
      page,
    }) => {
      await withStudio(
        `refused-${spoilt.what.replaceAll(' ', '-')}-${lang}`,
        async ({ root }) => {
          const two = await alphaAndBeta(page, root);
          if (lang === 'vi') {
            await page.evaluate(() => localStorage.setItem('ak-docs-lang', 'vi'));
            await page.reload();
            await expect(page.locator('#title')).toHaveText('Alpha');
          }
          const words = STUDIO_STRINGS[lang];
          await saveBehindBeta(page, two, () => spoilt.spoil(two.alpha));
          const said = words.notSavedDoc.replace('{0}', 'Alpha').replace('{1}', words[spoilt.why]);
          await expect(page.locator('#said-text')).toHaveText(
            `${said} ${words[spoilt.step].replace('{0}', 'Alpha')}`,
          );
          // The step named is one that works.
          spoilt.clear(two.alpha);
          await two.choose('Alpha');
          await page.locator('#replace').click(soon);
          await page.locator('#confirm-yes').click();
          await expect
            .poll(() =>
              statSync(two.alpha, { throwIfNoEntry: false })?.isFile()
                ? readFileSync(two.alpha, 'utf8')
                : '',
            )
            .toContain('Second words.');
        },
        page,
      );
    });
  }
}

test('a save that fails without a code does not say Studio stopped', async ({ page }) => {
  await withStudio(
    'uncoded-500',
    async ({ root }) => {
      const two = await alphaAndBeta(page, root);
      await page.route(/api\/save/, (route) =>
        route.fulfill({ status: 500, json: { status: 'error', message: 'boom' } }),
      );
      await saveBehindBeta(page, two, () => {});
      await expect(page.locator('#said-text')).toHaveText(
        shell.notSavedDoc.replace('{0}', 'Alpha').replace('{1}', shell.requestFailed),
      );
    },
    page,
  );
});

/**
 * Makes `root` refuse every new or replaced entry in this process, which is the
 * one the Studio serves from. Mode bits would not stop a test run as root.
 */
function folderThatRefuses(root: string) {
  const fs = createRequire(import.meta.url)('node:fs') as typeof import('node:fs');
  const real = { ...fs };
  let refusing = true;
  const wrapped = refuseEntries(real, () => (refusing ? [root, join(root, '.ak-docs')] : []));
  const names = Object.keys(wrapped) as (keyof typeof fs)[];
  Object.assign(fs, wrapped);
  syncBuiltinESMExports();
  return {
    allow: () => {
      refusing = false;
    },
    refuse: () => {
      refusing = true;
    },
    restore: () => {
      for (const name of names) Object.assign(fs, { [name]: real[name] });
      syncBuiltinESMExports();
    },
  };
}

for (const language of ['en', 'vi'] as const) {
  test(`a folder that cannot be written says so and keeps what is typed, ${language}`, async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ locale: language === 'vi' ? 'vi-VN' : 'en-US' });
    const page = await context.newPage();
    const words = STUDIO_STRINGS[language];
    const said = (text: string) => text.replace('{0}', 'a.yaml');
    const root = join(workspace.dir(), `unwritable-${language}`);
    const file = join(root, 'a.yaml');
    const spec = report('First.');
    // The page speaks the document's language.
    const original = JSON.stringify({ ...spec, meta: { ...spec.meta, locale: language } });
    const shoot = async (name: string) => {
      if (SHOTS === undefined) return;
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await page.screenshot({ path: join(SHOTS, `unwritable-${name}-${language}-${width}.png`) });
      }
      await page.setViewportSize({ width: 1280, height: 720 });
    };
    let folder: ReturnType<typeof folderThatRefuses> | undefined;
    try {
      await withStudio(
        `unwritable-${language}`,
        async () => {
          writeFileSync(file, original);
          folder = folderThatRefuses(root);
          await page.reload();
          await expect(editor(page).locator('.ProseMirror')).toContainText('First.', soon);
          const banner = page.locator('#banner-text');
          await expect(banner).toHaveText(said(words.bannerUnrecorded));
          await expect(page.locator('#reload')).toBeHidden();
          await expect(page.locator('#write')).toBeVisible();
          await shoot('open');

          await page.locator('#history-toggle').click();
          await expect(page.locator('#revisions li b')).toHaveText([words.vUnrecorded]);
          await shoot('history');
          await page.locator('#history-toggle').click();

          await editor(page).locator('.ProseMirror [data-block-id="intro"]').click();
          await page.keyboard.press('End');
          await page.keyboard.type(' Typed words.');
          await editor(page)
            .getByRole('button', { name: language === 'vi' ? 'Lưu' : 'Save', exact: true })
            .click();
          await expect(page.locator('body')).toContainText(words.errorDenied);
          // Two looks at the file later the banner still says the same.
          await page.waitForTimeout(6500);
          await expect(banner).toHaveText(said(words.bannerUnrecorded));
          await expect(page.locator('#reload')).toBeHidden();
          await expect(editor(page).locator('.ProseMirror')).toContainText('First. Typed words.');
          expect(readFileSync(file, 'utf8')).toBe(original);
          expect(existsSync(join(root, '.ak-docs', 'a.yaml'))).toBe(false);
          await shoot('typed');

          folder.allow();
          await expect(banner).toHaveText(said(words.bannerWritable), soon);
          await shoot('writable');
          await page.locator('#reload').click();
          await editor(page)
            .getByRole('button', {
              name: language === 'vi' ? 'Khôi phục bản nháp' : 'Restore draft',
            })
            .click();
          await expect(editor(page).locator('.ProseMirror')).toContainText('First. Typed words.');
          await expect(page.locator('#banner')).toBeHidden();
          await editor(page)
            .getByRole('button', { name: language === 'vi' ? 'Lưu' : 'Save', exact: true })
            .click();
          await expect.poll(() => readFileSync(file, 'utf8')).toContain('Typed words.');
        },
        page,
      );
    } finally {
      folder?.restore();
      await context.close();
    }
  });
}

test('an unrecorded file that is really changed offers Reload', async ({ page }) => {
  const root = join(workspace.dir(), 'unwritable-changed');
  const file = join(root, 'a.yaml');
  let folder: ReturnType<typeof folderThatRefuses> | undefined;
  try {
    await withStudio(
      'unwritable-changed',
      async () => {
        writeFileSync(file, JSON.stringify(report('First.')));
        folder = folderThatRefuses(root);
        await page.reload();
        await expect(editor(page).locator('.ProseMirror')).toContainText('First.', soon);
        await expect(page.locator('#banner-text')).toHaveText(
          shell.bannerUnrecorded.replace('{0}', 'a.yaml'),
        );
        writeFileSync(file, JSON.stringify(report('Changed outside.')));
        await expect(page.locator('#banner-text')).toHaveText(
          shell.bannerChanged.replace('{0}', 'a.yaml'),
          soon,
        );
        await page.locator('#reload').click();
        await expect(editor(page).getByText('Changed outside.')).toBeVisible();
        await expect(page.locator('#banner-text')).toHaveText(
          shell.bannerUnrecorded.replace('{0}', 'a.yaml'),
          soon,
        );
      },
      page,
    );
  } finally {
    folder?.restore();
  }
});

/** A page on the Studio whose `root/a.yaml` was written in a refusing folder. */
async function inRefusingFolder(
  page: Page,
  name: string,
  steps: (given: {
    file: string;
    original: string;
    allow: () => void;
    remove: () => void;
    type: () => Promise<void>;
    save: () => Promise<void>;
  }) => Promise<void>,
  recorded = false,
) {
  const root = join(workspace.dir(), name);
  const file = join(root, 'a.yaml');
  const original = JSON.stringify(report('First.'));
  let folder: ReturnType<typeof folderThatRefuses> | undefined;
  try {
    await withStudio(
      name,
      async () => {
        writeFileSync(file, original);
        if (recorded) {
          await page.reload();
          await expect(editor(page).locator('.ProseMirror')).toContainText('First.');
          await expect.poll(() => existsSync(join(root, '.ak-docs', 'a.yaml'))).toBe(true);
        }
        folder = folderThatRefuses(root);
        await page.reload();
        await expect(editor(page).locator('.ProseMirror')).toContainText('First.', soon);
        await steps({
          file,
          original,
          allow: () => folder?.allow(),
          // Somebody who may write there takes the file away.
          remove: () => {
            folder?.allow();
            rmSync(file);
            folder?.refuse();
          },
          type: async () => {
            await editor(page).locator('.ProseMirror [data-block-id="intro"]').click();
            await page.keyboard.press('End');
            await page.keyboard.type(' Typed words.');
          },
          save: () => editor(page).getByRole('button', { name: 'Save', exact: true }).click(),
        });
      },
      page,
    );
  } finally {
    folder?.restore();
  }
}

const about = (text: string) => text.replace('{0}', 'a.yaml');
const shootSizes = async (page: Page, name: string) => {
  if (SHOTS === undefined) return;
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: join(SHOTS, `${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
};
const draftState = (page: Page) =>
  page.evaluate(() => {
    const frame = document.querySelector('iframe') as HTMLIFrameElement;
    return (frame.contentWindow as any).akEditor.history().draft?.state as string | undefined;
  });

test('once the folder is writable, Save writes without asking', async ({ page }) => {
  test.setTimeout(90_000);
  await inRefusingFolder(page, 'save-after-unlock', async ({ file, allow, type, save }) => {
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerUnrecorded));
    // The words can be carried elsewhere, and the list does not call it unopened.
    await expect(page.locator('#keep-text')).toBeVisible();
    await expect(page.locator('#docs')).toContainText(shell.statusUnrecorded);
    await expect(page.locator('#docs')).not.toContainText(shell.statusUntracked);
    await type();
    await shootSizes(page, 'unrecorded-open');
    allow();
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerWritable), soon);
    await save();
    await expect.poll(() => readFileSync(file, 'utf8')).toContain('Typed words.');
    await expect(page.locator('#banner')).toBeHidden(soon);
    await expect(editor(page).getByText('changed on disk')).toBeHidden();
  });
});

test('touching an unrecorded file without changing it is no change', async ({ page }) => {
  test.setTimeout(90_000);
  await inRefusingFolder(page, 'touch-unrecorded', async ({ file, allow, type }) => {
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerUnrecorded));
    await type();
    const earlier = new Date(Date.now() - 3_600_000);
    utimesSync(file, earlier, earlier);
    // Two looks, so that one of them was sent after the touch and has been acted on.
    for (let look = 0; look < 2; look++) {
      await page.waitForResponse((reply) => reply.url().includes('api/document?'), soon);
    }
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerUnrecorded));
    allow();
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerWritable), soon);
  });
});

test('once the folder is writable, Save still asks about a changed file', async ({ page }) => {
  test.setTimeout(90_000);
  await inRefusingFolder(page, 'save-after-change', async ({ file, allow, type, save }) => {
    await type();
    const outside = JSON.stringify(report('Changed outside.'));
    writeFileSync(file, outside);
    allow();
    await save();
    await expect(page.locator('body')).toContainText('changed on disk');
    expect(readFileSync(file, 'utf8')).toBe(outside);
  });
});

test('words typed on an unrecorded file are offered after the page is loaded again', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await inRefusingFolder(page, 'draft-after-unlock', async ({ allow, type }) => {
    await type();
    await expect.poll(() => draftState(page)).toBe('saved');
    allow();
    await page.reload();
    await editor(page).getByRole('button', { name: 'Restore draft' }).click();
    await expect(editor(page).locator('.ProseMirror')).toContainText('First. Typed words.');
  });
});

test('no draft is promised where the browser cannot keep one', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
    Storage.prototype.setItem = () => {
      throw new DOMException('refused', 'QuotaExceededError');
    };
  });
  await inRefusingFolder(page, 'no-draft', async ({ allow, type }) => {
    // Before anything is typed.
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerUnrecordedNoDraft));
    await type();
    allow();
    await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerWritableNoDraft), soon);
    await expect(page.locator('#keep-text')).toBeVisible();
    await shootSizes(page, 'writable-no-draft');
  });
});

test('a recorded file in a folder that cannot be written offers what works', async ({ page }) => {
  test.setTimeout(90_000);
  await inRefusingFolder(
    page,
    'recorded-sealed',
    async ({ remove, type, save }) => {
      await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerUnrecorded));
      await expect(page.locator('#keep-text')).toBeVisible();
      await type();
      await save();
      await expect(page.locator('body')).toContainText(shell.errorDenied);
      await shootSizes(page, 'recorded-sealed');
      remove();
      await expect(page.locator('#banner-text')).toHaveText(about(shell.bannerMissingSealed), soon);
      await expect(page.locator('#replace')).toBeHidden();
      // There is nothing to reload.
      await expect(page.locator('#reload')).toBeHidden();
      await expect(page.locator('#keep-text')).toBeVisible();
      await shootSizes(page, 'missing-sealed');
    },
    true,
  );
});

for (const lang of ['en', 'vi'] as const) {
  test(`a restore over a link says what stands there, ${lang}`, async ({ page }) => {
    await withStudio(
      `restore-link-${lang}`,
      async ({ root }) => {
        const two = await alphaAndBeta(page, root);
        if (lang === 'vi') {
          await page.evaluate(() => localStorage.setItem('ak-docs-lang', 'vi'));
          await page.reload();
          await expect(page.locator('#title')).toHaveText('Alpha');
        }
        // A list already open keeps its Restore buttons.
        await two.history();
        rmSync(two.alpha);
        symlinkSync(join(root, 'gone'), two.alpha);
        await expect(page.locator('#banner')).toBeVisible(soon);
        await expect(page.locator('#replace')).toBeHidden();
        await two.row('last', STUDIO_STRINGS[lang].restore).click();
        await page.locator('#confirm-yes').click();
        await expect(page.locator('#toast')).toContainText(STUDIO_STRINGS[lang].errorBlocked);
        // The technical detail names the file, never where the folder is.
        await expect(page.locator('#toast')).not.toContainText(root);
      },
      page,
    );
  });
}

test('a rename of a document whose place is taken explains itself', async ({ page }) => {
  await withStudio(
    'rename-blocked',
    async ({ root }) => {
      const two = await alphaAndBeta(page, root);
      await page.locator('#rename').click();
      rmSync(two.alpha);
      mkdirSync(two.alpha);
      await page.locator('#name-form input[name="path"]').fill('moved.yaml');
      await page.locator('#name-submit').click();
      await expect(page.locator('#name-error')).toContainText(STUDIO_STRINGS.en.errorBlocked);
      expect(existsSync(join(root, 'moved.yaml'))).toBe(false);
      expect(statSync(two.alpha).isDirectory()).toBe(true);
      // With a damaged history too, recovering is not offered until the place is clear.
      const records = join(root, '.ak-docs', 'alpha.yaml', 'revisions');
      for (const name of readdirSync(records)) writeFileSync(join(records, name), '{');
      await page.locator('#name-dialog').press('Escape');
      await expect(page.locator('#banner')).toContainText('Remove or move it', soon);
      await expect(page.locator('#recover')).toBeHidden();
      await page.locator('#rename').click();
      await page.locator('#name-form input[name="path"]').fill('moved.yaml');
      await page.locator('#name-submit').click();
      await expect(page.locator('#name-error')).toContainText(STUDIO_STRINGS.en.errorBlockedLost);
    },
    page,
  );
});

test('a replaced file is loaded at once while an earlier look is unanswered', async ({ page }) => {
  await withStudio(
    'replace-hung-look',
    async ({ root }) => {
      const two = await alphaAndBeta(page, root);
      await two.breakAlpha();
      const silent = await holdFirst(page, /api\/document\?/);
      await silent.waiting;
      await page.locator('#replace').click();
      await page.locator('#confirm-yes').click();
      // Well inside the half minute an unanswered look holds the next back.
      await expect(page.locator('#banner')).toBeHidden({ timeout: 10_000 });
      silent.release();
    },
    page,
  );
});

for (const lang of ['en', 'vi'] as const) {
  test(`a folder in the file's place, in a folder that cannot be written, ${lang}`, async ({
    page,
  }) => {
    const words = STUDIO_STRINGS[lang];
    const root = join(workspace.dir(), `blocked-sealed-${lang}`);
    const file = join(root, 'a.yaml');
    let folder: ReturnType<typeof folderThatRefuses> | undefined;
    try {
      await withStudio(
        `blocked-sealed-${lang}`,
        async () => {
          writeFileSync(file, JSON.stringify(report('First.')));
          await page.evaluate((value) => localStorage.setItem('ak-docs-lang', value), lang);
          await page.reload();
          await expect(editor(page).locator('.ProseMirror')).toContainText('First.');
          await expect.poll(() => existsSync(join(root, '.ak-docs', 'a.yaml'))).toBe(true);
          rmSync(file);
          mkdirSync(file);
          folder = folderThatRefuses(root);
          const said = (text: string) =>
            text.replace('{0}', 'a.yaml').replace('{1}', words.blockedFolder);
          const banner = page.locator('#banner-text');
          await expect(banner).toHaveText(said(words.bannerBlockedSealed), soon);
          for (const id of ['#replace', '#recover', '#reload']) {
            await expect(page.locator(id)).toBeHidden();
          }
          folder.allow();
          // Once the folder can be written, the usual step is named.
          await expect(banner).toHaveText(said(words.bannerBlocked), soon);
        },
        page,
      );
    } finally {
      folder?.restore();
    }
  });
}

const DRAWING_LINK = {
  en: 'A drawing still points to a block you deleted. Undo, or delete the drawing, then save again.',
  vi: 'Một hình vẽ vẫn trỏ đến khối bạn đã xoá. Hãy hoàn tác hoặc xoá hình vẽ đó, rồi lưu lại.',
} as const;

for (const lang of ['en', 'vi'] as const) {
  test(`deleting a block a drawing points at is explained plainly (${lang})`, async ({ page }) => {
    await withStudio(
      `drawing-link-${lang}`,
      async ({ root }) => {
        const file = join(root, 'a.yaml');
        const spec = readFileSync(
          new URL('../../fixtures/pages/canvas-frame.yaml', import.meta.url),
          'utf8',
        ).replace('blocks:\n', 'blocks:\n  - { type: text, id: intro, text: Kept. }\n');
        writeFileSync(file, spec);
        if (lang === 'vi') await vietnamese(page);
        else await page.reload();
        const frame = editor(page);
        await frame.locator('.ak-ed-doc [data-block-id="revenue"] h2').first().click();
        await frame
          .getByRole('button', { name: lang === 'vi' ? 'Xoá khối' : 'Delete block' })
          .click();
        await expect(frame.locator('.ak-ed-doc [data-block-id="revenue"]')).toHaveCount(0);
        await frame
          .getByRole('button', { name: lang === 'vi' ? 'Lưu' : 'Save', exact: true })
          .click();
        await expect(frame.locator('.ak-ed-status')).toContainText(DRAWING_LINK[lang]);
        expect(readFileSync(file, 'utf8')).toBe(spec);

        // Both ways out that it names lead to a save.
        await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
        await page.keyboard.press('ControlOrMeta+z');
        await expect(frame.locator('.ak-ed-doc [data-block-id="revenue"]')).toHaveCount(1);
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect(frame.locator('.ak-ed-doc [data-block-id="revenue"]')).toHaveCount(0);
        await frame.locator('.ak-ed-doc [data-block-id="design-board"]').click();
        await frame
          .getByRole('button', { name: lang === 'vi' ? 'Xoá khối' : 'Delete block' })
          .click();
        await frame
          .getByRole('button', { name: lang === 'vi' ? 'Lưu' : 'Save', exact: true })
          .click();
        await expect.poll(() => readFileSync(file, 'utf8')).not.toContain('type: canvas-frame');
      },
      page,
    );
  });
}

const PASTED_BLOCK_LOST = {
  en: 'The pasted block cannot be saved, because the document no longer holds the block it was copied from. Delete the pasted block.',
  vi: 'Không lưu được khối vừa dán, vì tài liệu không còn khối đã được sao chép. Hãy xoá khối vừa dán.',
} as const;

for (const lang of ['en', 'vi'] as const) {
  test(`pasting a frame that was deleted and saved says to delete the paste (${lang})`, async ({
    page,
  }) => {
    await withStudio(
      `pasted-frame-${lang}`,
      async ({ root }) => {
        const file = join(root, 'a.yaml');
        writeFileSync(
          file,
          readFileSync(
            new URL('../../fixtures/pages/canvas-frame.yaml', import.meta.url),
            'utf8',
          ).replace('blocks:\n', 'blocks:\n  - { type: text, id: intro, text: Kept. }\n'),
        );
        if (lang === 'vi') await vietnamese(page);
        else await page.reload();
        const frame = editor(page);
        const board = frame.locator('.ak-ed-doc [data-block-id="design-board"]');
        const save = frame.getByRole('button', {
          name: lang === 'vi' ? 'Lưu' : 'Save',
          exact: true,
        });
        const remove = frame.getByRole('button', {
          name: lang === 'vi' ? 'Xoá khối' : 'Delete block',
        });
        await board.click();
        await page.keyboard.press('ControlOrMeta+c');
        await remove.click();
        await expect(board).toHaveCount(0);
        await save.click();
        await expect.poll(() => readFileSync(file, 'utf8')).not.toContain('type: canvas-frame');
        const saved = readFileSync(file, 'utf8');

        await page.reload();
        await frame.locator('.ak-ed-doc [data-block-id="intro"]').click();
        await page.keyboard.press('End');
        await page.keyboard.press('ControlOrMeta+v');
        const status = frame.locator('.ak-ed-status');
        await expect(status).toContainText(PASTED_BLOCK_LOST[lang]);
        await expect(status).not.toContainText('base spec');
        await expect(save).toBeDisabled();
        expect(readFileSync(file, 'utf8')).toBe(saved);

        // Doing what it says leaves a document with nothing to fix.
        // The paste landed straight after the paragraph the caret was in.
        await frame.locator('.ak-ed-doc [data-block-id="intro"] + [data-block-id]').click();
        await remove.click();
        await expect(status).not.toContainText(PASTED_BLOCK_LOST[lang]);
      },
      page,
    );
  });
}

// Studio offers no history for a deck, so the server's refusal is played to the app.
test('a restore that would override deck locks asks about them by name', async ({ page }) => {
  const root = join(workspace.dir(), 'lock-ask');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });
  const file = join(root, 'notes.yaml');
  writeFileSync(file, PLAIN);
  const studio = await startDocsStudio({ root, editorCompiler: bundle });
  const sent: boolean[] = [];
  try {
    await page.route('**/api/restore', async (route) => {
      const { locks } = route.request().postDataJSON() as { locks: boolean };
      sent.push(locks);
      if (locks) return route.continue();
      return route.fulfill({
        json: { status: 'locked', locks: [{ object: 'a-title', locks: ['content', 'geometry'] }] },
      });
    });
    await page.goto(studio.url);
    await expect(editor(page).locator('.ak-ed-doc')).toBeVisible();
    writeFileSync(file, PLAIN.replace('Words.', 'Other words.'));
    await page.reload();
    await expect(editor(page).locator('.ak-ed-doc')).toBeVisible();
    await page.locator('#history-toggle').click();
    for (const [lang, words] of [
      ['en', 'overrides locks on “a-title” (content, geometry)'],
      ['vi', 'ghi đè khóa của “a-title” (nội dung, vị trí và kích thước)'],
    ] as const) {
      if (lang === 'vi') await page.locator('#language').click();
      await page.locator('#revisions .rev:not(.head) button').last().click();
      await page.locator('#confirm-yes').click();
      await expect(page.locator('#confirm-dialog')).toContainText(words);
      await page.locator('#confirm-dialog button[value="no"]').click();
      await expect(page.locator('#confirm-dialog')).toBeHidden();
    }
    expect(sent).toEqual([false, false]);
  } finally {
    await studio.close();
  }
});

test('an empty folder offers to start or import from the middle of the screen', async ({
  page,
}) => {
  await withStudio(
    'welcome-actions',
    async () => {
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#welcome-import').click();
      await chooser;
      await page.locator('#welcome-new').press('Enter');
      await expect(page.locator('dialog[open]')).toBeVisible();
    },
    page,
  );
});

test('a new file is a note, the phone header two rows and the editor bar one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await withStudio(
    'quiet-header',
    async ({ root }) => {
      writeFileSync(join(root, 'notes.yaml'), JSON.stringify(report('Notes.')));
      writeFileSync(
        join(root, 'other.yaml'),
        'version: 1\nmeta: { title: Other notes }\nblocks: [{ type: hero, title: Other }]\n',
      );
      await page.reload();
      const pill = page.locator('.doc', { hasText: 'Other notes' }).locator('.pill');
      await expect(pill).toHaveAttribute('data-status', 'untracked');
      // Not the warning colours a file that needs attention takes.
      const warning = await pill.evaluate((node) => {
        const probe = node.cloneNode() as HTMLElement;
        probe.removeAttribute('data-status');
        node.parentElement?.append(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return colour;
      });
      await expect(pill).not.toHaveCSS('background-color', warning);

      await page.locator('.doc', { hasText: 'Quarterly report' }).click();
      const bar = editor(page).locator('.ak-ed-bar');
      await expect(bar).toBeVisible();
      // One row of controls beside the list at this width, nothing cut.
      expect((await bar.boundingBox())?.height).toBeLessThanOrEqual(60);
      expect(
        await bar.locator('.ak-ed-status').evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(0);

      await page.setViewportSize({ width: 375, height: 812 });
      const actions = page.locator('.actions .btn:visible');
      const boxes = await actions.evaluateAll((nodes) =>
        nodes.map((node) => {
          const box = node.getBoundingClientRect();
          return { top: Math.round(box.top), width: box.width, height: box.height };
        }),
      );
      expect(boxes.length).toBeGreaterThanOrEqual(5);
      expect(new Set(boxes.map((box) => box.top)).size).toBe(1);
      for (const box of boxes) {
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      // Drawn as a mark, still named for a screen reader.
      await expect(page.getByRole('button', { name: 'Theme', exact: true })).toBeVisible();
      expect((await page.locator('.toolbar').boundingBox())?.height).toBeLessThanOrEqual(120);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);

      // The narrowest phone keeps two rows in both languages, nothing overlapping.
      for (const language of ['en', 'vi']) {
        await page.setViewportSize({ width: 320, height: 640 });
        if (language === 'vi')
          await page.evaluate(() => document.getElementById('language')?.click());
        const narrow = await page.evaluate(() => {
          const rect = (node: Element) => node.getBoundingClientRect();
          const shown = [...document.querySelectorAll('.toolbar .btn')]
            .map(rect)
            .filter((box) => box.width > 0);
          const overlaps = shown.some((one, index) =>
            shown
              .slice(index + 1)
              .some(
                (two) =>
                  one.left < two.right - 1 &&
                  two.left < one.right - 1 &&
                  one.top < two.bottom - 1 &&
                  two.top < one.bottom - 1,
              ),
          );
          return {
            height: (document.querySelector('.toolbar') as Element).getBoundingClientRect().height,
            rows: new Set(shown.map((box) => Math.round(box.top))).size,
            inside: shown.every((box) => box.left >= 0 && box.right <= window.innerWidth),
            small: shown.filter((box) => box.width < 44 || box.height < 44).length,
            overlaps,
          };
        });
        expect(narrow, language).toMatchObject({ inside: true, small: 0, overlaps: false });
        expect(narrow.rows, language).toBe(2);
        expect(narrow.height, language).toBeLessThanOrEqual(120);
      }
    },
    page,
  );
});
