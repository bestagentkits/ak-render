/**
 * A deck as PDF and PNG: one page or file per visible slide, at the stage's
 * size, matching what the player shows. The page rasters need poppler, which
 * the browser job installs; `DECK_MATRIX_PRINT=required` makes its absence fail.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect, test } from '@playwright/test';
import { buildSync } from 'esbuild';
import { parse } from 'yaml';
import { embedFrame } from '../../src/canvas/bridge/refresh.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { captureDeckPdf, type DeckPage } from '../../src/export/deck-export.js';
import { ExportError, exportPage } from '../../src/export/page-export.js';
import { designText, PAGE } from '../unit/canvas-bridge-fixtures.js';
import { board } from '../unit/canvas-export-fixtures.js';
import { browserWorkspace } from './browser-workspace.js';
import { decodePng, type Picture } from './deck-matrix-paint.js';
import { drawnPictures, half } from './deck-pictures.js';

const fixture = fileURLToPath(new URL('../../fixtures/decks/keynote-en.yaml', import.meta.url));
const workspace = browserWorkspace('deck-export');
const html = compileDeck(readFileSync(fixture, 'utf8'), { source: 'keynote-en' }).html;
const SLIDES = 15;
const deckOptions = { deck: true, executablePath: chromium.executablePath() } as const;
const hasPoppler = ['pdftoppm', 'pdftotext'].every(
  (tool) => spawnSync(tool, ['-v']).error === undefined,
);

/** Share of pixels where some channel differs by more than `by`. */
function differing(a: Picture, b: Picture, by: number): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let count = 0;
  for (let i = 0; i < a.width * a.height; i += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      const x = a.data[i * a.step + channel] as number;
      if (Math.abs(x - (b.data[i * b.step + channel] as number)) > by) {
        count += 1;
        break;
      }
    }
  }
  return count / (a.width * a.height);
}

/** The player itself, one finished slide at a time: what an export is held to. */
async function reference(path: string): Promise<Buffer[]> {
  // The same browser binary as the export: another build rasterises edges its own way.
  const browser = await chromium.launch({ executablePath: deckOptions.executablePath });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    colorScheme: 'light',
  });
  await page.goto(`file://${path}`);
  await page.evaluate(
    () => (window as unknown as { akDeck: { ready: Promise<unknown> } }).akDeck.ready,
  );
  const ids = await page
    .locator('.ak-doc > .ak-slide')
    .evaluateAll((slides) => slides.map((slide) => slide.getAttribute('data-ak-slide') ?? ''));
  const shots: Buffer[] = [];
  for (const slideId of ids) {
    await page.evaluate(async (id) => {
      const { akDeck } = window as unknown as { akDeck: { freeze(t: object): unknown } };
      akDeck.freeze({ slideId: id, step: 'final' });
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, slideId);
    shots.push(await page.screenshot());
  }
  await browser.close();
  return shots;
}

const DAMAGE = [
  ['a cut PNG', 'image/png', half],
  [
    'a PNG with zeroed data',
    'image/png',
    (bytes: Buffer): Buffer => {
      const data = bytes.indexOf('IDAT') + 4;
      return Buffer.from(bytes).fill(0, data, data + bytes.readUInt32BE(data - 8));
    },
  ],
  ['a cut JPEG', 'image/jpeg', half],
] as const;

/** A deck with the picture as a slide object. */
const pictureDeck = (mime: string, data: string): string =>
  compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'One picture' },
    assets: { shot: { type: mime, data } },
    slides: [
      { layout: 'title-content', objects: [{ type: 'image', src: 'asset:shot', alt: 'Bars' }] },
    ],
  }).html;

/** A deck whose only picture is inside a design frame, drawn as an SVG `<image>`. */
function frameDeck(dir: string, mime: string, data: string): string {
  const bytes = Buffer.from(data, 'base64');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const design = board(
    [{ id: 'shot', type: 'image', x: 0, y: 0, width: 200, height: 120, asset: 'pic' }],
    { assets: { pic: { mime, data, size: bytes.length, sha256 } } },
  );
  writeFileSync(join(dir, 'frame.akdesign'), designText(design));
  writeFileSync(join(dir, 'host.yaml'), PAGE);
  embedFrame(join(dir, 'host.yaml'), {
    design: join(dir, 'frame.akdesign'),
    frame: 'board',
    alt: 'Bars',
  });
  const page = parse(readFileSync(join(dir, 'host.yaml'), 'utf8'));
  return compileDeck({
    kind: 'deck',
    version: 1,
    meta: { title: 'One frame' },
    assets: page.assets,
    slides: [
      {
        layout: 'title-content',
        objects: [
          { type: 'block', block: page.blocks.at(-1), frame: { x: 80, y: 80, w: 800, h: 560 } },
        ],
      },
    ],
  }).html;
}

