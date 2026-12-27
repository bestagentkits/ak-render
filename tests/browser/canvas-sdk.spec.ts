import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { buildSync } from 'esbuild';
import type { CanvasEmbed, CanvasEvent, MountOptions } from '../../src/canvas/sdk/index.js';
import { board, nestedFrame } from '../unit/canvas-export-fixtures.js';

declare global {
  interface Window {
    CanvasSDK: typeof import('../../src/canvas/sdk/index.js');
    first: CanvasEmbed;
    second: CanvasEmbed;
    events: CanvasEvent[];
    code: (act: () => unknown) => Promise<string>;
    shortcut: string[];
  }
}
const entry = resolve('src/canvas/sdk/index.ts');
const script = buildSync({
  entryPoints: [entry],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  globalName: 'CanvasSDK',
  write: false,
}).outputFiles[0]?.text;
const file = JSON.stringify(
  board([
    {
      id: 'dot',
      type: 'shape',
      shape: 'rectangle',
      x: 20,
      y: 20,
      width: 40,
      height: 40,
      fills: [{ kind: 'solid', color: '#187D69' }],
    },
    {
      id: 'fixed',
      type: 'shape',
      shape: 'rectangle',
      x: 155,
      y: 20,
      width: 30,
      height: 30,
      locks: { geometry: true },
    },
    {
      id: 'title',
      type: 'text',
      text: 'Hội An',
      x: 12,
      y: 70,
      width: 175,
      height: 45,
      textStyle: { fontSize: 16 },
    },
  ]),
);
const editor: MountOptions = {
  versions: [2, 1],
  capabilities: ['edit', 'save', 'export'],
  label: 'First',
};
const viewer: MountOptions = {
  versions: [1],
  readOnly: true,
  capabilities: ['edit'],
  label: 'Second',
};

async function pair(page: Page, left = editor, right = viewer) {
  await page.setContent(`<style>button,select,img,svg,textarea{display:none!important}body{margin:0;display:flex}#a,#b{width:44%}</style>
  <div id="a"></div><div id="b"></div><input aria-label="Host">`);
  if (!script) throw new Error('Browser SDK bundle missing');
  await page.addScriptTag({ content: script });
  await page.evaluate(
    ([one, two]) => {
      window.code = async (action) => {
        try {
          await action();
          return 'unexpected success';
        } catch (error) {
          if (error instanceof window.CanvasSDK.CanvasError) return error.code;
          throw error;
        }
      };
      window.events = [];
      window.shortcut = [];
      document.addEventListener('keydown', (event) => window.shortcut.push(event.key));
      document.addEventListener('keypress', (event) =>
        window.shortcut.push(`keypress ${event.key}`),
      );
      window.first = window.CanvasSDK.mount(document.getElementById('a') as HTMLElement, one);
      window.second = window.CanvasSDK.mount(document.getElementById('b') as HTMLElement, two);
      window.first.subscribe((event) => window.events.push(event));
    },
    [left, right] as const,
  );
}

