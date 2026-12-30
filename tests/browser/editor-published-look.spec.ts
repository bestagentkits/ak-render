import { expect, type Page, test } from '@playwright/test';
import { buildEditorCompiler } from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/editor/editable-compiler.js';
import type { JsonValue } from '../../src/json.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('editor-published-look');
let bundle: string;

test.beforeAll(async () => {
  bundle = await buildEditorCompiler();
});

const SPEC = {
  version: 1,
  meta: { title: 'Quarterly review', locale: 'en' },
  blocks: [
    {
      type: 'hero',
      id: 'top',
      eyebrow: 'Finance, third quarter',
      title: 'Quarterly performance review',
      description: 'What changed and why.',
      actions: [{ label: 'Read the plan', href: 'https://example.com/plan' }],
    },
    { type: 'callout', id: 'risk', tone: 'warning', title: 'Freight', text: 'Costs rose.' },
    {
      type: 'list',
      id: 'next',
      title: 'Next steps',
      items: [{ text: 'Renegotiate' }, { text: 'Review prices' }],
    },
    {
      type: 'table',
      id: 'regions',
      title: 'By region',
      columns: ['Region', 'Revenue', 'Margin'],
      rows: [['North', '42', '12%']],
    },
  ],
};

async function open(page: Page, name: string): Promise<void> {
  const { html } = compileEditable(SPEC as unknown as JsonValue, { editorCompiler: bundle });
  await page.goto(`file://${workspace.write(name, html)}`);
}

const edit = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true }).click();

const editorSpec = (page: Page): Promise<unknown> =>
  page.evaluate(() => (window as unknown as { akEditor: { spec: () => unknown } }).akEditor.spec());

test('Edit keeps what the published page shows, and changes nothing', async ({ page }) => {
  await open(page, 'look.html');
  const size = (selector: string) =>
    page.locator(selector).evaluate((node) => getComputedStyle(node).fontSize);
  const published = await size('main:not(.ak-ed-doc) .ak-hero h1');
  await edit(page);
  const editor = page.locator('.ak-ed-doc');
  const before = await editorSpec(page);

  await expect(editor.locator('.ak-hero .ak-eyebrow')).toHaveText('Finance, third quarter');
  await expect(editor.locator('.ak-hero .ak-hero-actions')).toContainText('Read the plan');
  await expect(editor.locator('.ak-hero h1')).toHaveAttribute('data-ak-word', /\d+/u);
  await expect(editor.locator('.ak-hero h1 .ak-word > span')).toHaveText([
    'Quarterly',
    'performance',
    'review',
  ]);
  expect(await size('.ak-ed-doc .ak-hero h1')).toBe(published);
  await expect(editor.locator('.ak-callout > .ak-label')).toHaveText('Warning');
  await expect(editor.getByRole('heading', { name: 'Next steps' })).toBeVisible();
  await expect(editor.getByRole('heading', { name: 'By region' })).toBeVisible();
  const tops = await editor
    .locator('.ak-ed-table tbody tr:last-child > *')
    .evaluateAll((cells) => cells.map((cell) => Math.round(cell.getBoundingClientRect().top)));
  expect(tops.length).toBe(3);
  expect(new Set(tops).size).toBe(1);

  // What is drawn around the text is a view: it never reaches the spec.
  expect(await editorSpec(page)).toEqual(before);
  expect(JSON.stringify(before)).not.toContain('ak-word');

  await editor.locator('.ak-hero h1').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' soon');
  await expect(editor.locator('.ak-hero h1 .ak-word > span').last()).toHaveText('soon');
  const typed = (await editorSpec(page)) as { blocks: Record<string, unknown>[] };
  expect(typed.blocks[0]).toMatchObject({
    title: 'Quarterly performance review soon',
    eyebrow: 'Finance, third quarter',
  });
});

const MATCHED = ['editorial', 'crimson-press', 'newspaper', 'research-notebook', 'swiss-clean'];

/** The type and colour a skin gives the first element a selector matches. */
const voice = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((node) => {
      const style = getComputedStyle(node);
      return [
        style.fontFamily,
        style.fontSize,
        style.fontStyle,
        style.fontWeight,
        style.letterSpacing,
        style.textTransform,
        style.color,
      ];
    });

for (const preset of MATCHED) {
  test(`Edit keeps the callout title and code caption of ${preset}`, async ({ page }) => {
    const spec = {
      version: 1,
      meta: { title: 'Notes', locale: 'en' },
      theme: { preset },
      blocks: [
        { type: 'callout', id: 'risk', tone: 'warning', title: 'Freight', text: 'Costs rose.' },
        { type: 'code', id: 'run', title: 'Run it', language: 'sh', text: 'echo ok' },
      ],
    };
    const { html } = compileEditable(spec as unknown as JsonValue, { editorCompiler: bundle });
    await page.goto(`file://${workspace.write(`voice-${preset}.html`, html)}`);
    const title = await voice(page, 'main:not(.ak-ed-doc) .ak-callout p > strong');
    const caption = await voice(page, 'main:not(.ak-ed-doc) .ak-code-head .ak-label');
    await edit(page);
    expect(await voice(page, '.ak-ed-doc .ak-ed-callout-title > strong')).toEqual(title);
    expect(await voice(page, '.ak-ed-doc .ak-code-head .ak-label')).toEqual(caption);
    expect(JSON.stringify(await editorSpec(page))).not.toContain('<strong>');

    // Typing into the title stays plain text, drawn the same way.
    await page.locator('.ak-ed-callout-title').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' costs');
    await expect(page.locator('.ak-ed-callout-title > strong')).toHaveText('Freight costs');
    const typed = (await editorSpec(page)) as { blocks: Record<string, unknown>[] };
    expect(typed.blocks[0]).toMatchObject({ title: 'Freight costs' });
  });
}

test('the floating bar is solid, and Save keeps its options beside it', async ({ browser }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      colorScheme,
    });
    const page = await context.newPage();
    await open(page, `bar-${colorScheme}.html`);
    await edit(page);
    // Nothing of the page shows through: an opaque colour under the surface tint.
    const fill = await page
      .locator('.ak-ed-bar')
      .evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(fill, colorScheme).not.toMatch(/transparent|rgba\([^)]*,\s*0?\.\d+\)|\/\s*0?\.\d+/u);

    const save = await page.locator('.ak-ed-save').boundingBox();
    const options = await page.getByRole('button', { name: 'More options' }).boundingBox();
    if (save === null || options === null) throw new Error('the save controls are not shown');
    expect(options.width).toBeGreaterThanOrEqual(44);
    expect(options.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(options.x - (save.x + save.width))).toBeLessThanOrEqual(1);
    expect(Math.round(options.y)).toBe(Math.round(save.y));
    await context.close();
  }
});
