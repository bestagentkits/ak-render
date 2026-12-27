import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { type Browser, chromium, expect, test } from '@playwright/test';
import { runExport } from '../../src/canvas/cli/export.js';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { drawPdf } from '../../src/canvas/io/export-pdf.js';
import { drawRaster } from '../../src/canvas/io/export-raster.js';
import { readPngTile } from '../../src/export/png-stitch.js';
import {
  awkwardLayout,
  board,
  fontAsset,
  SHOWCASE,
  showcase,
  text,
} from '../unit/canvas-export-fixtures.js';

// The exporter draws in its own Chromium; the specs give it the one Playwright runs.
let executablePath: string;
test.beforeEach(({ browser: _ }, info) => {
  executablePath = info.project.use.launchOptions?.executablePath ?? chromium.executablePath();
});
const chosen = () => (executablePath ? { executablePath } : {});

let folder: string;
test.beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-export-'));
});
test.afterEach(() => rmSync(folder, { recursive: true, force: true }));
const at = (name: string) => join(folder, name);

async function png(name: string, more: { bandPixels?: number; scale?: number } = {}) {
  const frame = prepareFrame(showcase(), 'page', 'png');
  const staged = at(name);
  const made = await drawRaster(frame, {
    format: 'png',
    scale: more.scale ?? 1,
    staged,
    ...(more.bandPixels ? { bandPixels: more.bandPixels } : {}),
    ...chosen(),
  });
  return { ...made, bytes: readFileSync(staged) };
}

/**
 * Pixels of two PNG files, decoded in the page, and how many of the first have no
 * pixel like it in the second within `reach` pixels. A reach of one forgives the
 * anti-aliasing of an edge, and nothing that moved further.
 */
async function differing(browser: Browser, a: Buffer, b: Buffer, tolerance: number, reach = 0) {
  const page = await browser.newPage();
  const result = await page.evaluate(
    async ([one, two, slack, around]) => {
      const pixels = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height);
      };
      const [left, right] = [await pixels(one as string), await pixels(two as string)];
      const { width, height } = left;
      if (width !== right.width || height !== right.height) return -1;
      const d = around as number;
      const like = (i: number, j: number) =>
        [0, 1, 2, 3].every(
          (c) => Math.abs((left.data[i + c] ?? 0) - (right.data[j + c] ?? 0)) <= (slack as number),
        );
      let count = 0;
      for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1) {
          let found = false;
          for (let v = Math.max(0, y - d); v <= Math.min(height - 1, y + d) && !found; v += 1)
            for (let u = Math.max(0, x - d); u <= Math.min(width - 1, x + d) && !found; u += 1)
              found = like((y * width + x) * 4, (v * width + u) * 4);
          if (!found) count += 1;
        }
      return count;
    },
    [a.toString('base64'), b.toString('base64'), tolerance, reach] as const,
  );
  await page.close();
  return result;
}

test('a picture captured in bands equals one captured whole', async ({ browser }) => {
  const whole = await png('whole.png', { scale: 2 });
  const banded = await png('banded.png', { scale: 2, bandPixels: 1280 * 100 });
  expect(whole.tiles).toBe(1);
  expect(banded.tiles).toBeGreaterThan(5);
  expect(readPngTile(banded.bytes)).toMatchObject({ width: 1280, height: 960 });
  expect(await differing(browser, whole.bytes, banded.bytes, 2)).toBe(0);
});

test('the HTML shows the frame without scripts or requests', async ({ browser }) => {
  const file = at('page.html');
  writeFileSync(file, frameHtml(prepareFrame(showcase(), 'page', 'html')));
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 640, height: 480 },
  });
  const page = await context.newPage();
  const requests: string[] = [];
  const messages: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  page.on('console', (message) => messages.push(message.text()));
  await page.goto(pathToFileURL(file).href);
  const shot = await page.screenshot({ type: 'png' });
  expect(requests).toEqual([pathToFileURL(file).href]);
  expect(messages).toEqual([]);
  await context.close();
  const picture = await png('page.png');
  // Text set inside boxes of their own may anti-alias a little differently.
  const off = await differing(browser, shot, picture.bytes, 40);
  expect(off).toBeGreaterThanOrEqual(0);
  expect(off).toBeLessThan(640 * 480 * 0.002);
});