test('identical files have separate revisions, sessions and atomic undo batches', async ({
  page,
}) => {
  await pair(page, editor, editor);
  const result = await page.evaluate(async (source) => {
    const { first: a, second: b, code } = window;
    const [left, right] = await Promise.all([a.load(source), b.load(source)]);
    const base = String(left.revision);
    const old = a.save();
    const selected = a.select(['dot', 'dot']);
    const foreign = await code(() => b.apply([{ type: 'setName', name: 'Other' }], base));
    const commands = [
      { type: 'set' as const, id: 'dot', props: { x: 50 } },
      { type: 'set' as const, id: 'title', props: { text: 'Đà Nẵng' } },
    ];
    const editing = a.apply(commands, base);
    if (commands[0]) commands[0].props.x = 77;
    const busy = await code(() => a.load(source, base));
    const edit = await editing;
    const saved = a.save();
    const svg = a.export('board', 'svg');
    const repeat = a.export('board', 'svg');
    const html = a.export('board', 'html');
    const stale = await code(() => a.undo(base));
    const undo = await a.undo(saved.revision);
    const restored = a.save().source === old.source;
    const redo = await a.redo(String(undo.revision));
    const reapplied = a.save().source === saved.source;
    const noRevision = await code(() => a.load(saved.source));
    const reload = await a.load(saved.source, String(redo.revision));
    return {
      distinct: base !== right.revision && reload.revision !== redo.revision,
      selected: selected.selection,
      foreign,
      busy,
      stale,
      noRevision,
      edit,
      undo,
      restored,
      reapplied,
      reload,
      original: b.save().source === old.source && !b.state().selection.length && !b.state().canUndo,
      x: JSON.parse(saved.source).nodes.dot.x,
      title: JSON.parse(saved.source).nodes.title.text,
      svg: svg.content.includes('Đà Nẵng') && svg.content === repeat.content && !!svg.report,
      html: html.content.includes('Đà Nẵng') && !/<script\b/i.test(html.content),
      events: window.events.map((e) => e.type),
      safe: window.events.every(
        (e) => Object.isFrozen(e) && Object.isFrozen(e.state) && Object.isFrozen(e.state.selection),
      ),
    };
  }, file);
  expect(result).toMatchObject({
    distinct: true,
    selected: ['dot'],
    foreign: 'REVISION_CONFLICT',
    busy: 'BUSY',
    stale: 'REVISION_CONFLICT',
    noRevision: 'REVISION_CONFLICT',
    edit: { canUndo: true, canRedo: false },
    undo: { canUndo: false, canRedo: true },
    restored: true,
    reapplied: true,
    reload: { canUndo: false, canRedo: false, selection: [] },
    original: true,
    x: 50,
    title: 'Đà Nẵng',
    svg: true,
    html: true,
    safe: true,
    events: [
      'load',
      'save',
      'selection',
      'change',
      'save',
      'export',
      'export',
      'export',
      'undo',
      'save',
      'redo',
      'save',
      'load',
      'selection',
    ],
  });
});

test('read-only, unsupported protocol, rejected commands and locks have no side effects', async ({
  page,
}) => {
  await pair(page);
  const result = await page.evaluate(async (source) => {
    const { first: a, second: b, code, CanvasSDK: sdk } = window;
    const fresh = document.createElement('div');
    const protocol = await code(() => sdk.mount(fresh, { versions: [2] }));
    const occupied = await code(() =>
      sdk.mount(document.getElementById('a') as HTMLElement, { versions: [1] }),
    );
    const empty = await code(() => a.save());
    const [left, right] = await Promise.all([a.load(source), b.load(source)]);
    const base = String(left.revision);
    const original = a.save();
    const invalid = JSON.parse(source);
    invalid.nodes.fixed.x = 99;
    const codes = await Promise.all([
      code(() =>
        a.apply(
          [
            { type: 'setName', name: 'should not persist' },
            { type: 'set', id: 'fixed', props: { x: 99 } },
          ],
          base,
        ),
      ),
      code(() => a.apply([{ type: 'setLocks', id: 'fixed', locks: {} }], base)),
      code(() => a.load(JSON.stringify(invalid), base)),
      code(() => a.apply([null as never], base)),
      code(() => a.apply([{ type: 'setAsset', id: 'photo', asset: null }], base)),
      code(() => a.load('bad', base)),
      code(() => a.select(['absent'])),
      code(() => a.export('dot', 'svg')),
      code(() => a.undo(base)),
      code(() => b.apply([{ type: 'setName', name: 'no' }], String(right.revision))),
      code(() => b.undo(String(right.revision))),
      code(() => b.save()),
      code(() => b.export('board', 'html')),
    ]);
    return {
      protocol,
      occupied,
      empty,
      free: !fresh.childNodes.length,
      codes,
      unchanged:
        a.save().source === original.source && a.state().revision === base && !a.state().canUndo,
      viewer: b.select(['title']),
    };
  }, file);
  expect(result).toMatchObject({
    protocol: 'VERSION',
    occupied: 'ALREADY_MOUNTED',
    empty: 'NO_DOCUMENT',
    free: true,
    unchanged: true,
    viewer: { selection: ['title'], readOnly: true },
    codes: [
      'LOCKED',
      'LOCKED',
      'LOCKED',
      'INVALID_COMMAND',
      'DENIED',
      'INVALID_DOCUMENT',
      'INVALID_SELECTION',
      'EXPORT_FAILED',
      'NO_HISTORY',
      'DENIED',
      'DENIED',
      'DENIED',
      'DENIED',
    ],
  });
  const right = page.locator('#b');
  await expect(right.getByRole('combobox')).toBeVisible();
  await expect(right.locator('iframe')).toHaveCount(0);
  await expect(right.getByRole('button')).toHaveCount(0);
  const revision = await page.evaluate(() => window.second.state().revision);
  await right.getByRole('group').press('ArrowRight');
  expect(await page.evaluate(() => window.second.state().revision)).toBe(revision);
});

