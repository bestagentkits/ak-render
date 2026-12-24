/** The shell's tool, panel and key slots, filled by a feature only this spec has. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { build } from 'esbuild';
import { field, row, state, test } from './canvas-studio-support.js';

const PROBE = `
import { registerFeature } from './registry.js';
const probe = (window.probe = { runs: 0, keys: [] });
registerFeature({
  id: 'probe',
  keydown: (_app, event) => (probe.keys.push(event.key), false),
  tools: [{ id: 'probe', label: 'probeName', icon: 'add', shortcut: 'P', run: () => probe.runs++ }],
  panel: () => {
    const body = document.createElement('p');
    body.textContent = 'from the probe';
    return { side: 'right', title: 'Probe panel', body };
  },
  messages: { probeName: ['Probe', 'Thử'] },
});
`;

interface Probe {
  runs: number;
  keys: string[];
}
const probe = (page: Page) =>
  page.evaluate(() => (window as unknown as { probe: Probe }).probe) as Promise<Probe>;

/** The Studio client with the probe in front; the shipped script has no such thing. */
async function bundle(): Promise<string> {
  const client = join(process.cwd(), 'src/canvas/studio/client');
  const result = await build({
    stdin: {
      contents: "import 'probe';\nimport './main.js';",
      resolveDir: client,
      loader: 'ts',
    },
    plugins: [
      {
        name: 'probe',
        setup(setup) {
          setup.onResolve({ filter: /^probe$/ }, () => ({ path: 'probe', namespace: 'probe' }));
          setup.onLoad({ filter: /.*/, namespace: 'probe' }, () => ({
            contents: PROBE,
            resolveDir: client,
            loader: 'ts',
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    // The package says its modules have no side effects; these two are imported for theirs.
    ignoreAnnotations: true,
  });
  return result.outputFiles[0]?.text ?? '';
}

test('a feature gets its tool, key and panel, and no key meant for someone else', async ({
  page,
  studio,
}) => {
  const script = await bundle();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/runtime.js', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: script }),
  );
  await studio.open(page);

  await expect(page.locator('.panel.right')).toContainText('from the probe');
  const tool = page.getByRole('button', { name: 'Probe', exact: true });
  await expect(tool).toHaveAttribute('aria-keyshortcuts', 'P');
  await tool.click();
  await page.locator('.stage').focus();
  await page.keyboard.press('p');
  expect((await probe(page)).runs).toBe(2);
  expect((await probe(page)).keys).toContain('p');

  // A field, the save key and a dialog keep their keys to themselves.
  const seen = (await probe(page)).keys.length;
  await row(page, 'title').click();
  await field(page, 'X').focus();
  await page.keyboard.press('p');
  await page.keyboard.press('Escape');
  await page.locator('.stage').focus();
  await page.keyboard.press('ArrowRight');
  const before = (await probe(page)).keys.length;
  await page.keyboard.press('Control+s');
  await expect(state(page)).toHaveText('Saved');
  expect(readFileSync(join(studio.folder, 'demo.akdesign'), 'utf8')).not.toBe('');
  expect((await probe(page)).keys.slice(before)).not.toContain('s');
  await page.locator('[data-action=file]').click();
  await page.locator('.menu [data-action=newFile]').click();
  const open = (await probe(page)).keys.length;
  await page.locator('dialog.ask').getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('p');
  expect((await probe(page)).keys.length).toBe(open);
  expect((await probe(page)).runs).toBe(2);
  expect((await probe(page)).keys.slice(seen)).not.toContain('p');
});
