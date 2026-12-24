import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { zip } from '../../src/deck/pptx/zip.js';
import { toEmu } from '../../src/deck/stage.js';

const EMU = toEmu(1);
const installed = (tool: string) =>
  spawnSync(tool, ['-v'], { stdio: 'ignore' }).error === undefined;
const canRender = installed('soffice') && installed('pdftoppm');

const SHORT = ['Bắc', 'Nam', 'Đông', 'Tây', 'Huế', 'Vinh', 'Hà', 'Đà'];
const LONG = [
  'Đồng bằng sông Cửu Long mở rộng',
  'Trung du và miền núi phía Bắc',
  'Bắc Trung Bộ và Duyên hải miền Trung',
  'Thành phố Hồ Chí Minh và vùng phụ cận',
  'Tây Nguyên và các tỉnh lân cận',
  'Đông Nam Bộ và khu công nghiệp',
  'Đồng bằng sông Hồng và Thủ đô',
  'Vùng kinh tế trọng điểm phía Nam',
];
const FRAMES = [
  { x: 64, y: 64, w: 1152, h: 592 },
  { x: 80, y: 192, w: 560, h: 440 },
  { x: 40, y: 40, w: 420, h: 260 },
];
const KINDS = ['column', 'bar', 'line', 'area', 'pie', 'doughnut'] as const;

interface Case {
  where: string;
  frame: { x: number; y: number; w: number; h: number };
  chart: Record<string, unknown>;
}

function cases(sets: readonly (readonly string[])[]): Case[] {
  return KINDS.flatMap((kind) =>
    [2, 3, 4, 5, 6, 7, 8].flatMap((count) =>
      sets.flatMap((names) =>
        FRAMES.map((frame) => {
          const round = kind === 'pie' || kind === 'doughnut';
          const used = names.slice(0, count);
          const values = (s: number) => [30 + 7 * s, 60 - 3 * s, 20 + 5 * s, 45];
          return {
            where: `${kind} ${count} ${names === LONG ? 'long' : 'short'} ${frame.w}`,
            frame,
            chart: round
              ? {
                  chart: kind,
                  categories: used,
                  series: [{ name: 'Tỷ trọng', values: used.map((_, i) => 10 + i) }],
                }
              : {
                  chart: kind,
                  categories: ['Q1', 'Q2', 'Q3', 'Q4'],
                  series: used.map((name, s) => ({ name, values: values(s) })),
                },
          };
        }),
      ),
    ),
  );
}

/** The parts of a ZIP whose entries are stored, as this exporter writes them. */
function entries(bytes: Uint8Array): { name: string; data: Uint8Array }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: { name: string; data: Uint8Array }[] = [];
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const size = view.getUint32(at + 18, true);
    const start = at + 30 + view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, start));
    out.push({ name, data: bytes.subarray(start, start + size) });
    at = start + size;
  }
  return out;
}

/** Page images, one stage unit to half a pixel. */
function render(dir: string, name: string, bytes: Uint8Array): string[] {
  const file = join(dir, `${name}.pptx`);
  writeFileSync(file, bytes);
  const profile = `-env:UserInstallation=${pathToFileURL(join(dir, 'profile')).href}`;
  execFileSync('soffice', [profile, '--headless', '--convert-to', 'pdf', '--outdir', dir, file], {
    stdio: 'ignore',
    timeout: 400_000,
  });
  execFileSync('pdftoppm', ['-r', '48', join(dir, `${name}.pdf`), join(dir, `${name}-page`)]);
  return readdirSync(dir)
    .filter((f) => f.startsWith(`${name}-page`))
    .sort()
    .map((f) => join(dir, f));
}

function pixels(path: string): { width: number; data: Uint8Array } {
  const file = readFileSync(path);
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/u.exec(file.subarray(0, 40).toString('latin1'));
  return { width: Number(header?.[1]), data: file.subarray(header?.[0].length) };
}

/** The box of a manual layout, in stage units on the slide. */
function box(xml: string, frame: Case['frame']) {
  const at = (tag: string) => Number(new RegExp(`<c:${tag} val="([^"]+)"`, 'u').exec(xml)?.[1]);
  return {
    l: frame.x + at('x') * frame.w,
    t: frame.y + at('y') * frame.h,
    r: frame.x + (at('x') + at('w')) * frame.w,
    b: frame.y + (at('y') + at('h')) * frame.h,
  };
}

const decode = (data: Uint8Array | undefined) => new TextDecoder().decode(data);

const squash = (text: string) => text.normalize('NFC').replace(/\s/gu, '');

/** What the legend lists: the slices of a pie, else the series. */
function legendNames(xml: string): string[] {
  const round = xml.includes('<c:pieChart>') || xml.includes('<c:doughnutChart>');
  const [open, close] = round ? ['<c:cat>', '</c:cat>'] : ['<c:tx>', '</c:tx>'];
  return xml
    .split(open)
    .slice(1)
    .flatMap((part) =>
      part
        .slice(0, part.indexOf(close))
        .split('<c:v>')
        .slice(1)
        .map((value) => value.slice(0, value.indexOf('</c:v>'))),
    );
}

/** Every shape and connector of a slide. */
const SHAPE = /<p:(sp|cxnSp)>.*?<\/p:\1>/gsu;
const isLegend = (shape: string) => / name="c\d+ legend/u.test(shape);

/** The frames of the drawn legend shapes of a slide, in stage units. */
function drawnBoxes(xml: string) {
  return (xml.match(SHAPE) ?? []).filter(isLegend).map((shape) => {
    const at = /<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/u.exec(shape);
    const [x = 0, y = 0, w = 0, h = 0] = (at?.slice(1) ?? []).map((v) => Number(v) / EMU);
    return { l: x, t: y, r: x + w, b: y + h };
  });
}

