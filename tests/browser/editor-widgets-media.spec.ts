import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import type { JsonValue } from '../../src/json.js';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const workspace = browserWorkspace('editor-widgets-media');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n% test file\n', 'latin1');
const WAV = Buffer.concat([
  Buffer.from('RIFF$\u0000\u0000\u0000WAVEfmt ', 'latin1'),
  Buffer.alloc(16),
]);

function reportSpec(): JsonValue {
  return {
    version: 1,
    meta: { title: 'Quarterly report', locale: 'en' },
    state: { metric: 'cost' },
    datasets: {
      revenue: [
        { quarter: 'Q1', region: 'North', amount: 12 },
        { quarter: 'Q2', region: 'North', amount: 18 },
        { quarter: 'Q1', region: 'South', amount: 9 },
        { quarter: 'Q2', region: 'South', amount: 11 },
      ],
    },
    blocks: [
      { type: 'hero', title: 'Quarterly report', description: 'Numbers for the board.' },
      { type: 'text', id: 'intro', text: 'Revenue grew this quarter.' },
      {
        type: 'kpi',
        id: 'headline',
        items: [
          { label: 'Revenue', value: '$1.2M', delta: '+8%', trend: 'up' },
          { label: 'Churn', value: '2.1%' },
        ],
      },
      {
        type: 'chart',
        id: 'inline-chart',
        kind: 'bar',
        title: 'Inline',
        labels: ['A', 'B'],
        series: [{ label: 'Count', values: [3, 5] }],
      },
      {
        type: 'chart',
        id: 'bound-chart',
        kind: 'line',
        title: 'Bound',
        dataRef: 'revenue',
        x: { field: 'quarter' },
        y: { field: 'amount' },
        series: { field: 'region' },
      },
      {
        type: 'section',
        id: 'details',
        title: 'Details',
        blocks: [
          { type: 'stats', id: 'nested-stats', items: [{ label: 'Users', value: '1,200' }] },
          {
            type: 'grid',
            id: 'layout',
            columns: 2,
            blocks: [
              { type: 'text', id: 'left', text: 'Left' },
              { type: 'text', id: 'right', text: 'Right' },
            ],
          },
        ],
      },
      {
        type: 'select',
        id: 'metric-select',
        label: 'Metric',
        bind: 'state.metric',
        options: [
          { value: 'cost', label: 'Cost' },
          { value: 'latency', label: 'Latency' },
        ],
      },
      {
        type: 'button',
        id: 'jump',
        label: 'Show details',
        on: { click: [{ action: 'expand', target: 'details' }] },
      },
    ],
  };
}

function open(name: string, spec: JsonValue): string {
  return `file://${workspace.write(name, compile(spec, { editable: true }).html)}`;
}

type Status = { mode: string; dirty: boolean; problems: string[] };

async function editorSpec(target: Page): Promise<Record<string, JsonValue>> {
  return target.evaluate(() =>
    (window as unknown as { akEditor: { spec: () => Record<string, JsonValue> } }).akEditor.spec(),
  );
}

async function status(target: Page): Promise<Status> {
  return target.evaluate(() =>
    (window as unknown as { akEditor: { status: () => Status } }).akEditor.status(),
  );
}

function block(spec: Record<string, JsonValue>, id: string): Record<string, JsonValue> {
  let found: Record<string, JsonValue> | undefined;
  const walk = (value: JsonValue): void => {
    if (found !== undefined) return;
    if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === 'object') {
      if (value.id === id && typeof value.type === 'string') found = value;
      else Object.values(value).forEach(walk);
    }
  };
  walk(spec.blocks as JsonValue);
  if (found === undefined) throw new Error(`no block ${id}`);
  return found;
}

async function edit(target: Page): Promise<void> {
  await target.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(target.locator('.ak-ed-doc')).toBeVisible();
}

async function insert(target: Page, label: string): Promise<void> {
  await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
  await target.getByRole('button', { name: 'Insert' }).click();
  await target.getByRole('option', { name: label }).click();
}

