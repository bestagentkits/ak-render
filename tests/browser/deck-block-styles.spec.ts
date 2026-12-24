/** A widget on a slide keeps the list markers and indents it has on a page. */
import { type BrowserContext, expect, test } from '@playwright/test';
import { createModelResolver } from '../../src/assets/model-assets.js';
import { createPointCloudResolver } from '../../src/assets/point-cloud-assets.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { compile } from '../../src/render/render.js';
import { ADMITTED_EXAMPLES, blockDeck, exampleBlock } from '../helpers/deck-blocks.js';

test.use({ viewport: { width: 1280, height: 720 } });

const resolvers = {
  modelResolver: createModelResolver('fixtures/3d'),
  pointCloudResolver: createPointCloudResolver('fixtures/3d'),
};

/** For each element of the widget: which of list marker, spacing and size it has. */
async function shape(context: BrowserContext, html: string): Promise<Record<string, string>> {
  const page = await context.newPage();
  await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
  await page.setContent(html);
  const found = await page.evaluate(() => {
    const out: Record<string, string> = {};
    const root =
      document.querySelector('.ak-widget') ?? document.querySelector('main') ?? document.body;
    for (const element of root.querySelectorAll(':is(ul,ol,li,p,h2,h3,dl,dd)')) {
      if (element.closest('svg') !== null) continue;
      const style = getComputedStyle(element);
      const name = `${element.tagName.toLowerCase()}.${element.getAttribute('class') ?? ''}`;
      const some = (...values: string[]) => (values.some((v) => Number.parseFloat(v) > 0) ? 1 : 0);
      out[name] ??= [
        style.listStyleType,
        some(style.paddingLeft, style.marginLeft) ? 'indented' : '',
      ].join('|');
    }
    return out;
  });
  await page.close();
  return found;
}

for (const type of ADMITTED_EXAMPLES) {
  test(`${type} keeps its lists and indents`, async ({ context }) => {
    const block = exampleBlock(type, 'typical');
    const slide = await shape(
      context,
      compileDeck(blockDeck(block), { allowOverflow: true, ...resolvers }).html,
    );
    const paged = await shape(
      context,
      compile({ version: 1, meta: { title: 'Room' }, blocks: [block] }, resolvers).html,
    );
    const differ = Object.keys(slide).flatMap((name) => {
      const [marker, ...has] = (slide[name] as string).split('|');
      const [wanted, ...had] = (paged[name] ?? (slide[name] as string)).split('|');
      const lost = had.filter((mark, i) => mark !== '' && has[i] === '');
      return marker === wanted && lost.length === 0 ? [] : [`${name}: ${marker} ${wanted} ${lost}`];
    });
    expect(differ).toEqual([]);
  });
}

test('a key figure is drawn large', async ({ context }) => {
  const slide = compileDeck(blockDeck(exampleBlock('kpi', 'typical')), { allowOverflow: true });
  const page = await context.newPage();
  await page.setContent(slide.html);
  const size = await page
    .locator('.ak-kpi-value')
    .first()
    .evaluate((value) => Number.parseFloat(getComputedStyle(value).fontSize));
  expect(size).toBeGreaterThanOrEqual(28);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`drawings paint alike on every slide background under forced colours, ${scheme}`, async ({
    context,
  }) => {
    test.setTimeout(300_000);
    const paints = async (type: string, background: string): Promise<string[]> => {
      const deck = blockDeck(exampleBlock(type, 'typical')) as { slides: object[] };
      Object.assign(deck.slides[0] as object, { background });
      const page = await context.newPage();
      await page.emulateMedia({
        forcedColors: 'active',
        colorScheme: scheme,
        reducedMotion: 'reduce',
      });
      await page.setContent(compileDeck(deck as never, { allowOverflow: true, ...resolvers }).html);
      const found = await page.evaluate(() =>
        [...document.querySelectorAll('.ak-obj svg *')].map((mark) => {
          const style = getComputedStyle(mark);
          return `${mark.tagName}.${mark.getAttribute('class')} ${style.fill} ${style.stroke}`;
        }),
      );
      await page.close();
      return found;
    };
    for (const type of ADMITTED_EXAMPLES) {
      const plain = await paints(type, 'background');
      if (plain.length === 0) continue;
      for (const background of ['muted', 'accent', 'text']) {
        const changed = (await paints(type, background)).filter((paint, i) => paint !== plain[i]);
        expect.soft([...new Set(changed)].slice(0, 4), `${type} on ${background}`).toEqual([]);
      }
    }
  });
}