for (const frameId of ['board', 'turned', 'column'])
  test(`the HTML of auto layout matches the drawing of the frame ${frameId}`, async ({
    browser,
  }) => {
    const document = awkwardLayout();
    const staged = at('layout.png');
    const made = await drawRaster(prepareFrame(document, frameId, 'png'), {
      format: 'png',
      scale: 1,
      staged,
      ...chosen(),
    });
    const file = at('layout.html');
    writeFileSync(file, frameHtml(prepareFrame(document, frameId, 'html')));
    const context = await browser.newContext({
      javaScriptEnabled: false,
      viewport: { width: made.width, height: made.height },
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(file).href);
    const shot = await page.screenshot({ type: 'png' });
    await context.close();
    const off = await differing(browser, shot, readFileSync(staged), 40, 1);
    expect(off).toBeGreaterThanOrEqual(0);
    expect(off).toBeLessThan(made.width * made.height * 0.004);
  });

test('the HTML scales to a narrow window and never scrolls sideways', async ({ browser }) => {
  const file = at('page.html');
  writeFileSync(file, frameHtml(prepareFrame(showcase(), 'page', 'html')));
  const context = await browser.newContext({ viewport: { width: 320, height: 600 } });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href);
  const sizes = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    stage: (document.querySelector('.stage') as Element).getBoundingClientRect().toJSON(),
  }));
  expect(sizes.scroll).toBe(320);
  expect(sizes.stage.width).toBeCloseTo(320, 0);
  expect(sizes.stage.height).toBeCloseTo(240, 0);
  await context.close();
});

test('the PDF is one page of the frame size with text that can be read', async () => {
  const bytes = await drawPdf(prepareFrame(showcase(), 'page', 'pdf'), chosen());
  const body = bytes.toString('latin1');
  expect(body.match(/\/Type \/Page\b/g)).toHaveLength(1);
  const box = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(body);
  expect(Number(box?.[1])).toBeCloseTo(480, 0);
  expect(Number(box?.[2])).toBeCloseTo(360, 0);
  // The creator is a name of the program, never a description of the machine.
  expect(/\/Creator \(([^)]*)\)/.exec(body)?.[1]).toMatch(/^(ak-render|Chromium)$/);
  expect(body).toContain('D:20000101000000');
  expect(body).not.toContain('SENTINEL');
  // Shadows are drawn as pictures, as the report says.
  expect(body.match(/\/Subtype \/Image/g)?.length ?? 0).toBeGreaterThan(2);
  const again = await drawPdf(prepareFrame(showcase(), 'page', 'pdf'), chosen());
  expect(again.equals(bytes)).toBe(true);
  // Nothing of the hidden text is in a compressed stream either.
  for (const match of body.matchAll(/stream\r?\n([\s\S]*?)endstream/g)) {
    let open: string;
    try {
      open = inflateSync(Buffer.from(match[1] as string, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    expect(open).not.toContain('SENTINEL');
  }
});

test('a font the browser cannot load stops the export and leaves nothing', async () => {
  const document = board([text('words', 'ab', { textStyle: { fontFamily: 'Mine' } })], {
    assets: { f: fontAsset(0) },
  });
  writeFileSync(at('a.akdesign'), JSON.stringify(document));
  let out = '';
  const io = { stdout: (s: string) => (out += s), stderr: () => undefined };
  for (const format of ['png', 'jpeg', 'pdf']) {
    out = '';
    const flags = { json: true, format, chromium: executablePath || undefined };
    expect(await runExport([at('a.akdesign')], io, flags)).toBe(1);
    expect(JSON.parse(out).error.code).toBe('FONT_NOT_LOADED');
  }
  expect(readdirSync(folder)).toEqual(['a.akdesign']);
});

// Linux can omit /proc/<pid>/task/<tid>/children. Build the parent map
// once per observation, inspecting arguments only for our own descendants.
function processTree(): (of?: number) => number[] {
  if (process.platform !== 'linux') return () => [];
  const children = new Map<number, number[]>();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/u.test(entry)) continue;
    try {
      const status = readFileSync(`/proc/${entry}/status`, 'utf8');
      const parent = Number(/^PPid:\s*(\d+)/mu.exec(status)?.[1]);
      if (parent > 0) {
        const list = children.get(parent) ?? [];
        list.push(Number(entry));
        children.set(parent, list);
      }
    } catch {
      // Exited during the scan.
    }
  }
  return (of = process.pid) => {
    const found = new Set(children.get(of));
    for (const pid of found) for (const child of children.get(pid) ?? []) found.add(child);
    return [...found];
  };
}

const command = (pid: number): string => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8');
  } catch {
    return '';
  }
};
// Match the exporter's exact Chromium argument. A working directory or an
// unrelated browser executable can also have "ak-render" in its path.
const isExporter = (pid: number) => command(pid).split('\0').includes('--user-agent=ak-render');
const exporters = (descendants = processTree()) => descendants().filter(isExporter);

/** A design large enough that its bands take a while to capture. */
function tall() {
  return board(
    Array.from({ length: 200 }, (_, i) => ({
      id: `s${i}`,
      type: 'shape',
      shape: 'ellipse',
      x: (i % 10) * 200,
      y: Math.floor(i / 10) * 700,
      width: 190,
      height: 600,
      fills: [{ kind: 'solid', color: '#2563eb' }],
      shadows: [{ x: 0, y: 20, blur: 60, spread: 0, color: '#00000080' }],
    })),
    {},
    { width: 2000, height: 14_000 },
  );
}

