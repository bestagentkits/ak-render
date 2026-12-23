/** A frame holding a library instance, written by the export command in every format. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { runExport } from '../../src/canvas/cli/export.js';
import { serializeDesign } from '../../src/design/index.js';
import { fromLibrary, local } from '../unit/canvas-library-export-fixtures.js';

// The exporter draws in its own Chromium; the spec gives it the one Playwright runs.
let executablePath: string;
test.beforeEach(({ browser: _ }, info) => {
  executablePath = info.project.use.launchOptions?.executablePath ?? '';
});

let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-library-export-'));
});
test.afterEach(() => rmSync(folder, { recursive: true, force: true }));

test('library content exports in all five formats as the same layers of one’s own do', async ({
  page,
}) => {
  const written = async (name: string, format: string) => {
    const out = join(folder, `${name}.${format}`);
    let said = '';
    const io = {
      stdout: (text: string) => {
        said += text;
      },
      stderr: () => undefined,
    };
    const drawn = !['svg', 'html'].includes(format);
    const chromium = drawn ? executablePath || undefined : undefined;
    const flags = { json: true, format, out, chromium };
    const code = await runExport([join(folder, `${name}.akdesign`)], io, {
      ...flags,
      frame: 'board',
    });
    expect([format, code, JSON.parse(said).warnings ?? [], code ? said : '']).toEqual([
      format,
      0,
      [],
      '',
    ]);
    return readFileSync(out);
  };
  writeFileSync(join(folder, 'taken.akdesign'), serializeDesign(fromLibrary()));
  writeFileSync(join(folder, 'own.akdesign'), serializeDesign(local()));
  for (const format of ['svg', 'png', 'jpeg', 'pdf', 'html']) {
    const taken = await written('taken', format);
    const own = await written('own', format);
    expect(taken.equals(own), `${format} differs`).toBe(true);
  }

  // The picture and the words are really drawn, the words in their own font.
  const data = readFileSync(join(folder, 'taken.png')).toString('base64');
  const seen = await page.evaluate(async (source) => {
    const image = new Image();
    image.src = `data:image/png;base64,${source}`;
    await image.decode();
    const context = new OffscreenCanvas(image.width, image.height).getContext(
      '2d',
    ) as OffscreenCanvasRenderingContext2D;
    context.drawImage(image, 0, 0);
    const picture = [...context.getImageData(70, 130, 1, 1).data].slice(0, 3);
    const words = context.getImageData(20, 20, 280, 40).data;
    return { picture, inked: words.some((value, i) => i % 4 === 0 && value < 128) };
  }, data);
  expect(seen).toEqual({ picture: [220, 38, 38], inked: true });
});
