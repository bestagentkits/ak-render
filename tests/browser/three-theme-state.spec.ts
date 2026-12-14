import { expect, type Page, test } from '@playwright/test';
import { browserWorkspace } from './browser-workspace.js';
import { THREE_FIXTURES } from './three-fixtures.js';
import { mounts, pageFor, remounted, settle, tagCanvases } from './three-theme-helpers.js';

// A theme toggle rebuilds each widget on the new colours. Whatever the reader
// chose on it (layers, a step, a pin, a filter, a finish, a pause) must come
// back exactly as it was, whether or not page state holds it.
const workspace = browserWorkspace('three-theme-state');

type Step = { click: string } | { set: string; value: string } | { button: string };

interface Case {
  /** Run with motion allowed, for widgets whose only control is the pause. */
  motion?: boolean;
  steps: Step[];
}

const CASES: Record<(typeof THREE_FIXTURES)[number], Case> = {
  'scene-3d-basic': { steps: [{ click: '[data-ak-3d-pick="edge-b"]' }] },
  'network-3d-basic': {
    steps: [{ click: '[data-ak-net-filter="core"]' }, { click: '[data-ak-3d-pick="payments"]' }],
  },
  'scatter-3d-20k': { steps: [{ click: '[data-ak-sc-group="core"]' }, { button: 'Brush' }] },
  'bars-3d-dense': {
    steps: [{ click: '[data-ak-bars-filter="west"]' }, { click: '[data-ak-3d-pick="w03/west"]' }],
  },
  'model-3d-crate': {
    steps: [
      { click: '[data-ak-3d-pick="corner"]' },
      { click: '[data-ak-3d-clip="Lift"]' },
      { click: '[data-ak-3d-variant="graphite"]' },
    ],
  },
  'globe-3d-routes': {
    steps: [
      { click: '[data-ak-globe-layer="regional"]' },
      { click: '[data-ak-3d-pick="jfk"]' },
      { set: 'input[type="range"]', value: '3' },
    ],
  },
  'product-3d-speaker': {
    steps: [
      { click: '[data-ak-product-explode]' },
      { click: '[data-ak-product-hotspot="tweeter"]' },
      { set: 'select', value: 'silver' },
    ],
  },
  'particles-3d-galaxy': { motion: true, steps: [{ button: 'Pause' }] },
  'shader-3d-controls': {
    steps: [
      { click: '[data-ak-sh-preset="fresnel"]' },
      { set: '[data-ak-sh-param="intensity"]', value: '0.6' },
    ],
  },
  'text-3d-hero': { motion: true, steps: [{ button: 'Pause' }] },
  'point-cloud-3d-basic': { steps: [{ set: 'input[type="range"]', value: '0' }] },
  'timeline-3d-space': { steps: [{ click: '[data-ak-tl-milestone="vostok"]' }] },
  'morph-3d-shapes': { steps: [{ click: '[data-ak-morph-target="cube"]' }] },
  'terrain-3d-alpine': { steps: [{ click: '[data-ak-terrain-mark="col"]' }] },
};

/** Every control's pressed, selected or set value, and the widget's own state attributes. */
function uiState(page: Page) {
  return page.locator('[data-ak-3d]').evaluateAll((els) =>
    els.map((el) => {
      const SKIP = /^data-ak-(3d|3d-state|3d-path|3d-level|scene|id)$/;
      return {
        attributes: [...el.attributes]
          .filter((a) => a.name.startsWith('data-ak-') && !SKIP.test(a.name))
          .map((a) => `${a.name}=${a.value}`)
          .sort(),
        pressed: [...el.querySelectorAll('[aria-pressed]')].map(
          (node) => `${node.textContent?.trim().slice(0, 24)}=${node.getAttribute('aria-pressed')}`,
        ),
        selected: [...el.querySelectorAll('[aria-selected="true"]')].map(
          (node) => node.textContent?.trim().slice(0, 24) ?? '',
        ),
        values: [...el.querySelectorAll('input, select')].map(
          (node) => (node as HTMLInputElement).value,
        ),
      };
    }),
  );
}

async function act(page: Page, step: Step): Promise<void> {
  const widget = page.locator('[data-ak-3d]').first();
  if ('click' in step) await widget.locator(step.click).first().click();
  else if ('button' in step)
    await widget.getByRole('button', { name: step.button }).first().click();
  else {
    const control = widget.locator(step.set).first();
    if ((await control.evaluate((node) => node.tagName)) === 'SELECT')
      await control.selectOption(step.value);
    else
      await control.evaluate((node, value) => {
        (node as HTMLInputElement).value = value;
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
      }, step.value);
  }
  await page.waitForTimeout(150);
}

test.describe('3d theme toggle keeps the reader’s choices', { tag: '@gl' }, () => {
  for (const name of THREE_FIXTURES) {
    test(`${name} keeps its controls across a theme toggle`, async ({ browser }) => {
      const spec = CASES[name];
      const context = await browser.newContext({
        viewport: { width: 1024, height: 900 },
        colorScheme: 'light',
        reducedMotion: spec.motion ? 'no-preference' : 'reduce',
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(pageFor(workspace, name));
      await settle(page);
      const initial = await uiState(page);
      for (const step of spec.steps) await act(page, step);
      await page.waitForTimeout(300);
      const chosen = await uiState(page);
      // The steps changed something, or the case proves nothing.
      expect(chosen).not.toEqual(initial);

      const live = await mounts(page);
      await tagCanvases(page);
      await page.locator('[data-ak-theme-toggle]').first().click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect.poll(() => remounted(page)).toBe(live);
      await settle(page);

      expect(await uiState(page)).toEqual(chosen);
      expect(errors).toEqual([]);
      await context.close();
    });
  }
});
