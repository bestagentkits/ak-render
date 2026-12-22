/**
 * Slide text is read from a distance: at 1920x1080 body text and code are at
 * least 24 px and every other label at least 20 px, in every widget, at the
 * smallest size a widget is drawn at.
 */
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { CORPUS_TYPES, caseDeck } from '../helpers/deck-corpus.js';

test.use({ viewport: { width: 1280, height: 720 } });

test('no widget sets text below the slide minimums', async ({ context }) => {
  test.setTimeout(600_000);
  const small: string[] = [];
  for (const type of CORPUS_TYPES) {
    let html: string;
    try {
      ({ html } = compileDeck(
        caseDeck({ type, length: 'typical', language: 'en', frame: [1120, 456] }),
        {
          allowOverflow: true,
          modelResolver: createModelResolver('fixtures/3d'),
          pointCloudResolver: createPointCloudResolver('fixtures/3d'),
        },
      ));
    } catch (error) {
      small.push(`${type}: ${(error as Error).message.slice(0, 100)}`);
      continue;
    }
    const page = await context.newPage();
    await page.emulateMedia({ media: 'print' });
    await page.setContent(html);
    const found = await page.evaluate(() => {
      const widget = document.querySelector('.ak-obj-block .ak-widget');
      if (widget === null) return ['nothing drawn'];
      // The smallest size, set through the CSSOM: the page's policy drops an added style.
      (widget as HTMLElement).style.setProperty('zoom', '1', 'important');
      if (getComputedStyle(widget).zoom !== '1') return ['zoom was not applied'];
      const out = new Map<string, number>();
      let seen = 0;
      const walker = document.createTreeWalker(widget, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.parentElement as Element;
        if (!node.textContent?.trim() || element.closest('style,script,title,desc')) continue;
        let hidden = false;
        for (let at: Element | null = element; at && at !== widget; at = at.parentElement) {
          const style = getComputedStyle(at);
          if (
            style.clipPath !== 'none' ||
            style.display === 'none' ||
            style.visibility === 'hidden'
          )
            hidden = true;
        }
        if (hidden) continue;
        let size = Number.parseFloat(getComputedStyle(element).fontSize);
        const svg = element.closest('svg');
        if (svg?.viewBox.baseVal?.width) {
          size *= svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
        }
        // Running text and code; everything else is a label.
        const body =
          element.closest(
            'th,button,cite,time,dt,.ak-badge,.ak-kbd,.ak-label,.ak-eyebrow,.ak-avatar,.ak-ref-meta,' +
              // Status, owner, period and count marks beside content.
              '.ak-tree-status,.ak-kanban-col-head,.ak-kanban-owner,.ak-roadmap-period,' +
              '.ak-roadmap-meta,.ak-plan-period,.ak-testimonial-role,.ak-breakdown-share,.ak-schema-type',
          ) === null && element.closest('p,li,td,dd,pre') !== null;
        seen += 1;
        if (size < (body ? 16 : 13.33) - 0.01) {
          const name = `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''} in ${element.parentElement?.tagName.toLowerCase()}.${element.parentElement?.getAttribute('class') ?? ''}${body ? ' (body)' : ''}`;
          out.set(name, Math.round(size * 15) / 10);
        }
      }
      return seen === 0 ? ['no text'] : [...out].map(([name, size]) => `${name} ${size}px`);
    });
    await page.close();
    for (const item of found) small.push(`${type}: ${item}`);
  }
  if (process.env.DECK_FLOOR_LIST) writeFileSync(process.env.DECK_FLOOR_LIST, small.join('\n'));
  expect(small).toEqual([]);
});
