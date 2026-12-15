import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { type MotionStudio, startMotionStudio } from '../../src/motion/studio/studio-server.js';
import { patch } from '../../src/spec/patch.js';
import { DIAGRAM_SPEC } from '../unit/support/diagram-studio-spec.js';
import { gridDiagramAdapter } from '../unit/support/grid-diagram-adapter.js';

let studio: MotionStudio;
let file: string;

test.beforeEach(async () => {
  file = join(mkdtempSync(join(tmpdir(), 'ak-render-diagram-studio-')), 'page.yaml');
  writeFileSync(file, DIAGRAM_SPEC);
  studio = await startMotionStudio({ file, diagramAdapter: gridDiagramAdapter() });
});

test.afterEach(async () => {
  await studio.close();
});

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(studio.url);
  await page.locator('#blocks button[data-id="arch"]').click();
  await expect(page.locator('#diagram')).toBeVisible();
  return errors;
}

test('inspects a diagram panel, picks a preset, previews it and emits a JSON Patch', async ({
  page,
}) => {
  const errors = await open(page);
  const diagram = page.locator('#diagram');
  await expect(diagram).toContainText('architecture');
  await expect(diagram).toContainText('3 nodes · 2 relationships · 1 group');
  await expect(diagram).toContainText('focus');
  await expect(page.locator('#presets button')).toHaveCount(6);
  await expect(page.locator('#presets button[data-preset="none"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('#patch')).toHaveText('(no changes)');
  await expect(page.locator('#copy-patch')).toBeDisabled();

  await page.locator('#presets button[data-preset="edge-flow"]').click();
  await expect(page.locator('#presets button[data-preset="edge-flow"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Focus stays on the preset the reader picked after the inspector redraws.
  await expect(page.locator('#presets button[data-preset="edge-flow"]')).toBeFocused();
  await expect(page.locator('#recipe')).toHaveValue('edge-flow');
  await expect(page.locator('#diff')).toContainText('+        motion: edge-flow');
  await expect(page.frameLocator('#proposed').locator('[data-ak-id="arch"]')).toHaveAttribute(
    'data-ak-motion',
    'edge-flow',
  );

  await expect(page.locator('#patch')).toContainText('"/blocks/@arch/motion"');
  await expect(page.locator('#copy-patch')).toBeEnabled();
  const shown = JSON.parse((await page.locator('#patch').textContent()) ?? '') as {
    baseHash: string;
    ops: unknown[];
  };
  expect(shown.ops).toEqual([{ op: 'add', path: '/blocks/@arch/motion', value: 'edge-flow' }]);
  // The patch on screen applies with patch() to the spec Accept would write.
  const result = patch(DIAGRAM_SPEC, shown.ops, { baseHash: shown.baseHash });
  expect(result.ok).toBe(true);
  expect(JSON.stringify(result.spec)).toContain('"motion":"edge-flow"');

  await page.locator('#accept').click();
  await expect(page.locator('#message')).toContainText('Accepted');
  expect(readFileSync(file, 'utf8')).toBe(
    DIAGRAM_SPEC.replace(
      '          boundaries: [{ id: core, label: Core, components: [api, db] }]\n',
      '          boundaries: [{ id: core, label: Core, components: [api, db] }]\n        motion: edge-flow\n',
    ),
  );
  await expect(page.locator('#patch')).toHaveText('(no changes)');
  expect(errors).toEqual([]);
});

test('the preset list is keyboard operable and none removes the preset', async ({ page }) => {
  await open(page);
  await page.locator('#blocks button[data-id="flow"]').click();
  await expect(page.locator('#diagram')).toContainText('sequence');
  await expect(page.locator('#diagram summary').first()).toContainText('order is the meaning');
  const current = page.locator('#presets button[data-preset="edge-trace"]');
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  await current.focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#presets button[data-preset="none"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#diff')).toContainText('-    motion: edge-trace');
  await expect(page.locator('#patch')).toContainText('"op": "remove"');
  await expect(page.locator('#patch')).toContainText('"/blocks/@flow/motion"');
});

test('copy puts the patch on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  await page.locator('#presets button[data-preset="node-activation"]').click();
  await expect(page.locator('#copy-patch')).toBeEnabled();
  await page.locator('#copy-patch').click();
  await expect(page.locator('#message')).toContainText('Copied the JSON Patch');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied).ops[0]).toEqual({
    op: 'add',
    path: '/blocks/@arch/motion',
    value: 'node-activation',
  });
});

test('a panel no adapter drew says so and still emits a patch', async ({ page }) => {
  await studio.close();
  studio = await startMotionStudio({ file });
  await open(page);
  await expect(page.locator('#diagram .note')).toContainText('No contract 2 diagram adapter');
  await expect(page.locator('#diagram')).toContainText('no drawing');
  await page.locator('#presets button[data-preset="signal-relay"]').click();
  await expect(page.locator('#patch')).toContainText('"value": "signal-relay"');
});

// Opt-in evidence: AK_STUDIO_SHOTS=<dir> writes the studio at 1440 in light and
// dark (plus full pages at 768 and 375), framed on the fitted drawing, the presets and the JSON Patch. The spec
// sits at a stable relative path so the header shows no temporary directory.
test('screenshots the diagram studio at 1440 in light and dark', async ({ page }) => {
  const dir = process.env.AK_STUDIO_SHOTS;
  test.skip(dir === undefined || dir === '', 'set AK_STUDIO_SHOTS to capture');
  const out = resolve(dir as string);
  mkdirSync(out, { recursive: true });
  const home = process.cwd();
  const root = mkdtempSync(join(tmpdir(), 'ak-render-diagram-studio-shots-'));
  mkdirSync(join(root, 'examples'));
  writeFileSync(join(root, 'examples', 'diagram-studio.yaml'), DIAGRAM_SPEC);
  await studio.close();
  process.chdir(root);
  try {
    studio = await startMotionStudio({
      file: 'examples/diagram-studio.yaml',
      diagramAdapter: gridDiagramAdapter(),
    });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      // At this height every edge of the capture falls in whitespace: the
      // inspector starts above its motion tokens and the preview frame, at
      // the top of the page, ends between the two diagram sections.
      const height = 940;
      await page.setViewportSize({ width: 1440, height });
      await open(page);
      await page.locator('#presets button[data-preset="edge-flow"]').click();
      await expect(page.locator('#patch')).toContainText('edge-flow');
      // Fit the drawing to its panel so every node shows.
      const proposed = page.frameLocator('#proposed');
      const arch = proposed.locator('[data-ak-id="arch"]');
      await arch.locator('[data-ak-dv-zoom="fit"]').click();
      await expect(arch.locator('[data-ak-dv-status]')).toContainText('Zoom');
      await arch.evaluate((figure) => {
        (figure.ownerDocument.activeElement as HTMLElement | null)?.blur();
        figure.ownerDocument.defaultView?.scrollTo({ top: 0, behavior: 'instant' });
      });
      // Scroll to the end, where the JSON Patch is; the blocks and preview stay in view.
      await page.evaluate(() =>
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }),
      );
      const patchBottom = await page
        .locator('#patch')
        .evaluate((node) => node.getBoundingClientRect().bottom);
      expect(patchBottom).toBeLessThanOrEqual(height);
      await page.mouse.move(0, 0);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.screenshot({ path: join(out, `diagram-studio-1440-${scheme}.png`) });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: join(out, `diagram-studio-1440-${scheme}-full.png`),
        fullPage: true,
      });
      for (const width of [768, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await page.screenshot({
          path: join(out, `diagram-studio-${width}-${scheme}-full.png`),
          fullPage: true,
        });
      }
    }
  } finally {
    process.chdir(home);
  }
});
