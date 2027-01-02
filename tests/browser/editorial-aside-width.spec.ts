import { expect, type Page, test } from '@playwright/test';
import { compile } from '../../src/render/render.js';
import { browserWorkspace } from './browser-workspace.js';

/**
 * The aside of a broadsheet is a column (or, on a tablet, a strip) of blocks
 * that share its width, however little a block has to say.
 */

const workspace = browserWorkspace('editorial-aside-width');

const story = (id: string) => ({
  type: 'story',
  id,
  title: `The ${id} story of the day`,
  summary: 'A standfirst long enough to give its column a natural width of its own.',
});

// Each block is shorter than the column it sits in, so one that shrinks to its
// content shows.
const SHORT = [
  { type: 'digest-list', title: 'Box', items: [{ title: 'One' }] },
  { type: 'stats', items: [{ label: 'Up', value: '4' }] },
  { type: 'callout', title: 'Note', text: 'Short.' },
];

const spec = {
  version: 1,
  meta: { title: 'Aside widths' },
  blocks: [
    {
      type: 'editorial-layout',
      lead: [story('lead')],
      secondary: [story('second')],
      aside: SHORT,
    },
  ],
};

async function open(page: Page, width: number): Promise<void> {
  const target = workspace.write(`aside-${width}`, compile(spec).html);
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`file://${target}`, { waitUntil: 'load' });
}

/** Width of each aside block as a share of the room the aside gives it. */
const shares = (page: Page) =>
  page.evaluate(() => {
    const aside = document.querySelector('.ak-bs-aside');
    if (aside === null) throw new Error('no aside');
    const style = getComputedStyle(aside);
    const room =
      aside.getBoundingClientRect().width -
      Number.parseFloat(style.paddingLeft) -
      Number.parseFloat(style.paddingRight);
    const tracks = style.display === 'grid' ? style.gridTemplateColumns.split(' ') : [];
    const column = tracks.length === 0 ? room : Number.parseFloat(tracks[0] ?? '0');
    return [...aside.children].map((block) => block.getBoundingClientRect().width / column);
  });

for (const width of [390, 768, 1024, 1100, 1280, 1440]) {
  test(`aside blocks fill their column at ${width}px`, async ({ page }) => {
    await open(page, width);
    const found = await shares(page);
    expect(found).toHaveLength(SHORT.length);
    for (const [index, share] of found.entries()) {
      expect(share, `${SHORT[index]?.type} at ${width}px`).toBeCloseTo(1, 1);
    }
  });
}
