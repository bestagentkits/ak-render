import { expect, test } from '@playwright/test';
import { build } from 'esbuild';

const ORIGIN = 'https://ak.test';

test('a conditional delete keeps a row another connection rewrote', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/editor/runtime/idb-backend.js'],
    bundle: true,
    format: 'iife',
    globalName: 'akIdb',
    write: false,
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>idb</title>' }),
  );
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: bundle.outputFiles[0]?.text ?? '' });
  const result = await page.evaluate(async () => {
    type Backend = {
      put(store: string, key: string, value: unknown): Promise<void>;
      get(store: string, key: string): Promise<unknown>;
      deleteIf(store: string, key: string, matches: (value: unknown) => boolean): Promise<boolean>;
    };
    const { openIndexedDbBackend } = (
      window as unknown as { akIdb: { openIndexedDbBackend(): Promise<{ backend: Backend }> } }
    ).akIdb;
    const one = (await openIndexedDbBackend()).backend;
    const other = (await openIndexedDbBackend()).backend;
    const is = (text: string) => (value: unknown) => value === text;
    await one.put('drafts', 'k', 'shown');
    // Queued first, so the delete decides on the newer value.
    const write = other.put('drafts', 'k', 'newer');
    const kept = await one.deleteIf('drafts', 'k', is('shown'));
    await write;
    const after = await one.get('drafts', 'k');
    const removed = await one.deleteIf('drafts', 'k', is('newer'));
    const gone = await one.get('drafts', 'k');
    const absent = await one.deleteIf('drafts', 'k', is('newer'));
    const threw = await one
      .put('drafts', 'k', 'x')
      .then(() =>
        one.deleteIf('drafts', 'k', () => {
          throw new Error('no');
        }),
      )
      .then(
        () => false,
        () => true,
      );
    return { kept, after, removed, gone: gone ?? null, absent, threw };
  });
  expect(result).toEqual({
    kept: false,
    after: 'newer',
    removed: true,
    gone: null,
    absent: true,
    threw: true,
  });
});
