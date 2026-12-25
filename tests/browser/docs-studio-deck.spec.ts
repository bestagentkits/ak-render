import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium, expect, type Page, test } from '@playwright/test';
import { parse } from 'yaml';
import { buildDeckEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { run } from '../../src/cli.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('docs-studio-deck');
const executablePath = chromium.executablePath();
let bundle: string;

// Trace recording injects a script into every frame, and the editor's slide frames are
// sandboxed without scripts, so each one would log an error the editor never causes.
test.use({ trace: 'off' });

test.beforeAll(async () => {
  bundle = await buildDeckEditorCompiler();
});

const DECK = `# kept comment
kind: deck
version: 1
meta: { title: Harbor review, lang: en }
slides:
  - id: intro
    layout: title-content
    notes: SENTINEL-NOTES
    objects:
      - { id: title, type: text, slot: title, text: Where we are, locks: [content] }
      - { id: body, type: text, slot: body, text: Imports are up }
  - id: cloud
    layout: title-content
    objects:
      - { id: cloud-title, type: text, slot: title, text: The survey }
      - id: points
        type: block
        slot: body
        block: { type: point-cloud-3d, src: data/points.csv, summary: Survey points. }
`;
const POINTS = 'x,y,z\n0,0,0\n1,2,3\n4,5,6\n7,1,2\n';

async function withStudio(
  page: Page,
  task: (context: { studio: DocsStudio; root: string }) => Promise<void>,
): Promise<void> {
  const root = join(workspace.dir(), test.info().testId);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'talk.yaml'), DECK);
  writeFileSync(join(root, 'data/points.csv'), POINTS);
  const studio = await startDocsStudio({ root, deckCompiler: bundle, chromium: executablePath });
  const problems: string[] = [];
  const outside: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith(new URL(studio.url).origin) && !/^(data|blob|about):/u.test(url)) {
      outside.push(url);
    }
  });
  try {
    await page.goto(studio.url);
    await task({ studio, root });
    expect(problems.filter((said) => !/status of 422|'beforeunload'/u.test(said))).toEqual([]);
    expect(outside).toEqual([]);
  } finally {
    await studio.close();
  }
}

const editor = (page: Page) => page.frameLocator('#frame-host iframe:not(.loading)');
const listed = (page: Page, path: string) =>
  page.locator('#docs button', { hasText: path }).first();

async function exported(page: Page, choice: RegExp): Promise<{ name: string; bytes: Buffer }> {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.locator('#export-dialog');
  await dialog.getByRole('radio', { name: choice }).check();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.locator('button[type="submit"]').click(),
  ]);
  return {
    name: download.suggestedFilename(),
    bytes: readFileSync((await download.path()) as string),
  };
}

/** The same deck through the command line, in a folder of its own. */
async function cli(root: string, out: string, ...argv: string[]): Promise<string> {
  const held = mkdtempSync(join(dirname(root), 'cli-'));
  let said = '';
  const io = { stdout: () => {}, stderr: (line: string) => (said += line) };
  const code = await run([...argv, '--out', join(held, out)], io);
  expect(code, said).toBe(0);
  return held;
}

