import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { deckOmissions, omissionLines, staleSlideFiles } from '../../src/cli-deck-export.js';
import {
  captureDeckPdf,
  captureDeckPng,
  type DeckCapture,
  type DeckPage,
  pdfPageCount,
  slideFile,
  withoutPrintDates,
} from '../../src/export/deck-export.js';
import { stableDeckPdf } from '../../src/export/deck-pdf.js';
import { isOneColour, readPngTile } from '../../src/export/png-stitch.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'deck-export-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A 3 x 2 RGB PNG from its filtered rows; the chunk checksums are not read back. */
function png(rows: number[][]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(3, 0);
  header.writeUInt32BE(rows.length, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from(rows.flat()))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Sub filter on the first row, then Up: every pixel is the same grey.
const BLANK = png([
  [1, 9, 9, 9, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 0, 0, 0, 0, 0, 0, 0],
]);
const DRAWN = png([
  [0, 9, 9, 9, 9, 9, 9, 9, 9, 9],
  [0, 9, 9, 9, 9, 9, 9, 9, 9, 8],
]);

interface Fake {
  shots?: Buffer[];
  fonts?: string[];
  images?: number;
  box?: number[];
  split?: string[];
  pdf?: string;
  slides?: number;
  hang?: boolean;
}

/** A page that answers the three questions a deck capture asks, in their order. */
function fakePage(fake: Fake): DeckPage {
  let shot = 0;
  return {
    evaluate: (async (fn: () => unknown, arg?: unknown) => {
      if (fake.hang) return new Promise(() => undefined);
      if (arg !== undefined) return fake.box ?? [0, 0, 1280, 720];
      if (String(fn).includes('ak-obj')) {
        if (String(fn).includes('getComputedStyle')) return fake.split ?? [];
      }
      return {
        player: true,
        slides: Array.from({ length: fake.slides ?? 2 }, (_, i) => ({ id: `s${i}`, objects: 1 })),
        brokenFonts: fake.fonts ?? [],
        brokenImages: fake.images ?? 0,
        stills: 0,
      };
    }) as DeckPage['evaluate'],
    emulateMedia: async () => {},
    screenshot: async () => fake.shots?.[shot++] ?? DRAWN,
    pdf: async () => Buffer.from(fake.pdf ?? ''),
  };
}

const capture = (name = 'talk.png', ms = 5_000): DeckCapture => ({
  out: join(dir, name),
  remaining: () => ms,
  check: () => {},
  progress: { slides: 0, captured: 0 },
});

describe('a deck as one PNG per slide', () => {
  it('numbers the files after --out', () => {
    expect(slideFile('a/talk.png', 1)).toBe('a/talk-001.png');
    expect(slideFile('a/talk', 100)).toBe('a/talk-100.png');
  });

  it('knows a frame with nothing on it from a drawn one', () => {
    expect(isOneColour(readPngTile(BLANK))).toBe(true);
    expect(isOneColour(readPngTile(DRAWN))).toBe(false);
  });

  it('writes every slide', async () => {
    const taken = await captureDeckPng(fakePage({}), capture());
    expect(taken.slides).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(['talk-001.png', 'talk-002.png']);
    expect(readFileSync(taken.files[1] as string).equals(DRAWN)).toBe(true);
  });

  it.each([
    ['a blank frame', { shots: [DRAWN, BLANK] }, /slide 2 \(s1\).*blank/u],
    ['a font that failed', { fonts: ['Geist 400'] }, /Geist 400/u],
    ['a missing picture', { images: 1 }, /1 picture\(s\) did not load/u],
    ['a split slide', { box: [0, 0, 1280, 900] }, /not on the whole stage/u],
  ] as const)('writes nothing for %s', async (_name, fake, message) => {
    writeFileSync(join(dir, 'talk-001.png'), 'before');
    await expect(captureDeckPng(fakePage(fake as Fake), capture())).rejects.toThrow(message);
    expect(readdirSync(dir)).toEqual(['talk-001.png']);
    expect(readFileSync(join(dir, 'talk-001.png'), 'utf8')).toBe('before');
  });

  it('times out on a player that never becomes ready', async () => {
    await expect(captureDeckPng(fakePage({ hang: true }), capture('t.png', 20))).rejects.toThrow(
      'timeout',
    );
    expect(readdirSync(dir)).toEqual([]);
  });
});

function PAGES(count: number, title = 'Test') {
  return classicPdf([
    `<</Title (${title})\n/CreationDate (D:20261224101112+00'00')>>`,
    '<</Type /Pages>>',
    ...Array.from({ length: count }, () => '<</Type /Page\n>>'),
  ]);
}

function classicPdf(objects: string[]) {
  let pdf = '%PDF-1.4\n';
  const rows = objects.map((text, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${text}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return `${pdf}xref\n0 ${rows.length + 1}\n0000000000 65535 f \n${rows.join('')}trailer\n<</Info 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

describe('a deck as a PDF', () => {
  it('counts pages and gives the print dates a fixed value of the same length', () => {
    const pdf = Buffer.from(PAGES(3));
    expect(pdfPageCount(pdf)).toBe(3);
    const fixed = withoutPrintDates(pdf);
    expect(fixed).toHaveLength(pdf.length);
    expect(fixed.toString()).toContain("/CreationDate (D:19700101000000+00'00')");
  });

  it('changes only the table IDs, references and real print dates, with the same object offsets', () => {
    const literal = String.raw`literal \) (node00000433) /ID (node00000433) /Headers [(node00000434)] /CreationDate (D:20261224101112)`;
    const stream = `stream\n${literal}\0\n/ModDate (D:20261224101112)\nendstream`;
    const tagged = (first: string, second: string, stamp: string, ref = 4) =>
      Buffer.from(
        classicPdf([
          `<</Title (${literal})\n/CreationDate (D:${stamp})\n/ModDate (D:${stamp})>>`,
          '<</Type /StructTreeRoot\n/K 3 0 R\n/IDTree 6 0 R>>',
          `<</Type /StructElem\n/S /TH\n/Alt (${literal})\n/ID (${first})>>`,
          `<</Type /StructElem\n/S /TH\n/ID (${second})>>`,
          `<</Type /StructElem\n/S /TD\n/A [<</O /Table\n/Headers [(${second}) (${first})]>>]>>`,
          '<</Kids [7 0 R]>>',
          `<</Limits [(${first}) (${second})]\n/Names [(${first}) 3 0 R (${second}) ${ref} 0 R]>>`,
          `<</Length ${stream.length}>>\n${stream}`,
          '<</Type /Page\n>>',
        ]),
      );
    const raw = tagged('node00000433', 'node00000434', '20261224101112');
    const fixed = stableDeckPdf(raw);
    expect(fixed.equals(tagged('node00000001', 'node00000002', '19700101000000'))).toBe(true);
    expect(pdfPageCount(fixed)).toBe(1);
    expect(fixed).toHaveLength(raw.length);
    expect(stableDeckPdf(fixed).equals(fixed)).toBe(true);
    // An inconsistent ID tree cannot be updated in part.
    const broken = tagged('node00000433', 'node00000434', '19700101000000', 3);
    expect(stableDeckPdf(broken).equals(broken)).toBe(true);
  });

  it('renumbers headers seen backwards and reorders name pairs of different widths', () => {
    const tagged = (first: string, second: string, names: string) =>
      Buffer.from(
        classicPdf([
          '<</Title (Test)>>',
          '<</Type /StructTreeRoot\n/K 3 0 R\n/IDTree 5 0 R>>',
          `<</Type /StructElem\n/S /TH\n/ID (${first})>>`,
          `<</Type /StructElem\n/S /TD\n/A [<</O /Table\n/Headers [(${second}) (${first})]>>]>>`,
          '<</Kids [6 0 R]>>',
          `<</Limits [(node00000001) (node00000002)]\n/Names [${names}]>>`,
          '<</Type /Page\n>>',
          '<</Type /Page\n>>',
          '<</Type /Page\n>>',
          `<</Type /StructElem\n/S /TH\n/ID (${second})>>`,
        ]),
      );
    const reverse = tagged(
      'node00000002',
      'node00000001',
      '(node00000001) 10 0 R (node00000002) 3 0 R',
    );
    const expected = tagged(
      'node00000001',
      'node00000002',
      '(node00000001) 3 0 R (node00000002) 10 0 R',
    );
    expect(stableDeckPdf(reverse).equals(expected)).toBe(true);
  });

  it('counts page objects only, not the words in a title', () => {
    const titled = Buffer.from(PAGES(1, 'How a /Type /Page works: 1 0 obj <</Type /Page'));
    expect(pdfPageCount(titled)).toBe(1);
  });

  it('refuses a page count that is not the slide count', async () => {
    await expect(captureDeckPdf(fakePage({ pdf: PAGES(3) }), capture('t.pdf'))).rejects.toThrow(
      '3 page(s) for 2 slide(s)',
    );
  });

  it('refuses a slide that would not print whole', async () => {
    await expect(
      captureDeckPdf(fakePage({ split: ['s1'], pdf: PAGES(2) }), capture('t.pdf')),
    ).rejects.toThrow('slide(s) s1');
  });
});

const DECK = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Left out' },
  slides: [
    {
      layout: 'agenda',
      notes: 'private',
      objects: [
        { type: 'text', slot: 'title', text: 'Shown' },
        { type: 'text', slot: 'body', step: 1, text: 'Later' },
        { type: 'text', hidden: true, text: 'Kept back' },
      ],
    },
    {
      layout: 'agenda',
      hidden: true,
      objects: [{ type: 'text', slot: 'title', text: 'Appendix' }],
    },
  ],
};

describe('what a deck export leaves out', () => {
  it('is counted and said', () => {
    const omitted = deckOmissions(JSON.stringify(DECK));
    expect(omitted).toEqual({ hiddenSlides: 1, hiddenObjects: 1, notes: 1, revealSteps: 1 });
    expect(omissionLines(omitted, 2)).toHaveLength(5);
  });

  it('includes slide files of a longer export, which stay', () => {
    for (const name of ['talk-002.png', 'talk-003.png', 'talk-final.png']) {
      writeFileSync(join(dir, name), '');
    }
    expect(staleSlideFiles(join(dir, 'talk.png'), 2)).toEqual([join(dir, 'talk-003.png')]);
    expect(existsSync(join(dir, 'talk-003.png'))).toBe(true);
  });
});

describe('export options that mean nothing to a deck', () => {
  it.each([
    [['--format', 'pdf', '--width', '900'], /--width has no effect on a deck/u],
    [['--format', 'pdf', '--scale', '2'], /--scale has no effect on a deck/u],
    [['--format', 'png', '--editable'], /--editable has no effect on a deck/u],
    [['--format', 'png', '--out', '/dev/null'], /a pipe or a device/u],
    [['--format', 'png', '--out', '-'], /not standard output, a pipe or a device/u],
  ])('%j is refused', async (args, message) => {
    if (process.platform === 'win32' && args.includes('/dev/null')) return;
    const file = join(dir, 'd.json');
    writeFileSync(file, JSON.stringify(DECK));
    let said = '';
    const io = {
      stdout: (text: string) => {
        said += text;
      },
      stderr: (text: string) => {
        said += text;
      },
    };
    const out = args.includes('--out') ? [] : ['--out', join(dir, 'x.out')];
    expect(await run(['export', file, ...args, ...out], io)).toBe(2);
    expect(said).toMatch(message);
  });
});