test('a cancelled export leaves no file, no staging folder and no browser', async () => {
  const controller = new AbortController();
  const existing = new Set(process.platform === 'linux' ? exporters() : []);
  const frame = prepareFrame(tall(), 'board', 'png');
  const staged = at('picture');
  const running = drawRaster(frame, {
    format: 'png',
    scale: 2,
    staged,
    bandPixels: 4000 * 200,
    signal: controller.signal,
    ...chosen(),
  });
  // The first bands are on disk once the staged file, named at random, has bytes.
  const bandsStaged = () =>
    readdirSync(folder).some(
      (name) =>
        name.endsWith('.partial') && (statSync(at(name), { throwIfNoEntry: false })?.size ?? 0) > 0,
    );
  await expect.poll(bandsStaged, { timeout: 60_000 }).toBe(true);
  const started = () => exporters().filter((pid) => !existing.has(pid));
  const tracked = process.platform === 'linux' ? started() : [];
  if (process.platform === 'linux') expect(tracked.length).toBeGreaterThan(0);
  controller.abort();
  await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  expect(readdirSync(folder)).toEqual([]);
  if (process.platform === 'linux') {
    // Check the original PIDs too, even if a process was reparented on exit.
    await expect
      .poll(() => [...new Set([...tracked.filter(isExporter), ...started()])])
      .toEqual([]);
  }
});

test('a picture larger than one capture is written whole', async ({ browserName: _ }, info) => {
  // 112 million pixels take most of a minute on a busy machine.
  info.setTimeout(180_000);
  const staged = at('large.png');
  let peak = 0;
  const proportional = (pid: number) => {
    try {
      const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      return Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
    } catch {
      return 0;
    }
  };
  const sample = setInterval(() => {
    const descendants = processTree();
    const exporter = exporters(descendants);
    const all = new Set(exporter.flatMap((pid) => [pid, ...descendants(pid)]));
    let total = 0;
    for (const pid of all) total += proportional(pid);
    peak = Math.max(peak, total);
  }, 100);
  try {
    const made = await drawRaster(prepareFrame(tall(), 'board', 'png'), {
      // The export's own limit is for one person's frame, not for a busy machine.
      timeoutMs: 170_000,
      format: 'png',
      scale: 2,
      staged,
      ...chosen(),
    });
    expect(made).toMatchObject({ width: 4000, height: 28_000 });
    expect(made.tiles).toBeGreaterThan(1);
    const header = readFileSync(staged);
    expect([header.readUInt32BE(16), header.readUInt32BE(20)]).toEqual([4000, 28_000]);
    // Recorded, not judged: it depends on the browser and the machine.
    info.annotations.push({
      type: 'memory',
      description: `peak browser memory ${Math.round(peak / 1024)} MiB for 4000 by 28000`,
    });
    console.log(`peak browser memory ${Math.round(peak / 1024)} MiB, ${made.tiles} tiles`);
  } finally {
    clearInterval(sample);
  }
});

test('Ctrl-C during a command removes what it staged', async () => {
  test.skip(process.platform === 'win32', 'Windows cannot send SIGINT to a single process');
  writeFileSync(at('a.akdesign'), JSON.stringify(tall()));
  let out = '';
  const io = { stdout: (s: string) => (out += s), stderr: () => undefined };
  const flags = { json: true, format: 'png', scale: '2', chromium: executablePath || undefined };
  const running = runExport([at('a.akdesign')], io, flags);
  await expect
    .poll(() => readdirSync(folder).some((name) => name.startsWith('.ak-render-')), {
      timeout: 60_000,
      intervals: [20],
    })
    .toBe(true);
  process.kill(process.pid, 'SIGINT');
  expect(await running).toBe(1);
  expect(JSON.parse(out).error.code).toBe('CANCELLED');
  expect(readdirSync(folder)).toEqual(['a.akdesign']);
});

test('the command writes each format beside its report', async () => {
  writeFileSync(at('a.akdesign'), readFileSync(SHOWCASE));
  const io = { stdout: () => undefined, stderr: () => undefined };
  for (const format of ['png', 'jpeg', 'pdf']) {
    const flags = { json: false, format, chromium: executablePath || undefined };
    expect(await runExport([at('a.akdesign')], io, { ...flags, frame: 'page' })).toBe(0);
  }
  expect(readdirSync(folder).sort()).toEqual(
    [
      'a.akdesign',
      'a.jpg',
      'a.jpg.report.json',
      'a.pdf',
      'a.pdf.report.json',
      'a.png',
      'a.png.report.json',
    ].sort(),
  );
  expect(readFileSync(at('a.jpg')).subarray(0, 2).toString('hex')).toBe('ffd8');
});