test('assets require explicit permission, stay local and fail before replacing the previous drawing', async ({
  page,
}) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await pair(page, { ...editor, capabilities: ['assets', 'edit', 'save', 'export'] }, editor);
  const picture = (bytes: Buffer) =>
    JSON.stringify(
      board([{ id: 'img', type: 'image', asset: 'photo', x: 0, y: 0, width: 40, height: 40 }], {
        assets: {
          photo: {
            mime: 'image/png',
            sha256: createHash('sha256').update(bytes).digest('hex'),
            size: bytes.length,
            data: bytes.toString('base64'),
          },
        },
      }),
    );
  const bytes = readFileSync('fixtures/canvas/image/quadrants.png');
  const good = picture(bytes);
  const bad = picture(bytes.subarray(0, 33));
  const result = await page.evaluate(
    async ({ good, bad, file }) => {
      const { first: a, second: b, code } = window;
      const left = await a.load(good);
      await b.load(file);
      const base = String(left.revision);
      const source = a.save().source;
      // Both fixtures have the same ID. A replacement would drop the locked layer.
      const locked = await code(() => b.load(good, String(b.state().revision)));
      const separate = JSON.stringify({ ...JSON.parse(good), id: 'photo-design' });
      const denied = await code(() => b.load(separate, String(b.state().revision)));
      const failed = await code(() => a.load(bad, base));
      const damaged = await code(() =>
        a.apply([{ type: 'setAsset', id: 'photo', asset: JSON.parse(bad).assets.photo }], base),
      );
      const remote = JSON.parse(good);
      delete remote.assets.photo.data;
      const missing = await code(() => a.load(JSON.stringify(remote), base));
      const svg = a.export('board', 'svg').content;
      return {
        denied,
        locked,
        failed,
        damaged,
        missing,
        unchanged: a.save().source === source && a.state().revision === base && !a.state().canUndo,
        embedded:
          svg.includes('data:image/png;base64,') &&
          !b.export('board', 'svg').content.includes('data:image/png;base64,'),
      };
    },
    { good, bad, file },
  );
  expect(result).toEqual({
    denied: 'DENIED',
    locked: 'LOCKED',
    failed: 'INVALID_ASSET',
    damaged: 'INVALID_ASSET',
    missing: 'INVALID_ASSET',
    unchanged: true,
    embedded: true,
  });
  expect(requests).toEqual([]);
});