test.describe('deck export', () => {
  test.describe.configure({ timeout: 180_000 });

  test('every visible slide is one PNG equal to the stage, and one equal page', async ({
    browserName: _browser,
  }, info) => {
    const path = workspace.write('keynote', html);
    const out = join(dirname(path), 'k.png');
    const png = await exportPage({ ...deckOptions, html, format: 'png', out });
    expect(png.deck).toMatchObject({ slides: SLIDES, stills: 1 });
    expect([png.blockedRequests, png.missingAssets]).toEqual([0, 0]);
    const files = png.deck?.files ?? [];
    expect(files).toHaveLength(SLIDES);
    const shots = files.map((file) => readFileSync(file));
    const stage = await reference(path);
    expect(stage).toHaveLength(SLIDES);
    const off = shots.flatMap((shot, i) => {
      const share = differing(decodePng(shot), decodePng(stage[i] as Buffer), 16);
      return share > 0.001 ? [`slide ${i + 1}: ${share}`] : [];
    });
    expect(off).toEqual([]);

    const pdfOut = join(dirname(path), 'k.pdf');
    const pdf = await exportPage({ ...deckOptions, html, format: 'pdf', out: pdfOut });
    expect(pdf.deck).toMatchObject({ slides: SLIDES });
    const bytes = readFileSync(pdfOut).toString('latin1');
    expect(bytes).toContain('/StructTreeRoot');
    expect(bytes).toMatch(/\/Marked\s+true/u);
    const boxes = [...bytes.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/gu)];
    expect(boxes).toHaveLength(SLIDES);
    for (const [, width, height] of boxes) {
      expect(Math.abs(Number(width) - 960)).toBeLessThan(0.1);
      expect(Math.abs(Number(height) - 540)).toBeLessThan(0.1);
    }

    if (!hasPoppler) {
      expect(process.env.DECK_MATRIX_PRINT, 'poppler is not installed').not.toBe('required');
      info.annotations.push({ type: 'not-checked', description: 'PDF page rasters: no poppler' });
      return;
    }
    const text = execFileSync('pdftotext', [pdfOut, '-'], { encoding: 'utf8' });
    for (const hidden of ['Keyboard shortcuts', 'Jump to slide', 'PRIVATE-NOTE']) {
      expect(text).not.toContain(hidden);
    }
    const prefix = info.outputPath('page');
    execFileSync('pdftoppm', ['-r', '192', '-png', pdfOut, prefix]);
    const pages = readdirSync(dirname(prefix))
      .filter((name) => name.startsWith('page-'))
      .sort();
    expect(pages).toHaveLength(SLIDES);
    const shares = pages.map((name, i) =>
      differing(
        decodePng(readFileSync(join(dirname(prefix), name))),
        decodePng(shots[i] as Buffer),
        64,
      ),
    );
    info.annotations.push({
      type: 'page-difference',
      description: shares.map((share) => share.toFixed(4)).join(' '),
    });
    // Two rasterisers differ along edges; a lost or moved object differs in area.
    expect(Math.max(...shares)).toBeLessThan(0.015);
  });

  test('reading the DOM before print leaves tagged table references and bytes stable', async () => {
    const browser = await chromium.launch({ executablePath: deckOptions.executablePath });
    try {
      const print = async (read: 'none' | 'snapshot' | 'document' | 'reverse') => {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 720 },
          deviceScaleFactor: 2,
          colorScheme: 'light',
          reducedMotion: 'reduce',
          offline: true,
        });
        try {
          await page.route('**/*', (route) => route.abort());
          await page.setContent(html);
          const cdp = await page.context().newCDPSession(page);
          if (read === 'snapshot')
            await cdp.send('DOMSnapshot.captureSnapshot', { computedStyles: [] });
          if (read === 'document') await cdp.send('DOM.getDocument', { depth: -1 });
          if (read === 'reverse') {
            for (const i of [3, 2, 1, 0]) {
              const { result } = await cdp.send('Runtime.evaluate', {
                expression: `document.querySelectorAll(".ak-table-scroll th")[${i}]`,
              });
              if (!result.objectId) throw new Error('Missing deck table header');
              await cdp.send('DOM.describeNode', { objectId: result.objectId, depth: 0 });
            }
          }
          const result = await captureDeckPdf(page as unknown as DeckPage, {
            out: 'test.pdf',
            remaining: () => 60000,
            check: () => {},
            progress: { slides: 0, captured: 0 },
          });
          return result.pdf;
        } finally {
          await page.close();
        }
      };
      const pdf = await print('none');
      const text = pdf.toString('latin1');
      expect(text).toContain('/Marked true');
      expect(text).toMatch(/\/IDTree \d+ 0 R/u);
      const headers = [
        ...text.matchAll(
          /(\d+) 0 obj\n<<\/Type \/StructElem\n\/S \/TH\n(?:(?!endobj)[\s\S])*?\/ID \((node\d{8})\)/gu,
        ),
      ];
      expect(headers).toHaveLength(4);
      for (const [, object, id] of headers) {
        expect(text).toContain(`(${id}) ${object} 0 R`);
        expect(text).toContain(`/Headers [(${id})]`);
      }
      expect(text).toContain('/Limits [(node00000001) (node00000004)]');
      for (const read of ['snapshot', 'document', 'reverse'] as const)
        expect((await print(read)).equals(pdf), read).toBe(true);
    } finally {
      await browser.close();
    }
  });

  test('the same deck gives the same bytes', async () => {
    const dir = dirname(workspace.write('keynote', html));
    for (const format of ['png', 'pdf'] as const) {
      const [a, b] = [join(dir, `a.${format}`), join(dir, `b.${format}`)];
      const first = await exportPage({ ...deckOptions, html, format, out: a });
      const second = await exportPage({ ...deckOptions, html, format, out: b });
      const count = format === 'png' ? SLIDES : 1;
      expect(first.deck?.files).toHaveLength(count);
      expect(second.deck?.files).toHaveLength(count);
      for (let i = 0; i < count; i++) {
        const left = readFileSync(first.deck?.files[i] as string);
        const right = readFileSync(second.deck?.files[i] as string);
        const same = left.equals(right);
        const at = same ? -1 : left.findIndex((byte, j) => byte !== right[j]);
        const offset = at === -1 ? left.length : at;
        expect(
          same,
          `${format} #${i + 1}: first difference at byte ${offset}, lengths ${left.length} and ${right.length}`,
        ).toBe(true);
      }
    }
  });

  for (const [what, broken, message] of [
    ['a font', html.replace(/data:font\/woff2;base64,/gu, '$&AAAA'), /font\(s\) did not load/u],
    [
      'a picture',
      html.replace(/data:image\/jpeg;base64,/gu, '$&AAAA'),
      /picture\(s\) did not load/u,
    ],
  ] as const) {
    test(`${what} that does not load fails the export and writes nothing`, async () => {
      expect(broken).not.toBe(html);
      const dir = dirname(workspace.write('keynote', html));
      for (const format of ['png', 'pdf'] as const) {
        const out = join(dir, `broken-${what.slice(2)}.${format}`);
        const failed = exportPage({ ...deckOptions, html: broken, format, out });
        await expect(failed).rejects.toThrow(message);
        await expect(failed).rejects.toBeInstanceOf(ExportError);
        expect(readdirSync(dir).filter((name) => name.startsWith('broken-'))).toEqual([]);
      }
    });
  }

  test('a picture whose data is damaged behind an intact header writes nothing', async () => {
    const dir = dirname(workspace.write('keynote', html));
    const pictures = await drawnPictures();
    for (const [name, mime, damage] of DAMAGE) {
      const good = pictures[mime];
      const bad = damage(Buffer.from(good, 'base64')).toString('base64');
      for (const [place, deck] of [
        ['object', pictureDeck(mime, good)],
        ['frame', frameDeck(dir, mime, good)],
      ] as const) {
        const broken = deck.replaceAll(good, bad);
        expect(broken, `${name} ${place}`).not.toBe(deck);
        for (const format of ['png', 'pdf'] as const) {
          const out = join(dir, `damaged.${format}`);
          await expect(
            exportPage({ ...deckOptions, html: broken, format, out }),
            `${name} ${place} ${format}`,
          ).rejects.toMatchObject({
            code: 'load-failed',
            message: expect.stringContaining('1 picture(s) did not load'),
          });
          expect(readdirSync(dir).filter((file) => file.startsWith('damaged'))).toEqual([]);
        }
        const whole = join(dir, `whole-${place}.pdf`);
        await exportPage({ ...deckOptions, html: deck, format: 'pdf', out: whole });
      }
    }
  });

  test('a title that reads like a PDF page object does not add a page', async () => {
    const dir = dirname(workspace.write('keynote', html));
    const titled = compileDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'How a /Type /Page entry works: 1 0 obj <</Type /Page' },
      slides: [{ layout: 'agenda', objects: [{ type: 'text', slot: 'title', text: 'One' }] }],
    }).html;
    const out = join(dir, 'titled.pdf');
    const taken = await exportPage({ ...deckOptions, html: titled, format: 'pdf', out });
    expect(taken.deck).toMatchObject({ slides: 1 });
  });

  test('a full-stage solid rectangle is a valid one-colour PNG', async () => {
    const solid = compileDeck({
      kind: 'deck',
      version: 1,
      meta: { title: 'Colour' },
      slides: [
        {
          layout: 'blank',
          objects: [
            {
              type: 'shape',
              shape: 'rect',
              fill: 'accent',
              frame: { x: 0, y: 0, w: 1280, h: 720 },
            },
          ],
        },
      ],
    }).html;
    const out = join(workspace.dir(), 'solid.png');
    const taken = await exportPage({ ...deckOptions, html: solid, format: 'png', out, scale: 1 });
    const shot = decodePng(readFileSync(taken.deck?.files[0] as string));
    const rgb = shot.data.slice(0, shot.step);
    expect(shot.data.every((n, i) => n === rgb[i % shot.step])).toBe(true);
    expect(new Set(rgb).size).toBeGreaterThan(1);
  });

  test('the PDF CLI streams only the document with --out -', async () => {
    const cwd = workspace.dir();
    const built = resolve('test-results', `deck-export-cli-${process.pid}.mjs`);
    buildSync({
      entryPoints: [resolve('src/cli.ts')],
      bundle: true,
      platform: 'node',
      format: 'esm',
      packages: 'external',
      outfile: built,
      logLevel: 'error',
    });
    const file = join(cwd, 'tiny.json');
    writeFileSync(
      file,
      JSON.stringify({
        kind: 'deck',
        version: 1,
        meta: { title: 'One' },
        slides: [{ layout: 'section', objects: [{ type: 'text', slot: 'title', text: 'One' }] }],
      }),
    );
    const args = [
      built,
      'export',
      file,
      '--format',
      'pdf',
      '--out',
      '-',
      '--chromium',
      chromium.executablePath(),
      '--json',
    ];
    // Playwright sets FORCE_COLOR. Passing both it and NO_COLOR makes Node
    // itself print a warning before the CLI can write its receipt.
    const env = { ...process.env };
    delete env.FORCE_COLOR;
    const done = spawnSync(process.execPath, args, { cwd, env });
    rmSync(built, { force: true });
    expect(done.status, done.stderr.toString()).toBe(0);
    expect(JSON.parse(done.stderr.toString())).toMatchObject({
      ok: true,
      deck: { files: ['/dev/stdout'] },
    });
    expect(done.stdout.toString('latin1')).toMatch(/^%PDF-[\s\S]*%%EOF\s*$/u);
    expect(readdirSync(cwd)).not.toContain('-');
  });

  test('a budget too short for the deck says so and writes nothing', async () => {
    const dir = dirname(workspace.write('keynote', html));
    const out = join(dir, 'late.png');
    const failed = exportPage({ ...deckOptions, html, format: 'png', out, timeoutMs: 1_200 });
    await expect(failed).rejects.toMatchObject({ code: 'timeout' });
    expect(readdirSync(dir).filter((name) => name.startsWith('late'))).toEqual([]);
  });
});