async function insertFile(
  target: Page,
  label: string,
  file: { name: string; mimeType: string; buffer: Buffer },
): Promise<void> {
  const chooser = target.waitForEvent('filechooser');
  await insert(target, label);
  await (await chooser).setFiles(file);
}

test.describe('editor widgets and media', () => {
  test('builds the insert menu from the registry, grouped by category', async ({
    page: target,
  }) => {
    await target.goto(open('menu', reportSpec()));
    await edit(target);
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.getByRole('button', { name: 'Insert' }).click();
    const menu = target.getByRole('listbox', { name: 'Insert block' });
    await expect(menu.getByRole('group')).toHaveText([
      /^Text/u,
      /^Data/u,
      /^Media/u,
      /^Structure/u,
    ]);
    for (const name of ['Paragraph', 'KPI row', 'Chart', 'Timeline', 'Image', 'File attachment']) {
      await expect(menu.getByRole('option', { name: new RegExp(name, 'u') })).toHaveCount(1);
    }
    // Opaque blocks (3D, layouts, interactive widgets) are never offered.
    await expect(menu.getByRole('option', { name: /3D|Grid|Tabs/u })).toHaveCount(0);
    await target.keyboard.press('Escape');
  });

  test('inserts a KPI row with valid defaults and edits it in the inspector', async ({
    page: target,
  }) => {
    await target.goto(open('kpi', reportSpec()));
    await edit(target);
    await insert(target, 'KPI row');
    await expect(target.locator('.ak-ed-widget[data-type="kpi"]')).toHaveCount(2);
    const widget = target.locator('.ak-ed-widget[data-type="kpi"]:not([data-block-id="headline"])');
    await widget.getByRole('button', { name: /Edit/u }).click();
    const panel = target.locator('#ak-ed-inspector');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'KPI row' })).toBeVisible();
    await panel.getByLabel('Title').fill('Pipeline');
    await panel.getByLabel('Title').press('Tab');
    const spec = await editorSpec(target);
    const added = (spec.blocks as Record<string, JsonValue>[]).find(
      (entry) => entry.type === 'kpi' && entry.id !== 'headline',
    );
    expect(added?.title).toBe('Pipeline');
    expect(added?.items).toHaveLength(2);
    expect((await status(target)).problems).toEqual([]);
    expect(() => compile(spec)).not.toThrow();
  });

  test('configures an inline chart and keeps a bound chart binding', async ({ page: target }) => {
    await target.goto(open('chart', reportSpec()));
    await edit(target);
    await target.evaluate(() =>
      (window as unknown as { akEditor: { inspect: (id: string) => boolean } }).akEditor.inspect(
        'inline-chart',
      ),
    );
    const panel = target.locator('#ak-ed-inspector');
    await panel.getByLabel('Chart type').selectOption('line');
    const values = panel.getByLabel('Values');
    await values.fill('3, 8');
    await values.press('Tab');
    let spec = await editorSpec(target);
    expect(block(spec, 'inline-chart')).toMatchObject({
      kind: 'line',
      series: [{ label: 'Count', values: [3, 8] }],
    });
    // A value that is not a number list is refused inline, not saved.
    await values.fill('3, x');
    await values.press('Tab');
    await expect(values).toHaveAttribute('aria-invalid', 'true');
    expect(block(await editorSpec(target), 'inline-chart').series).toEqual([
      { label: 'Count', values: [3, 8] },
    ]);

    await target.evaluate(() =>
      (window as unknown as { akEditor: { inspect: (id: string) => boolean } }).akEditor.inspect(
        'bound-chart',
      ),
    );
    await expect(panel.getByText(/Kept as written/u)).toBeVisible();
    await panel.getByLabel('Title').fill('Revenue by quarter');
    await panel.getByLabel('Title').press('Tab');
    spec = await editorSpec(target);
    expect(block(spec, 'bound-chart')).toEqual({
      type: 'chart',
      id: 'bound-chart',
      kind: 'line',
      title: 'Revenue by quarter',
      dataRef: 'revenue',
      x: { field: 'quarter' },
      y: { field: 'amount' },
      series: { field: 'region' },
    });
    expect(() => compile(spec)).not.toThrow();
  });

  test('flags invalid props and undo restores them', async ({ page: target }) => {
    await target.goto(open('invalid', reportSpec()));
    await edit(target);
    await target.evaluate(() =>
      (window as unknown as { akEditor: { inspect: (id: string) => boolean } }).akEditor.inspect(
        'headline',
      ),
    );
    const label = target.locator('#ak-ed-inspector').getByLabel('Label').first();
    await label.fill('');
    await label.press('Tab');
    await expect(label).toHaveAttribute('aria-invalid', 'true');
    await expect(target.locator('.ak-ed-status')).toHaveText(
      /Needs a fix: KPI row: Label is empty/u,
    );
    await expect(target.getByRole('button', { name: 'Download copy' })).toBeDisabled();
    await target.getByRole('button', { name: 'Undo' }).click();
    await expect(target.locator('.ak-ed-status')).toHaveText(/No changes/u);
  });

  test('embeds a local image with alt text and caption, offline', async ({ page: target }) => {
    const requests: string[] = [];
    target.on('request', (request) => requests.push(request.url()));
    await target.goto(open('image', reportSpec()));
    await edit(target);
    await insertFile(target, 'Image', { name: 'chart.png', mimeType: 'image/png', buffer: PNG });
    const panel = target.locator('#ak-ed-inspector');
    await expect(panel.getByRole('heading', { name: 'Image' })).toBeVisible();
    await expect(target.locator('.ak-ed-status')).toHaveText(/Alt text is empty/u);
    await panel.getByLabel('Alt text').fill('Revenue chart');
    await panel.getByLabel('Alt text').press('Tab');
    await panel.getByLabel('Caption').fill('Source: finance');
    await panel.getByLabel('Caption').press('Tab');
    const spec = await editorSpec(target);
    const image = (spec.blocks as Record<string, JsonValue>[]).find(
      (entry) => entry.type === 'image',
    );
    expect(image).toMatchObject({ alt: 'Revenue chart', caption: 'Source: finance' });
    const id = String(image?.src).replace('asset:', '');
    // The id and the recorded digest come from the bytes, so history can store the file once.
    const sha256 = createHash('sha256').update(PNG).digest('hex');
    expect(id).toBe(`image-${sha256.slice(0, 16)}`);
    expect(spec.assets).toEqual({
      [id]: { type: 'image/png', data: PNG.toString('base64'), name: 'chart.png', sha256 },
    });
    expect(requests.every((url) => /^(file|data|blob):/u.test(url))).toBe(true);

    // The downloaded copy compiles to one offline page that shows the image.
    const [file] = await Promise.all([
      target.waitForEvent('download'),
      target.getByRole('button', { name: 'Download copy' }).click(),
    ]);
    const saved = JSON.parse(readFileSync((await file.path()) as string, 'utf8'));
    const published = workspace.write('image-published', compile(saved).html);
    const fresh = await target.context().newPage();
    const loaded: string[] = [];
    fresh.on('request', (request) => loaded.push(request.url()));
    await fresh.goto(`file://${published}`);
    const shown = fresh.locator('img[alt="Revenue chart"]');
    await expect(shown).toBeVisible();
    // The image is decoded after the page has loaded.
    await expect
      .poll(() => shown.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBe(1);
    expect(loaded.every((url) => /^(file|data):/u.test(url))).toBe(true);
    await fresh.close();
  });

  test('refuses unsupported and oversized files with a clear message', async ({ page: target }) => {
    await target.goto(open('refuse', reportSpec()));
    await edit(target);
    await insertFile(target, 'Image', {
      name: 'logo.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    await expect(target.locator('.ak-ed-status')).toHaveText(
      /image\/svg\+xml files cannot be embedded/u,
    );
    await insertFile(target, 'Image', {
      name: 'fake.png',
      mimeType: 'image/png',
      buffer: Buffer.from('not a png'),
    });
    await expect(target.locator('.ak-ed-status')).toHaveText(/not image\/png/u);
    const big = Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]);
    await insertFile(target, 'Image', { name: 'big.png', mimeType: 'image/png', buffer: big });
    await expect(target.locator('.ak-ed-status')).toHaveText(/at most 8\.0 MB/u);
    await insertFile(target, 'Image', {
      name: 'doc.pdf',
      mimeType: 'application/pdf',
      buffer: PDF,
    });
    await expect(target.locator('.ak-ed-status')).toHaveText(/choose image/u);
    await expect(target.locator('.ak-ed-widget[data-type="image"]')).toHaveCount(0);
    expect((await editorSpec(target)).assets).toBeUndefined();
  });

  test('keeps a refusal on screen until the content changes', async ({ page: target }) => {
    await target.goto(open('refuse-kept', reportSpec()));
    await edit(target);
    await insertFile(target, 'Image', {
      name: 'logo.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    });
    const refused = /image\/svg\+xml files cannot be embedded/u;
    await expect(target.locator('.ak-ed-status')).toHaveText(refused);
    // A mode switch re-renders the status without changing the content.
    await target.getByRole('button', { name: 'Review' }).click();
    await target.getByRole('button', { name: 'Edit' }).click();
    await expect(target.locator('.ak-ed-status')).toHaveText(refused);
    // An edit to the content clears it.
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    await target.keyboard.type('Now ');
    await expect(target.locator('.ak-ed-status')).not.toHaveText(refused);
  });

  test('counts files added in this session toward the 32-file cap', async ({ page: target }) => {
    // 31 files already embedded, each used by an image.
    const base = reportSpec() as Record<string, JsonValue>;
    const assets: Record<string, JsonValue> = {};
    const images: JsonValue[] = [];
    for (let index = 0; index < 31; index += 1) {
      const data = Buffer.concat([PNG, Buffer.from([index])]).toString('base64');
      assets[`pic-${index}`] = { type: 'image/png', data };
      images.push({
        type: 'image',
        id: `img-${index}`,
        src: `asset:pic-${index}`,
        alt: `${index}`,
      });
    }
    base.assets = assets;
    base.blocks = [...(base.blocks as JsonValue[]), ...images];
    await target.goto(open('cap', base));
    await edit(target);
    await insertFile(target, 'Image', { name: 'one.png', mimeType: 'image/png', buffer: PNG });
    await expect(target.locator('.ak-ed-widget[data-type="image"]')).toHaveCount(32);
    const other = Buffer.concat([PNG, Buffer.from('second')]);
    await insertFile(target, 'Image', { name: 'two.png', mimeType: 'image/png', buffer: other });
    await expect(target.locator('.ak-ed-status')).toHaveText(/at most 32 files/u);
    const spec = await editorSpec(target);
    expect(Object.keys(spec.assets as Record<string, JsonValue>)).toHaveLength(32);
  });

  test('hides the Insert tooltip while the insert menu is open', async ({ page: target }) => {
    await target.goto(open('tip', reportSpec()));
    await edit(target);
    await target.locator('.ak-ed-doc [data-block-id="intro"]').click();
    const insertButton = target.getByRole('button', { name: 'Insert' });
    await insertButton.hover();
    const tip = target.locator('.ak-ed-tip', { hasText: 'Insert a block' });
    await expect(tip).toBeVisible();
    await insertButton.click();
    await expect(target.getByRole('listbox', { name: 'Insert block' })).toBeVisible();
    await expect(insertButton).toHaveAttribute('aria-expanded', 'true');
    await expect(tip).toBeHidden();
    await target.keyboard.press('Escape');
    await expect(target.getByRole('listbox', { name: 'Insert block' })).toBeHidden();
    await expect(insertButton).toHaveAttribute('aria-expanded', 'false');
  });

  test('embeds audio and attachments with accessible fallbacks', async ({ page: target }) => {
    await target.goto(open('audio', reportSpec()));
    await edit(target);
    await insertFile(target, 'Audio', { name: 'note.wav', mimeType: 'audio/wav', buffer: WAV });
    const panel = target.locator('#ak-ed-inspector');
    await expect(target.locator('.ak-ed-status')).toHaveText(/Description is empty/u);
    await panel.getByLabel('Description').fill('A spoken summary of the quarter.');
    await panel.getByLabel('Description').press('Tab');
    await insertFile(target, 'File attachment', {
      name: 'board-pack.pdf',
      mimeType: 'application/pdf',
      buffer: PDF,
    });
    await expect(panel.getByRole('heading', { name: 'File attachment' })).toBeVisible();
    await panel.getByLabel('Caption').fill('Board pack');
    await panel.getByLabel('Caption').press('Tab');
    expect((await status(target)).problems).toEqual([]);
    const spec = await editorSpec(target);
    const audio = (spec.blocks as Record<string, JsonValue>[]).find(
      (entry) => entry.type === 'audio',
    );
    expect(audio).toMatchObject({
      title: 'note',
      fallback: { description: 'A spoken summary of the quarter.' },
    });
    const html = compile(spec).html;
    expect(html).toMatch(/media-src data: /u);
    expect(html).toContain('A spoken summary of the quarter.');
    expect(html).toMatch(
      /<a class="ak-attachment-link" download="board-pack\.pdf" href="data:application\/pdf;base64,/u,
    );
  });

  test('guards removals and copies that affect references', async ({ page: target }) => {
    await target.goto(open('guards', reportSpec()));
    await edit(target);
    // The button targets the section: deleting it is refused with the reason.
    await target.locator('.ak-ed-doc [data-block-id="details"] .ak-ed-section-title').click();
    await target.getByRole('button', { name: 'Delete block' }).click();
    await expect(target.locator('.ak-ed-status')).toHaveText(/targets "details"/u);
    expect(block(await editorSpec(target), 'details').type).toBe('section');

    // A locked layout copies with fresh nested ids, and the copy compiles.
    await target.locator('.ak-ed-locked[data-block-id="layout"]').click();
    await target.getByRole('button', { name: 'Duplicate' }).click();
    const spec = await editorSpec(target);
    const section = block(spec, 'details');
    const layouts = (section.blocks as Record<string, JsonValue>[]).filter(
      (entry) => entry.type === 'grid',
    );
    expect(layouts).toHaveLength(2);
    expect(
      ((layouts[1]?.blocks ?? []) as Record<string, JsonValue>[]).map((entry) => entry.id),
    ).toEqual(['left-copy', 'right-copy']);
    expect((await status(target)).problems).toEqual([]);
    expect(() => compile(spec)).not.toThrow();
  });

  test('keeps nested components and viewer state out of the saved spec', async ({
    page: target,
  }) => {
    await target.goto(open('viewer', reportSpec()));
    // A reader changes the bound select in Read mode.
    await target.locator('#ak-main-content select').selectOption('latency');
    await edit(target);
    const preview = target.locator('.ak-ed-locked[data-block-id="metric-select"] select');
    await expect(preview).toHaveValue('cost');
    await target.evaluate(() =>
      (window as unknown as { akEditor: { inspect: (id: string) => boolean } }).akEditor.inspect(
        'nested-stats',
      ),
    );
    const value = target.locator('#ak-ed-inspector').getByLabel('Value');
    await value.fill('1,350');
    await value.press('Tab');
    const spec = await editorSpec(target);
    expect(spec.state).toEqual({ metric: 'cost' });
    expect(block(spec, 'nested-stats').items).toEqual([{ label: 'Users', value: '1,350' }]);
    expect(block(spec, 'layout')).toEqual(
      (reportSpec() as { blocks: JsonValue[] }).blocks
        .flatMap((entry) => ((entry as Record<string, JsonValue>).blocks as JsonValue[]) ?? [])
        .find((entry) => (entry as Record<string, JsonValue>).id === 'layout'),
    );
  });

  test('repeat edits and teardown leave no listeners behind', async ({ page: target }) => {
    await target.addInitScript(() => {
      // Live listeners, keyed the way the DOM dedupes them (type, listener,
      // capture), so a repeated or stray remove cannot skew the count.
      type Entry = { type: string; listener: unknown; capture: boolean };
      const live = { window: [] as Entry[], document: [] as Entry[] };
      const capture = (options: unknown) =>
        typeof options === 'boolean'
          ? options
          : Boolean((options as { capture?: boolean } | undefined)?.capture);
      const drop = (list: Entry[], type: string, listener: unknown, capt: boolean) => {
        const index = list.findIndex(
          (entry) => entry.type === type && entry.listener === listener && entry.capture === capt,
        );
        if (index !== -1) list.splice(index, 1);
      };
      const wrap = (owner: EventTarget, list: Entry[]) => {
        const add = owner.addEventListener.bind(owner);
        const remove = owner.removeEventListener.bind(owner);
        owner.addEventListener = (type: string, listener: unknown, options?: unknown) => {
          const capt = capture(options);
          const signal = (options as { signal?: AbortSignal } | undefined)?.signal;
          if (signal?.aborted !== true) {
            drop(list, type, listener, capt);
            list.push({ type, listener, capture: capt });
            signal?.addEventListener('abort', () => drop(list, type, listener, capt));
          }
          add(type, listener as EventListener, options as AddEventListenerOptions);
        };
        owner.removeEventListener = (type: string, listener: unknown, options?: unknown) => {
          drop(list, type, listener, capture(options));
          remove(type, listener as EventListener, options as EventListenerOptions);
        };
      };
      wrap(window, live.window);
      wrap(document, live.document);
      (
        window as unknown as { __listeners: () => { window: number; document: number } }
      ).__listeners = () => ({ window: live.window.length, document: live.document.length });
    });
    await target.goto(open('teardown', reportSpec()));
    const listeners = () =>
      target.evaluate(() =>
        (
          window as unknown as { __listeners: () => { window: number; document: number } }
        ).__listeners(),
      );
    const cycle = async () => {
      await edit(target);
      await insert(target, 'Stats');
      await target
        .locator('.ak-ed-widget[data-type="stats"]')
        .last()
        .getByRole('button', { name: /Edit/u })
        .click();
      await target.locator('#ak-ed-inspector').getByLabel('Title').fill('Again');
      await target.locator('#ak-ed-inspector').getByLabel('Title').press('Tab');
      await target.keyboard.press('Escape');
      await target.locator('.ak-ed-widget[data-type="stats"]').last().click();
      await target.getByRole('button', { name: 'Delete block' }).click();
      await target.getByRole('button', { name: 'Review' }).click();
      await target.getByRole('button', { name: 'Read' }).click();
    };
    await cycle();
    const after = await listeners();
    for (let round = 0; round < 5; round += 1) await cycle();
    // The page's own runtime may drop one-shot listeners (print) on its own
    // schedule; what matters is that edit rounds never add any.
    const end = await listeners();
    expect(end.window).toBeLessThanOrEqual(after.window);
    expect(end.document).toBeLessThanOrEqual(after.document);
    await expect(target.locator('.ak-ed-inspector')).toHaveCount(1);
    await expect(target.locator('.ak-ed-inspector-form > *')).toHaveCount(0);
    await expect(target.locator('.ak-ed-file')).toHaveCount(0);
    await expect(target.locator('.ak-ed-widget[data-type="stats"]')).toHaveCount(1);
  });
});
