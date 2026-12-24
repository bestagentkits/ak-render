/**
 * Shared pieces of the editable-HTML release gate (`docs-gate*.spec.ts`).
 *
 * `AK_DOCS_GATE_BROWSER=firefox|webkit` runs the gate in that engine instead
 * of Chromium (the binaries must be installed: `playwright install <engine>`).
 *
 * The File System Access double stands in for the native file picker, which
 * no automation can drive; `diskContent` returns what Save wrote so a spec can
 * put it on disk and reopen it for real.
 */

import { readFileSync } from 'node:fs';
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  expect,
  type Page,
  test,
} from '@playwright/test';
import type { JsonValue } from '../../src/json.js';

export const ENGINE = (process.env.AK_DOCS_GATE_BROWSER ?? 'chromium') as
  | 'chromium'
  | 'firefox'
  | 'webkit';

/** Point every test of the calling file at the engine under test. */
export function useGateEngine(): void {
  if (ENGINE !== 'chromium') test.use({ browserName: ENGINE, userAgent: undefined });
}

export async function fakeFileSystem(
  target: Page,
  files: Record<string, string> = {},
): Promise<void> {
  await target.addInitScript((initial) => {
    const disk = { ...initial } as Record<string, string>;
    const handle = (name: string) => ({
      kind: 'file',
      name,
      queryPermission: async () => 'granted',
      requestPermission: async () => 'granted',
      getFile: async () => {
        const text = disk[name] ?? '';
        return { size: text.length, text: async () => text };
      },
      createWritable: async () => {
        let buffer = '';
        return {
          write: async (data: string) => {
            buffer += data;
          },
          close: async () => {
            disk[name] = buffer;
          },
          abort: async () => {},
        };
      },
    });
    Object.assign(window, {
      gateDisk: disk,
      showSaveFilePicker: async (options: { suggestedName: string }) =>
        handle(options.suggestedName),
    });
  }, files);
}

export async function diskContent(target: Page, name: string): Promise<string> {
  return target.evaluate(
    (file) => (window as unknown as { gateDisk: Record<string, string> }).gateDisk[file] ?? '',
    name,
  );
}

export async function ready(target: Page): Promise<void> {
  await expect
    .poll(() =>
      target.evaluate(
        () =>
          (
            window as unknown as { akEditor?: { history: () => { ready: boolean } } }
          ).akEditor?.history().ready ?? false,
      ),
    )
    .toBe(true);
}

export type Spec = Record<string, JsonValue> & { blocks: Array<Record<string, JsonValue>> };

export async function currentSpec(target: Page): Promise<Spec> {
  return target.evaluate(() =>
    (window as unknown as { akEditor: { spec: () => Spec } }).akEditor.spec(),
  );
}

/** The block with `id` at the top level of the spec. */
export function topBlock(spec: Spec, id: string): Record<string, JsonValue> {
  const found = spec.blocks.find((block) => block.id === id);
  if (found === undefined) throw new Error(`no block ${id}`);
  return found;
}

export async function setMode(target: Page, mode: 'read' | 'edit' | 'review'): Promise<void> {
  await target.locator(`.ak-ed-bar [data-action="${mode}"]`).click();
}

export async function placeCaretAtEnd(target: Page, id: string): Promise<void> {
  const button = target.locator('.ak-ed-bar [data-action="edit"]');
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await target.locator(`.ak-ed-doc [data-block-id="${id}"]`).click();
  await target.keyboard.press('End');
}

/**
 * Type `steps` of one syllable as an input-method composition. In Chromium this
 * goes through CDP, so the page sees real composition events; it is still not
 * an OS input method. Other engines only get the committed text.
 */
export async function compose(target: Page, steps: string[]): Promise<void> {
  const committed = steps.at(-1) as string;
  if (ENGINE !== 'chromium') {
    await target.keyboard.insertText(committed);
    return;
  }
  const cdp = await target.context().newCDPSession(target);
  for (const step of steps) {
    await cdp.send('Input.imeSetComposition', {
      text: step,
      selectionStart: step.length,
      selectionEnd: step.length,
    });
  }
  await cdp.send('Input.insertText', { text: committed });
  await cdp.detach();
}

export async function downloaded(
  target: Page,
  run: () => Promise<unknown>,
): Promise<{ name: string; html: string }> {
  const [file] = await Promise.all([target.waitForEvent('download'), run()]);
  return {
    name: file.suggestedFilename(),
    html: readFileSync((await file.path()) as string, 'utf8'),
  };
}

export type OfflineContext = { context: BrowserContext; page: Page; requests: string[] };

/** A new profile that refuses and records every request that is not a local file. */
export async function offlineContext(
  browser: Browser,
  options: BrowserContextOptions = {},
): Promise<OfflineContext> {
  const context = await browser.newContext(options);
  const requests: string[] = [];
  await watchNetwork(context, requests);
  return { context, page: await context.newPage(), requests };
}

export async function watchNetwork(context: BrowserContext, requests: string[]): Promise<void> {
  context.on('request', (request) => {
    if (!/^(?:file|data|blob):/u.test(request.url())) requests.push(request.url());
  });
  await context.route(/^(?:https?|wss?):/u, (route) => route.abort());
}

/** The spec an editable page carries. */
export function embeddedSpec(html: string): Spec {
  const source = /<script type="application\/json" id="ak-edit-source">([\s\S]*?)<\/script>/u.exec(
    html,
  )?.[1];
  if (source === undefined) throw new Error('not an editable page');
  return JSON.parse(source) as Spec;
}

/** Markers of editor code, state or data; a published page has none of them. */
export const EDITOR_MARKERS = [
  'ak-edit',
  'ak-ed-',
  'akEditor',
  'akRenderCompiler',
  'Tiptap',
  'ProseMirror',
  'indexedDB',
  'ak-render-documents',
  'ak-history',
];