test('CSS and keyboard stay local, pointer edits and Vietnamese composition share undo with API edits', async ({
  page,
}) => {
  await pair(page, editor, { ...editor, history: 'host' });
  await page.evaluate(
    (source) => Promise.all([window.first.load(source), window.second.load(source)]),
    file,
  );
  const left = page.locator('#a');
  const right = page.locator('#b');
  await expect(left.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(right.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  const stage = left.getByRole('group');
  const points = await stage.evaluate((element) => {
    const matrix = (element as SVGSVGElement).getScreenCTM() as DOMMatrix;
    const point = (x: number) => {
      const p = new DOMPoint(x, 40).matrixTransform(matrix);
      return { x: p.x, y: p.y };
    };
    return { from: point(40), to: point(60) };
  });
  await page.mouse.move(points.from.x, points.from.y);
  await page.mouse.down();
  await page.mouse.move(points.to.x, points.to.y, { steps: 4 });
  await page.mouse.up();
  const x = () => page.evaluate(() => JSON.parse(window.first.save().source).nodes.dot.x);
  await expect.poll(x).toBe(40);
  await stage.press('Shift+ArrowRight');
  await expect.poll(x).toBe(50);
  await stage.press('Control+z');
  await expect.poll(x).toBe(40);
  await left.getByRole('combobox').selectOption('title');
  const input = left.frameLocator('iframe').getByRole('textbox');
  await input.fill('');
  const client = await page.context().newCDPSession(page);
  await client.send('Input.imeSetComposition', {
    text: 'Sài Gòn',
    selectionStart: 7,
    selectionEnd: 7,
  });
  await client.send('Input.insertText', { text: 'Sài Gòn' });
  await client.detach();
  await expect(input).toHaveValue('Sài Gòn');
  expect(await page.evaluate(() => window.code(() => window.first.save()))).toBe('PENDING_TEXT');
  await left.getByRole('button', { name: 'Apply' }).click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(window.first.save().source).nodes.title.text))
    .toBe('Sài Gòn');
  await left.getByRole('button', { name: 'Undo' }).click();
  await expect(input).toHaveValue('Hội An');
  await right.getByRole('combobox').selectOption('dot');
  await right.getByRole('group').press('ArrowRight');
  await expect.poll(() => page.evaluate(() => window.second.state().canUndo)).toBe(true);
  await right.getByRole('group').press('Control+z');
  expect(await page.evaluate(() => window.second.state().canUndo)).toBe(true);
  await page.evaluate(() => window.second.undo(String(window.second.state().revision)));
  expect(await page.evaluate(() => window.second.state().canUndo)).toBe(false);
  expect(await page.evaluate(() => window.shortcut)).toEqual([]);
  await page.getByRole('textbox', { name: 'Host' }).press('ArrowRight');
  expect(await page.evaluate(() => window.shortcut)).toEqual(['ArrowRight']);
  expect(await x()).toBe(40);
});

test('repeated mounts release listeners, images and history, even when disposed during load', async ({
  page,
}) => {
  await pair(page);
  const results = await page.evaluate(
    async ({ file, editor }) => {
      window.first.dispose();
      const a = document.getElementById('a') as HTMLElement;
      let listeners = 0;
      let globalHandlers = 0;
      const original = EventTarget.prototype.addEventListener;
      const signals = new Set<AbortSignal>();
      EventTarget.prototype.addEventListener = function (type, listener, options) {
        if (this === document || this === window) globalHandlers++;
        if (this instanceof Element) {
          listeners++;
          if (typeof options === 'object' && options.signal) signals.add(options.signal);
          else throw new Error('Mount listener without a lifetime');
        }
        return original.call(this, type, listener, options);
      };
      let clean = true;
      const events: string[] = [];
      try {
        for (let i = 0; i < 20; i++) {
          const canvas = window.CanvasSDK.mount(a, editor);
          const unsubscribe = canvas.subscribe(() => events.push('removed'));
          unsubscribe();
          canvas.subscribe((event) => events.push(event.type));
          const state = await canvas.load(file);
          const root = a.firstElementChild?.shadowRoot;
          const image = root?.querySelector('img');
          canvas.select(['title']);
          const draft = root?.querySelector('iframe');
          const cleanStart =
            !state.canUndo &&
            !state.selection.length &&
            image?.hasAttribute('src') &&
            draft?.contentDocument;
          canvas.dispose();
          canvas.dispose();
          clean =
            clean &&
            !!cleanStart &&
            !image?.hasAttribute('src') &&
            !draft?.contentDocument &&
            !a.childNodes.length &&
            (await window.code(() => canvas.state())) === 'DISPOSED';
        }
        const canvas = window.CanvasSDK.mount(a, editor);
        canvas.subscribe((event) => events.push(event.type));
        const loading = canvas.load(file);
        canvas.dispose();
        const outcome = await window.code(() => loading);
        return {
          outcome,
          events,
          clean,
          globalHandlers,
          listeners,
          count: signals.size,
          aborted: [...signals].every((s) => s.aborted),
        };
      } finally {
        EventTarget.prototype.addEventListener = original;
      }
    },
    { file, editor },
  );
  expect(results).toMatchObject({
    outcome: 'DISPOSED',
    clean: true,
    aborted: true,
    globalHandlers: 0,
    count: 21,
    events: [...Array(20).fill(['load', 'selection', 'dispose']).flat(), 'dispose'],
  });
  expect(results.listeners).toBeGreaterThanOrEqual(21);
});