test('a deck is created, edited, unlocked, duplicated and moved in Studio', async ({ page }) => {
  await withStudio(page, async ({ root }) => {
    await page.locator('#new').click();
    const form = page.locator('#name-dialog');
    await form.getByRole('radio', { name: 'Slide deck' }).check();
    await form.getByLabel('Title').fill('Kickoff');
    await form.getByLabel('File name').fill('kickoff.yaml');
    await form.getByRole('button', { name: 'Create' }).click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(1);
    expect(parse(readFileSync(join(root, 'kickoff.yaml'), 'utf8'))).toMatchObject({ kind: 'deck' });

    await page.locator('#q').fill('harbor');
    await expect(listed(page, 'kickoff.yaml')).toHaveCount(0);
    await listed(page, 'talk.yaml').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);
    await page.locator('#q').fill('');

    // One history, Studio's own.
    await expect(editor(page).getByRole('button', { name: 'History' })).toBeHidden();

    // The point cloud is drawn from the file beside the deck.
    await editor(page).locator('.ak-de-slide').nth(1).click();
    await expect(
      editor(page).frameLocator('.ak-de-canvas iframe').getByText('Survey points.').first(),
    ).toBeAttached();
    await editor(page).locator('.ak-de-slide').nth(0).click();

    await editor(page).getByLabel('Speaker notes').fill('Say thank you');
    await editor(page).locator('.ak-de-obj[data-object="title"]').click();
    await editor(page).locator('[data-lock="content"]').uncheck();
    await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect
      .poll(() => readFileSync(join(root, 'talk.yaml'), 'utf8'))
      .toContain('Say thank you');
    const saved = readFileSync(join(root, 'talk.yaml'), 'utf8');
    expect(saved).toContain('# kept comment');
    expect(saved).not.toContain('locks: [');

    await page.getByRole('button', { name: 'Duplicate' }).click();
    await expect(form.getByLabel('File name')).toHaveValue('talk-copy.yaml');
    await form.getByRole('button', { name: 'Duplicate' }).click();
    await expect(page.locator('#path')).toContainText('talk-copy.yaml');
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);

    await page.getByRole('button', { name: 'Rename' }).click();
    await form.getByLabel('File name').fill('q3/review.yaml');
    await form.getByRole('button', { name: 'Rename' }).click();
    await expect(page.locator('#path')).toContainText('q3/review.yaml');
    expect(readFileSync(join(root, 'q3/data/points.csv'), 'utf8')).toBe(POINTS);
    expect(existsSync(join(root, 'talk-copy.yaml'))).toBe(false);

    // Reopened after a reload, from disk.
    await page.reload();
    await listed(page, 'q3/review.yaml').click();
    await expect(editor(page).getByLabel('Speaker notes')).toHaveValue('Say thank you');
  });
});

test('PDF, images and presenter copies are the command line files', async ({ page }) => {
  test.setTimeout(180_000);
  await withStudio(page, async ({ root }) => {
    await listed(page, 'talk.yaml').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);
    const deck = join(root, 'talk.yaml');
    const browser = ['--chromium', executablePath];

    const presenter = await exported(page, /^Presenter copy/);
    expect(presenter.name).toBe('talk-presenter.html');
    let held = await cli(root, 'p.html', deck, '--presenter');
    expect(presenter.bytes.equals(readFileSync(join(held, 'p.html')))).toBe(true);

    const pdf = await exported(page, /^PDF/);
    expect(pdf.name).toBe('talk.pdf');
    held = await cli(root, 'talk.pdf', 'export', deck, '--format', 'pdf', ...browser);
    expect(pdf.bytes.equals(readFileSync(join(held, 'talk.pdf')))).toBe(true);

    const images = await exported(page, /^Images/);
    expect(images.name).toBe('talk.zip');
    held = await cli(root, 'talk.png', 'export', deck, '--format', 'png', ...browser);
    // Stored uncompressed, so each image stands in the archive byte for byte.
    for (const name of ['talk-001.png', 'talk-002.png']) {
      expect(images.bytes.includes(name)).toBe(true);
      expect(images.bytes.includes(readFileSync(join(held, name)))).toBe(true);
    }
  });
});

test('a deck rolls back from history, and a late save never replaces an outside edit', async ({
  page,
}) => {
  await withStudio(page, async ({ root }) => {
    const file = join(root, 'talk.yaml');
    const onDisk = () => readFileSync(file, 'utf8');
    await listed(page, 'talk.yaml').click();
    const notes = editor(page).getByLabel('Speaker notes');
    const save = editor(page).getByRole('button', { name: 'Save', exact: true });
    await notes.fill('Second thoughts');
    await save.click();
    await expect.poll(onDisk).toContain('Second thoughts');
    await expect(editor(page).locator('.ak-de-head .ak-ed-status')).toContainText('Saved');

    await page.locator('#history-toggle').click();
    const oldest = page.locator('#revisions > li').last();
    await oldest.getByRole('button', { name: 'Changes' }).click();
    await expect(oldest.locator('.changes')).toContainText('Second thoughts');
    await oldest.getByRole('button', { name: 'Restore' }).click();
    await page.locator('#confirm-yes').click();
    await expect.poll(onDisk).toContain('SENTINEL-NOTES');
    expect(onDisk()).not.toContain('Second thoughts');
    await expect(editor(page).getByLabel('Speaker notes')).toHaveValue('SENTINEL-NOTES');

    await editor(page).getByLabel('Speaker notes').fill('Mine');
    writeFileSync(file, onDisk().replace('Imports are up', 'Edited outside'));
    await editor(page).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor(page).locator('#ak-ed-save-confirm-text')).toContainText('changed on disk');
    await editor(page).locator('.ak-ed-confirm-cancel').click();
    expect(onDisk()).toContain('Edited outside');
    expect(onDisk()).not.toContain('Mine');
  });
});