/** The text lines of the drawn legend of a slide. */
const drawnLines = (xml: string): string[] =>
  (xml.match(SHAPE) ?? [])
    .filter(isLegend)
    .flatMap((shape) => [...shape.matchAll(/<a:t>([^<]*)<\/a:t>/gu)].map((m) => m[1] ?? ''));

/** The same file with every chart legend taken out. */
function withoutLegends(parts: ReturnType<typeof entries>): Uint8Array {
  return zip(
    parts.map((part) => {
      if (/^ppt\/slides\/slide\d+\.xml$/u.test(part.name)) {
        const xml = decode(part.data).replace(SHAPE, (shape) => (isLegend(shape) ? '' : shape));
        return { name: part.name, data: new TextEncoder().encode(xml) };
      }
      if (!/^ppt\/charts\/chart\d+\.xml$/u.test(part.name)) return part;
      const xml = decode(part.data);
      const from = xml.indexOf('<c:legend>');
      const to = xml.indexOf('</c:legend>') + '</c:legend>'.length;
      const bare = from < 0 ? xml : xml.slice(0, from) + xml.slice(to);
      return { name: part.name, data: new TextEncoder().encode(bare) };
    }),
  );
}

describe.skipIf(!canRender)('pptx legend as LibreOffice draws it', () => {
  // A deck holds at most 100 slides, so the sweep is split.
  const sweep = cases([SHORT, LONG]);
  const decks = [0, 1, 2].map((i) => [i + 1, sweep.slice(i * 84, (i + 1) * 84)] as const);
  it.each(decks)(
    'keeps legend part %d inside its box, clear of the plot',
    { timeout: 900_000 },
    (_, all) => {
      // Some frames hold more categories than a slide can name; only the drawing
      // of their legends is measured here.
      const result = exportDeckPptx(
        {
          kind: 'deck',
          version: 1,
          meta: { title: 'Legends', lang: 'vi' },
          slides: all.map(({ chart, frame }, i) => ({
            id: `s${i}`,
            layout: 'blank',
            objects: [{ id: `c${i}`, type: 'chart', frame, ...chart }],
          })),
        },
        { allowOverflow: true },
      );
      expect(result.ok, JSON.stringify(result.diagnostics.slice(0, 3))).toBe(true);
      const parts = entries(result.bytes as Uint8Array);
      const dir = mkdtempSync(join(tmpdir(), 'pptx-legend-'));
      try {
        const shown = render(dir, 'with', result.bytes as Uint8Array);
        const bare = render(dir, 'without', withoutLegends(parts));
        expect([shown.length, bare.length]).toEqual([all.length, all.length]);
        const failed: string[] = [];
        all.forEach(({ where, frame }, i) => {
          const xml = decode(parts.find((p) => p.name === `ppt/charts/chart${i + 1}.xml`)?.data);
          // A moved label has a manual layout too, without a mode; skip those.
          const layouts = xml
            .split('<c:manualLayout>')
            .slice(1)
            .filter((layout) => layout.includes('<c:xMode'));
          const plot = box(layouts[0] as string, frame);
          const slide = decode(parts.find((p) => p.name === `ppt/slides/slide${i + 1}.xml`)?.data);
          const shapes = drawnBoxes(slide);
          expect(layouts, where).toHaveLength(shapes.length > 0 ? 1 : 2);
          const legend =
            shapes.length === 0
              ? box(layouts[1] as string, frame)
              : {
                  l: Math.min(...shapes.map((s) => s.l)),
                  t: Math.min(...shapes.map((s) => s.t)),
                  r: Math.max(...shapes.map((s) => s.r)),
                  b: Math.max(...shapes.map((s) => s.b)),
                };
          const apart =
            legend.r <= plot.l || legend.l >= plot.r || legend.b <= plot.t || legend.t >= plot.b;
          const one = pixels(shown[i] as string);
          const two = pixels(bare[i] as string);
          let drawn = 0;
          let outside = 0;
          for (let p = 0; p < one.data.length; p += 3) {
            const same = [0, 1, 2].every(
              (c) => Math.abs((one.data[p + c] ?? 0) - (two.data[p + c] ?? 0)) < 8,
            );
            if (same) continue;
            drawn += 1;
            const x = ((p / 3) % one.width) * 2;
            const y = Math.floor(p / 3 / one.width) * 2;
            // Two units is one pixel of softened edge.
            if (x < legend.l - 4 || x > legend.r + 2 || y < legend.t - 4 || y > legend.b + 2) {
              outside += 1;
            }
          }
          // An application drops entries that do not fit, so each must be read back.
          const text = squash(
            execFileSync(
              'pdftotext',
              ['-f', `${i + 1}`, '-l', `${i + 1}`, join(dir, 'with.pdf'), '-'],
              {
                encoding: 'utf8',
              },
            ),
          );
          const listed = shapes.length > 0 ? drawnLines(slide) : legendNames(xml);
          const lost = listed.filter((name) => !text.includes(squash(name)));
          const readable = plot.b - plot.t >= (frame.h - 56) * 0.45;
          if (!apart || drawn === 0 || outside > 0 || !readable || lost.length > 0) {
            failed.push(
              `${where}: apart ${apart} drawn ${drawn} outside ${outside} plot ${Math.round(plot.b - plot.t)} lost ${lost.join('; ')}`,
            );
          }
        });
        expect(failed).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