test('ships a responsive offline host with native and SVG downloads', async ({
  page,
  browser,
}, info) => {
  const html = info.outputPath('index.html');
  copyFileSync('examples/canvas-sdk/index.html', html);
  buildSync({
    entryPoints: ['examples/canvas-sdk/host.mjs'],
    platform: 'browser',
    bundle: true,
    alias: { '@bestagentkits/render/canvas-sdk': entry },
    outfile: info.outputPath('host.js'),
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (req) => {
    if (/^https?:/u.test(req.url())) errors.push(req.url());
  });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(html).href);
  await expect(page.getByRole('combobox')).toBeEnabled();
  await page.getByRole('combobox').selectOption('headline');
  const headline = page.frameLocator('iframe').getByRole('textbox');
  await expect(headline).toHaveValue('Chào Hội An');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({
        path: info.outputPath(`host-${browser.version()}-${colorScheme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  await headline.fill('Đà Lạt');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.locator('#feedback')).toHaveText('Unsaved changes');
  const download = async (name: string, filename: string) => {
    const pending = page.waitForEvent('download');
    await page.getByRole('button', { name }).click();
    const saved = await pending;
    expect(saved.suggestedFilename()).toBe(filename);
    return readFileSync(await saved.path(), 'utf8');
  };
  expect(JSON.parse(await download('Save design', 'postcard.akdesign')).nodes.headline.text).toBe(
    'Đà Lạt',
  );
  expect(await download('Export SVG', 'postcard.svg')).toContain('Đà Lạt');
  expect(errors).toEqual([]);
});

test('loads an empty file, leaves storage and messaging alone and treats authored names as text', async ({
  page,
}) => {
  await page.evaluate(() => {
    for (const key of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, key, {
        configurable: true,
        get() {
          throw new Error('unexpected storage access');
        },
      });
    }
  });
  await pair(page);
  const result = await page.evaluate(async (source) => {
    const { first: a, code } = window;
    let messages = 0;
    window.addEventListener('message', (event) => {
      if (event.source === window) messages++;
    });
    const empty = await a.load(
      JSON.stringify({ format: 'akdesign', version: 1, id: 'empty', children: [], nodes: {} }),
    );
    const doc = JSON.parse(source);
    doc.name = '<img src="https://invalid.example/">';
    doc.nodes.title.text = 'Hội An\r\nĐà Lạt';
    const state = await a.load(JSON.stringify(doc), String(empty.revision));
    a.select(['title']);
    const saved = a.save();
    const tooMany = await code(() =>
      a.apply(
        Array.from({ length: 101 }, () => ({ type: 'setName' as const, name: 'too many' })),
        saved.revision,
      ),
    );
    const injected = await code(() =>
      a.apply([{ type: 'set', id: 'title', props: { text: () => 1 } }], saved.revision),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    return {
      empty,
      tooMany,
      injected,
      messages,
      text: JSON.parse(saved.source).nodes.title.text,
      original: a.state().revision === state.revision,
    };
  }, file);
  expect(result).toMatchObject({
    empty: { documentId: 'empty', canUndo: false },
    tooMany: 'INVALID_COMMAND',
    injected: 'INVALID_COMMAND',
    messages: 0,
    text: 'Hội An\r\nĐà Lạt',
    original: true,
  });
  await expect(page.locator('#a strong')).toHaveText('<img src="https://invalid.example/">');
  await expect(page.locator('#a img')).toHaveCount(1);
});

test('native undo and redo stay inside each draft and preserve the host history both ways', async ({
  page,
}) => {
  await pair(page, editor, editor);
  await page.evaluate(async (source) => {
    for (const canvas of [window.first, window.second]) {
      await canvas.load(source);
      canvas.select(['title']);
    }
  }, file);
  const host = page.getByRole('textbox', { name: 'Host' });
  const first = page.frameLocator('#a iframe').getByRole('textbox');
  const second = page.frameLocator('#b iframe').getByRole('textbox');
  await expect(page.locator('#a iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
  await expect(page.locator('#a iframe[src],#a iframe[srcdoc]')).toHaveCount(0);
  // Observe from the host. The empty draft document cannot run scripts.
  await page.locator('#a iframe').evaluate((frame) => {
    const field = (frame as HTMLIFrameElement).contentDocument?.querySelector('textarea');
    if (!field) throw new Error('Missing draft');
    field.addEventListener('input', (event) => {
      const { inputType } = event as InputEvent;
      if (inputType.startsWith('history')) field.setAttribute('data-native', inputType);
    });
  });
  await host.pressSequentially('hello world');
  await first.press('Control+z');
  await expect(host).toHaveValue('hello world');
  await page.evaluate(() => {
    window.shortcut = [];
  });
  await first.press('End');
  await first.pressSequentially('NEW');
  await second.press('Control+z');
  await expect(first).toHaveValue('Hội AnNEW');
  await first.press('Control+z');
  await expect(first).toHaveAttribute('data-native', 'historyUndo');
  await expect(first).toHaveValue('Hội An');
  await second.press('Control+Shift+z');
  await expect(first).toHaveValue('Hội An');
  await first.press('Control+Shift+z');
  await expect(first).toHaveAttribute('data-native', 'historyRedo');
  await expect(first).toHaveValue('Hội AnNEW');
  await page.locator('#b').getByRole('group').press('x');
  expect(await page.evaluate(() => window.shortcut)).toEqual([]);
  await host.press('Control+z');
  await expect(host).toHaveValue('');
  await expect(first).toHaveValue('Hội AnNEW');
  await second.press('End');
  await second.pressSequentially('B');
  await host.press('Control+Shift+z');
  await expect(host).toHaveValue('hello world');
  await expect(second).toHaveValue('Hội AnB');
  await page.locator('#a').getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => page.evaluate(() => window.first.state().canUndo)).toBe(true);
  await first.press('Control+z');
  await expect(first).toHaveValue('Hội AnNEW');
  await page.locator('#a').getByRole('button', { name: 'Undo' }).click();
  await expect(first).toHaveValue('Hội An');
  await page.locator('#b').getByRole('button', { name: 'Cancel' }).click();
  await second.press('Control+z');
  await expect(second).toHaveValue('Hội An');
  await expect(host).toHaveValue('hello world');
});

test('a direct SDK export cannot detach a nested frame from a hidden ancestor', async ({
  page,
}) => {
  await pair(page);
  const files = [{ hidden: true }, { opacity: 0 }, { opacity: 0.5 }].map((state) =>
    JSON.stringify(nestedFrame(state)),
  );
  const result = await page.evaluate(async (sources) => {
    const canvas = window.first;
    const results = [];
    for (const source of sources) {
      await canvas.load(source, canvas.state().revision ?? undefined);
      for (const format of ['html', 'svg'] as const) {
        try {
          results.push(canvas.export('inner', format).content.includes('Private draft'));
        } catch (error) {
          if (!(error instanceof window.CanvasSDK.CanvasError)) throw error;
          results.push(error.code);
        }
      }
    }
    return { results, exports: window.events.filter((e) => e.type === 'export').length };
  }, files);
  expect(result).toEqual({ results: [...Array(4).fill('EXPORT_FAILED'), true, true], exports: 2 });
});