test('a restore that loses a figure can be undone in Studio', async ({ page }) => {
  await withStudio(page, async ({ root }) => {
    const file = join(root, 'talk.yaml');
    writeFileSync(join(root, 'old.csv'), POINTS);
    writeFileSync(file, DECK.replace('data/points.csv', 'old.csv'));
    await listed(page, 'talk.yaml').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);
    // A second version, drawing another file, and only that one moves with the deck.
    writeFileSync(file, DECK);
    await page.reload();
    await listed(page, 'talk.yaml').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);
    await page.getByRole('button', { name: 'Rename' }).click();
    const form = page.locator('#name-dialog');
    await form.getByLabel('File name').fill('q3/review.yaml');
    await form.getByRole('button', { name: 'Rename' }).click();
    await expect(page.locator('#path')).toContainText('q3/review.yaml');
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);

    await page.locator('#history-toggle').click();
    await page.locator('#revisions > li').last().getByRole('button', { name: 'Restore' }).click();
    await expect(page.locator('#confirm-dialog')).toContainText('old.csv');
    await page.locator('#confirm-yes').click();
    await expect(page.locator('#problem')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rename' })).toBeEnabled();
    await expect(page.locator('#history-toggle')).toBeEnabled();
    if (await page.locator('#history').isHidden()) await page.locator('#history-toggle').click();
    await expect(page.locator('#revisions > li')).toHaveCount(3);

    // Back to the version from before the restore, without leaving Studio.
    await page.locator('#revisions > li').nth(1).getByRole('button', { name: 'Restore' }).click();
    await page.locator('#confirm-yes').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);
    await expect(page.locator('#problem')).toBeHidden();
    expect(parse(readFileSync(join(root, 'q3/review.yaml'), 'utf8')).slides).toHaveLength(2);
    expect(readFileSync(join(root, 'q3/review.yaml'), 'utf8')).toContain('data/points.csv');
  });
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`the unsaved draft card leaves the editor in view at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await withStudio(page, async () => {
      await listed(page, 'talk.yaml').click();
      await editor(page).getByLabel('Speaker notes').fill('Not saved yet');
      const status = editor(page).locator('.ak-de-head .ak-ed-status');
      await expect(status).toContainText(/draft/iu);
      page.once('dialog', (dialog) => void dialog.accept());
      await page.reload();
      await listed(page, 'talk.yaml').click();
      const card = editor(page).locator('.ak-ed-recover');
      await expect(card).toBeVisible();
      const [box, view] = await card.evaluate((node) => [
        node.getBoundingClientRect().toJSON(),
        { height: innerHeight, content: node.scrollHeight },
      ]);
      // As tall as what it says, not stretched between the bar and the bottom.
      expect(box.height).toBeLessThanOrEqual(view.content + 4);
      expect(box.height).toBeLessThanOrEqual(view.height * 0.5);
      await page.screenshot({ path: `/tmp/s239/draft-${width}.png` });
    });
  });
}

test('a refused export says why', async ({ page }) => {
  await withStudio(page, async () => {
    await listed(page, 'talk.yaml').click();
    await expect(editor(page).locator('.ak-de-slide')).toHaveCount(2);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.locator('#export-dialog');
    await dialog.getByRole('radio', { name: /^Editable/ }).check();
    await dialog.locator('button[type="submit"]').click();
    await expect(page.locator('body')).toContainText('data/points.csv');
    await expect(page.locator('body')).not.toContainText('does not pass validation');
  });
});
