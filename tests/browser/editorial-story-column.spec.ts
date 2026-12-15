import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

const corpusDir = fileURLToPath(new URL('../../fixtures/editorial-rubric/corpus', import.meta.url));
const workspace = browserWorkspace('editorial-story-column');

interface Box {
  left: number;
  right: number;
  width: number;
}

interface StoryGeometry {
  story: Box;
  photo: Box | null;
  /** Kicker, headline, meta, summary and every body paragraph, in DOM order. */
  text: Record<string, Box>;
}

/** Compiles a corpus spec beside its assets and opens it at `width`. */
async function open(page: Page, name: string, width: number): Promise<void> {
  const dir = workspace.dir();
  cpSync(join(corpusDir, 'assets'), join(dir, 'assets'), { recursive: true });
  const html = compile(readFileSync(join(corpusDir, `${name}.yaml`), 'utf8')).html;
  const target = workspace.write(`${name}-${width}`, html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

function leadGeometry(page: Page): Promise<StoryGeometry> {
  return page.evaluate(() => {
    const box = (element: Element): Box => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width };
    };
    const story = document.querySelector('.ak-story[data-prominence="lead"]');
    if (story === null) throw new Error('no lead story');
    const text: Record<string, Box> = {};
    for (const part of ['kicker', 'title', 'meta', 'summary']) {
      const element = story.querySelector(`:scope > .ak-story-${part}`);
      if (element !== null) text[part] = box(element);
    }
    story.querySelectorAll(':scope > .ak-story-body > p').forEach((paragraph, index) => {
      text[`body ${index + 1}`] = box(paragraph);
    });
    const photo = story.querySelector(':scope > .ak-story-photo');
    return { story: box(story), photo: photo === null ? null : box(photo), text };
  });
}

test.describe('a lead story wider than the measure reads in one centred column', () => {
  for (const width of [1440, 768]) {
    test(`vi-single-story-long at ${width}px`, async ({ page }) => {
      await open(page, 'vi-single-story-long', width);
      const { story, photo, text } = await leadGeometry(page);
      const summary = text.summary;
      const body = text['body 1'];
      expect(summary, 'summary').toBeDefined();
      expect(body, 'body').toBeDefined();
      expect(photo, 'photo').not.toBeNull();
      if (summary === undefined || body === undefined || photo === null) return;

      // The column is the measure, narrower than the story it sits in.
      expect(body.width).toBeLessThan(story.width - 40);
      // Every text part shares one column: same left edge, same width.
      for (const [part, rect] of Object.entries(text)) {
        expect(Math.abs(rect.left - body.left), `${part} left edge`).toBeLessThanOrEqual(1);
        expect(Math.abs(rect.width - body.width), `${part} width`).toBeLessThanOrEqual(4);
      }
      expect(Math.abs(summary.width - body.width)).toBeLessThanOrEqual(4);
      // The column is centred in the story and on the photo, which is never
      // narrower than the text.
      expect(Math.abs(body.left - story.left - (story.right - body.right))).toBeLessThanOrEqual(8);
      expect(Math.abs(body.left - photo.left - (photo.right - body.right))).toBeLessThanOrEqual(8);
      expect(photo.width).toBeGreaterThanOrEqual(body.width);
      expect(photo.width).toBeLessThanOrEqual(story.width + 0.5);
    });
  }
});

test.describe('a story under 1.25 measures keeps one full-width column', () => {
  const cases: Array<[string, number]> = [
    ['vi-single-story-long', 375],
    ['en-photo-essay', 375],
    ['en-front-page-15-stories', 1440],
  ];
  for (const [name, width] of cases) {
    test(`${name} at ${width}px`, async ({ page }) => {
      await open(page, name, width);
      const { story, photo, text } = await leadGeometry(page);
      for (const [part, rect] of Object.entries(text)) {
        expect(Math.abs(rect.left - story.left), `${part} left edge`).toBeLessThanOrEqual(0.5);
        expect(Math.abs(rect.width - story.width), `${part} width`).toBeLessThanOrEqual(0.5);
      }
      if (photo !== null) expect(Math.abs(photo.width - story.width)).toBeLessThanOrEqual(0.5);
    });
  }
});

test.describe('under a page-title h1 the column hangs from the h1 left edge', () => {
  for (const width of [1440, 768]) {
    test(`en-single-story-short at ${width}px`, async ({ page }) => {
      await open(page, 'en-single-story-short', width);
      const { story, text } = await leadGeometry(page);
      const h1Left = await page.evaluate(
        () => document.querySelector('.ak-page-title')?.getBoundingClientRect().left ?? Number.NaN,
      );
      const body = text['body 1'];
      const summary = text.summary;
      expect(body, 'body').toBeDefined();
      expect(summary, 'summary').toBeDefined();
      if (body === undefined || summary === undefined) return;
      expect(body.width).toBeLessThan(story.width - 40);
      expect(Math.abs(summary.width - body.width)).toBeLessThanOrEqual(4);
      for (const [part, rect] of Object.entries(text)) {
        expect(Math.abs(rect.left - h1Left), `${part} left edge`).toBeLessThanOrEqual(1);
      }
    });
  }
});
