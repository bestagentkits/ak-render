import { spawn } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { run } from '../../src/cli.js';
import { LAYOUT_NAMES } from '../../src/deck/layouts.js';
import { externalTarget } from '../../src/deck/pptx/export.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';
import { capturePng } from '../../src/export/page-export.js';

const chunk = (type: string, data: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
};

function png(extra: Buffer[], pixels = 'pixels'): Buffer {
  const header = Buffer.from('00000190000000c80802000000', 'hex');
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...extra,
    chunk('IDAT', Buffer.from(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** A real, decodable RGBA picture of the given size, for the stitcher. */
function rgbaPng(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6], 8);
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc((width * 4 + 1) * height))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const FIXTURE = readFileSync('fixtures/decks/pptx-handoff.yaml', 'utf8');

/** Read the stored (uncompressed) entries of a ZIP, in archive order. */
function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Map<string, Uint8Array>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    expect(view.getUint16(at + 8, true)).toBe(0);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLength));
    out.set(name, bytes.subarray(at + 30 + nameLength, at + 30 + nameLength + size));
    at += 30 + nameLength + size;
  }
  return out;
}

const text = (parts: Map<string, Uint8Array>, name: string): string => {
  const part = parts.get(name);
  expect(part, name).toBeDefined();
  return new TextDecoder().decode(part);
};

/** Every start tag closes, in order. */
function assertBalanced(xml: string, name: string): void {
  const stack: string[] = [];
  for (const [, close, tag, , selfClosed] of xml.matchAll(
    /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/gu,
  )) {
    if (selfClosed === '/') continue;
    if (close === '/') expect(stack.pop(), name).toBe(tag);
    else stack.push(tag as string);
  }
  expect(stack, name).toEqual([]);
}

function exported(input: unknown = FIXTURE, options = {}) {
  const result = exportDeckPptx(input, options);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return { ...result, parts: unzip(result.bytes as Uint8Array) };
}

/** Each relationship resolves and each part has a content type. */
function assertPackage(parts: Map<string, Uint8Array>): void {
  const types = text(parts, '[Content_Types].xml');
  for (const name of parts.keys()) {
    if (name.endsWith('.xml') || name.endsWith('.rels')) assertBalanced(text(parts, name), name);
    const covered =
      types.includes(`PartName="/${name}"`) ||
      types.includes(`Extension="${name.split('.').pop()}"`);
    expect(covered, name).toBe(true);
    if (!name.endsWith('.rels')) continue;
    const base = name.replace(/_rels\/[^/]*\.rels$/u, '');
    for (const [, target, mode] of text(parts, name).matchAll(
      /Target="([^"]+)"( TargetMode="External")?/gu,
    )) {
      if (mode !== undefined) continue;
      const path = new URL(target as string, `http://p/${base}`).pathname.slice(1);
      expect(parts.has(path), `${name} -> ${target}`).toBe(true);
    }
  }
  for (const [, part] of types.matchAll(/PartName="\/([^"]+)"/gu)) {
    expect(parts.has(part as string), part).toBe(true);
  }
}

const deck = (objects: unknown[], extra: Record<string, unknown> = {}) => ({
  kind: 'deck',
  version: 1,
  meta: { title: 'T' },
  slides: [{ id: 's', layout: 'blank', objects, ...extra }],
});
const frame = { x: 10, y: 10, w: 300, h: 200 };
const chart = { type: 'chart', chart: 'column', categories: ['a'], frame };

describe('pptx package', () => {
  it('is well formed, fully related and typed', () => {
    const { parts } = exported(FIXTURE, { notes: true, includeHidden: true });
    assertPackage(parts);
    expect([...parts.keys()][0]).toBe('[Content_Types].xml');
    expect(text(parts, 'ppt/presentation.xml')).toContain('cx="12192000" cy="6858000"');
  });

  it('writes identical bytes twice, with fixed timestamps', () => {
    const first = exported();
    expect(first.bytes).toEqual(exported().bytes);
    expect(text(first.parts, 'docProps/core.xml')).toContain('1980-01-01T00:00:00Z');
    expect(exported(parse(FIXTURE)).bytes).toEqual(first.bytes);
  });

  it('keeps text as runs with Vietnamese, marks and links', () => {
    const { parts } = exported();
    const cover = text(parts, 'ppt/slides/slide1.xml');
    expect(cover).toContain('<a:t>Chiến lược tăng trưởng');
    expect(cover).toContain('<p:ph type="title"/>');
    expect(cover).toContain('action="ppaction://hlinksldjump"');
    expect(text(parts, 'ppt/slides/_rels/slide1.xml.rels')).toContain(
      'Target="https://example.com/report" TargetMode="External"',
    );
    const story = text(parts, 'ppt/slides/slide2.xml');
    expect(story).toContain('b="1"');
    expect(story).toContain('lvl="1"');
    expect(story).toContain('descr="Abstract harbour tiles"');
    expect(story).toContain('<a:srcRect');
    expect(parts.has('ppt/media/image1.png')).toBe(true);
  });

  it('uses theme colors and fonts', () => {
    const { parts } = exported();
    expect(text(parts, 'ppt/theme/theme1.xml')).toContain('<a:latin typeface="Fraunces"/>');
    const slide = text(parts, 'ppt/slides/slide5.xml');
    expect(slide).toContain('<a:schemeClr val="accent1"/>');
    expect(slide).toContain('typeface="+mj-lt"');
    expect(slide).toContain('<a:tbl>');
    expect(slide).toContain('prst="ellipse"');
    expect(slide).toContain('rot="900000"');
    expect(slide).toContain('<a:tailEnd type="triangle"');
  });

  it('keeps text readable on a strong background', () => {
    const { parts } = exported(
      deck([{ type: 'text', text: 'x', frame }], { background: 'accent' }),
    );
    const slide = text(parts, 'ppt/slides/slide1.xml');
    expect(slide).toContain('<p:bg><p:bgPr><a:solidFill><a:schemeClr val="accent1"/>');
    expect(slide).not.toContain('val="dk1"');
  });

  it('keeps shape labels readable on a strong background', () => {
    const shape = (id: string, fill: string) => ({
      id,
      type: 'shape',
      shape: 'rect',
      fill,
      text: 'label',
      frame,
    });
    const { parts } = exported(
      deck([shape('a', 'accent'), shape('panel', 'surface')], { background: 'accent' }),
    );
    const [, accent = '', surface = ''] = text(parts, 'ppt/slides/slide1.xml').split('<p:sp>');
    // The accent fill flips to the contrast colour, so its label takes the accent.
    expect(accent).not.toContain('<a:solidFill><a:schemeClr val="accent1"/></a:solidFill><a:ln>');
    expect(accent).toContain('val="accent1"');
    expect(surface).toContain('val="dk1"');
  });

  it('writes native charts whose caches match an embedded workbook', () => {
    const { parts } = exported();
    const column = text(parts, 'ppt/charts/chart1.xml');
    expect(column).toContain('<c:barDir val="col"/>');
    expect(column).toContain('<c:f>Sheet1!$C$2:$C$5</c:f>');
    expect(column).toContain('<c:externalData r:id="rId1">');
    const kinds = [2, 3, 4, 5, 6].map((n) => text(parts, `ppt/charts/chart${n}.xml`));
    expect(kinds[0]).toContain('<c:barDir val="bar"/>');
    expect(kinds[1]).toContain('<c:lineChart>');
    expect(kinds[2]).toContain('<c:pieChart>');
    expect(kinds[3]).toContain('<c:holeSize val="64"/>');
    expect(kinds[4]).toContain('<c:areaChart>');
    const book = unzip(parts.get('ppt/embeddings/workbook1.xlsx') as Uint8Array);
    assertPackage(book);
    const sheet = text(book, 'xl/worksheets/sheet1.xml');
    expect(sheet).toContain('>Việt Nam</t>');
    expect(sheet).toContain('<c r="C5"><v>19</v></c>');
  });

  const everything = (parts: Map<string, Uint8Array>): string =>
    [...parts.values()].map((p) => new TextDecoder('latin1').decode(p)).join();

  // A visible picture, and private content of every kind, each with its own marker.
  const asset = (pixels: string) => ({
    type: 'image/png',
    data: png([], pixels).toString('base64'),
  });
  const PRIVATE = {
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    assets: { shown: asset('shown-pixels'), secret: asset('secret-pixels') },
    slides: [
      {
        id: 'open',
        layout: 'blank',
        notes: 'private-note',
        objects: [
          { id: 'pic', type: 'image', src: 'asset:shown', frame },
          { id: 'link', type: 'text', text: [{ text: 'go', href: '#draft' }], frame },
        ],
      },
      {
        id: 'draft',
        layout: 'blank',
        hidden: true,
        objects: [
          { id: 'draft-pic', type: 'image', src: 'asset:secret', frame },
          { ...chart, id: 'draft-chart', series: [{ name: 'private-source', values: [1] }] },
        ],
      },
    ],
  };

  it('writes only the audience copy unless more is asked for', () => {
    const { parts, report } = exported(PRIVATE);
    const all = everything(parts);
    expect(all).toContain('shown-pixels');
    for (const marker of ['secret-pixels', 'private-note', 'private-source', 'draft']) {
      expect(all).not.toContain(marker);
    }
    expect([...parts.keys()].filter((p) => p.startsWith('ppt/media/'))).toHaveLength(1);
    expect(report?.deck.map((n) => n.code)).toContain('hidden-slides-omitted');
    expect(report?.slides).toHaveLength(1);
    assertPackage(parts);
  });

  it('carries hidden slides, still hidden, and notes only on request', () => {
    const hidden = exported(PRIVATE, { includeHidden: true });
    expect(text(hidden.parts, 'ppt/slides/slide2.xml')).toContain('show="0"');
    expect(everything(hidden.parts)).toContain('secret-pixels');
    expect(everything(hidden.parts)).not.toContain('private-note');
    const notes = exported(PRIVATE, { notes: true });
    expect(text(notes.parts, 'ppt/notesSlides/notesSlide1.xml')).toContain('private-note');
    expect(everything(notes.parts)).not.toContain('secret-pixels');
  });

  it('omits hidden objects and the pictures only they use', () => {
    const { parts, report } = exported(
      deck([{ id: 'secret', type: 'text', text: 'private line', hidden: true, frame }]),
    );
    expect(text(parts, 'ppt/slides/slide1.xml')).not.toContain('private line');
    expect(report?.deck.map((n) => n.code)).toContain('hidden-objects-omitted');
  });

  it('escapes hostile text', () => {
    const { parts } = exported(deck([{ id: 't', type: 'text', text: '<a>&"\u0007 x', frame }]));
    expect(text(parts, 'ppt/slides/slide1.xml')).toContain('&lt;a&gt;&amp;&quot; x');
  });

  it('writes no file for a deck with an unsafe link', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd']) {
      const result = exportDeckPptx(
        deck([{ id: 't', type: 'text', text: [{ text: 'go', href }], frame }]),
      );
      expect(result.ok, href).toBe(false);
      expect(result.bytes).toBeUndefined();
    }
  });

  it('keeps the text of a link it cannot write and says so', () => {
    const { parts, report } = exported(
      deck([{ id: 't', type: 'text', text: [{ text: 'go', href: '#nowhere' }], frame }]),
    );
    expect(text(parts, 'ppt/slides/slide1.xml')).toContain('>go<');
    expect(text(parts, 'ppt/slides/_rels/slide1.xml.rels')).not.toContain('nowhere');
    expect(report?.slides[0]?.objects[0]?.loss).toBe('minor');
  });

  it('writes only web and mail hyperlink targets', () => {
    for (const href of [
      'javascript:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      'ftp://h',
    ]) {
      expect(externalTarget(href), href).toBeUndefined();
    }
    expect(externalTarget('https://example.com/a b')).toBe('https://example.com/a%20b');
    expect(externalTarget('mailto:a@example.com')).toBe('mailto:a@example.com');
  });
});

describe('pptx compatibility report', () => {
  it('lists every visible object by slide and id with a reason', () => {
    const { report } = exported();
    const objects = report?.slides.flatMap((s) => s.objects) ?? [];
    expect(objects.every((o) => o.reason.length > 0)).toBe(true);
    expect(objects.find((o) => o.id === 'story-photo')?.status).toBe('bitmap');
    expect(objects.find((o) => o.id === 'numbers-chart')?.status).toBe('editable');
    expect(objects.find((o) => o.id === 'plan-step-1')?.reason).toContain('reveal step 1');
    expect(report?.deck.map((n) => n.code)).toContain('font-substitution');
  });

  it('refuses a critical loss unless a fallback is allowed', () => {
    const input = deck([
      {
        id: 'flow',
        type: 'block',
        block: {
          type: 'diagram-panel',
          spec: {
            meta: { title: 'Flow' },
            components: [
              { id: 'a', label: 'A' },
              { id: 'b', label: 'B' },
            ],
            connections: [{ from: 'a', to: 'b' }],
          },
        },
        alt: 'A to B',
        frame,
      },
    ]);
    const refused = exportDeckPptx(input);
    expect(refused.ok).toBe(false);
    expect(refused.bytes).toBeUndefined();
    expect(refused.report?.slides[0]?.objects[0]).toMatchObject({
      id: 'flow',
      status: 'unsupported',
      loss: 'critical',
    });
    const allowed = exported(input, { allowFallback: true });
    expect(allowed.report?.slides[0]?.objects[0]?.fallback).toBe('placeholder');
    expect(text(allowed.parts, 'ppt/slides/slide1.xml')).toContain(
      'diagram-panel block not exported',
    );
    expect(exportDeckPptx(input, { allowFallback: true, strict: true }).ok).toBe(false);
  });

  it('treats a rotated chart as critical', () => {
    const series = [{ name: 's', values: [1] }];
    const object = { ...chart, frame: { ...frame, rotation: 10 }, series };
    expect(exportDeckPptx(deck([object])).ok).toBe(false);
    expect(exportDeckPptx(deck([object]), { allowFallback: true }).ok).toBe(true);
  });

  it('fails strict mode when content is lost and passes a clean deck', () => {
    const clean = deck([{ type: 'text', text: 'ok', frame }]);
    expect(exportDeckPptx(clean, { strict: true }).ok).toBe(true);
    const link = deck([{ type: 'text', text: [{ text: 'ok', href: './a.html' }], frame }]);
    expect(exportDeckPptx(link, { strict: true }).ok).toBe(false);
  });

  it('returns diagnostics, not a report, for an invalid deck', () => {
    const result = exportDeckPptx({ kind: 'deck' });
    expect(result.ok).toBe(false);
    expect(result.report).toBeUndefined();
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });
});

describe('ak-render export --format pptx', () => {
  const call = async (args: string[]) => {
    let stdout = '';
    const code = await run(args, {
      stdout: (t) => {
        stdout += t;
      },
      stderr: () => {},
    });
    return { code, stdout };
  };

  it('writes the file and a JSON report', async () => {
    const { mkdtempSync, rmSync, statSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(`${tmpdir()}/ak-pptx-`);
    const out = `${dir}/deck.pptx`;
    const fixture = 'fixtures/decks/pptx-handoff.yaml';
    const ok = await call(['export', fixture, '--format', 'pptx', '--out', out, '--json']);
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout)).toMatchObject({ ok: true, bytes: statSync(out).size });
    const strict = await call([
      'export',
      fixture,
      '--format',
      'pptx',
      '--out',
      out,
      '--strict',
      '--json',
    ]);
    expect(strict.code).toBe(1);
    expect(JSON.parse(strict.stdout)).toMatchObject({ ok: false, code: 'export-loss' });
    rmSync(dir, { recursive: true, force: true });
  });
});

const segment = (marker: number, payload: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
};

/** A TIFF block holding only the orientation tag, then a marker for the rest. */
const tiff = (orientation: number): Buffer => {
  const block = Buffer.from('4d4d002a000000080001011200030000000100000000' + '00000000', 'hex');
  block.writeUInt16BE(orientation, 18);
  return Buffer.concat([block, Buffer.from('private-gps')]);
};

/** A 400 x 200 JPEG carrying every kind of metadata, with an ICC profile. */
function jpeg(orientation: number): Buffer {
  const frameHeader = Buffer.from('0800c8019001012200', 'hex');
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0'), tiff(orientation)])),
    segment(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0private-xmp')),
    segment(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01keep-icc')),
    segment(0xed, Buffer.from('private-iptc')),
    segment(0xfe, Buffer.from('private-comment')),
    segment(0xc0, frameHeader),
    segment(0xda, Buffer.from('010100003f00', 'hex')),
    Buffer.from([0x12, 0xff, 0x00, 0x34]),
    Buffer.from([0xff, 0xd9]),
    Buffer.from('private-trailer'),
  ]);
}

const picture = (type: string, data: Buffer, object: Record<string, unknown> = {}) => ({
  ...deck([{ id: 'pic', type: 'image', src: 'asset:p', frame, ...object }]),
  assets: { p: { type, data: data.toString('base64') } },
});

const bytesOf = (parts: Map<string, Uint8Array>): string =>
  [...parts.values()].map((p) => Buffer.from(p).toString('latin1')).join();

const slideOne = (parts: Map<string, Uint8Array>) => text(parts, 'ppt/slides/slide1.xml');
const xfrm = (x: number, y: number, w: number, h: number) =>
  `<a:off x="${x * 9525}" y="${y * 9525}"/><a:ext cx="${w * 9525}" cy="${h * 9525}"/>`;

describe('pptx picture orientation and metadata', () => {
  const contain = { fit: 'contain' };
  it.each([
    [1, '', xfrm(10, 35, 300, 150)],
    [2, ' flipH="1"', xfrm(10, 35, 300, 150)],
    [3, ' rot="10800000"', xfrm(10, 35, 300, 150)],
    [4, ' flipV="1"', xfrm(10, 35, 300, 150)],
    [5, ' rot="16200000" flipH="1"', xfrm(60, 60, 200, 100)],
    [6, ' rot="5400000"', xfrm(60, 60, 200, 100)],
    [7, ' rot="5400000" flipH="1"', xfrm(60, 60, 200, 100)],
    [8, ' rot="16200000"', xfrm(60, 60, 200, 100)],
  ])('shows EXIF orientation %i upright', (orientation, turn, box) => {
    const { parts } = exported(picture('image/jpeg', jpeg(orientation), contain), {
      strict: false,
    });
    expect(slideOne(parts)).toContain(`<a:xfrm${turn}>${box}`);
  });

  it('crops a turned picture along its stored sides and adds the object rotation', () => {
    const { parts } = exported(
      picture('image/jpeg', jpeg(6), { frame: { ...frame, rotation: 90 } }),
    );
    expect(slideOne(parts)).toContain('<a:srcRect l="33333" t="0" r="33333" b="0"/>');
    expect(slideOne(parts)).toContain('<a:xfrm rot="10800000">');
  });

  it('honours the orientation of a PNG too', () => {
    const data = png([chunk('eXIf', tiff(6))]);
    const { parts } = exported(picture('image/png', data, contain));
    expect(slideOne(parts)).toContain('<a:xfrm rot="5400000">');
  });

  it('strips camera, location and comment metadata and keeps the colour profile', () => {
    const { parts } = exported(picture('image/jpeg', jpeg(6)));
    const media = bytesOf(parts);
    expect(media).toContain('keep-icc');
    expect(media).not.toContain('private-');
    const other = png([
      chunk('iCCP', Buffer.from('keep-icc')),
      chunk('tEXt', Buffer.from('private-text')),
      chunk('iTXt', Buffer.from('private-xmp')),
      chunk('eXIf', tiff(1)),
    ]);
    const cleaned = bytesOf(exported(picture('image/png', other)).parts);
    expect(cleaned).toContain('keep-icc');
    expect(cleaned).not.toContain('private-');
    const gif = Buffer.concat([
      Buffer.from('GIF89a'),
      Buffer.from('02000200000000', 'hex'),
      Buffer.from('21fe0f', 'hex'),
      Buffer.from('private-comment'),
      Buffer.from('002c00000000020002000002024401003b', 'hex'),
      Buffer.from('private-trailer'),
    ]);
    expect(bytesOf(exported(picture('image/gif', gif)).parts)).not.toContain('private-');
  });

  it('leaves the author out unless asked for', () => {
    const input = { ...deck([]), meta: { title: 'T', author: 'private-author' } };
    const plain = exported(input);
    expect(bytesOf(plain.parts)).not.toContain('private-author');
    expect(plain.report?.deck.map((n) => n.code)).toContain('author-omitted');
    expect(bytesOf(exported(input, { includeAuthor: true }).parts)).toContain('private-author');
  });
});

describe('pptx losses that must not be silent', () => {
  const words = (value: unknown) => deck([{ id: 't', type: 'text', text: value, frame }]);

  it('passes strict when authored content is lossless, whatever the layout', () => {
    for (const layout of LAYOUT_NAMES) {
      const slide = layout === 'blank' ? { layout, objects: [] } : { layout };
      const result = exportDeckPptx({ ...words('x'), slides: [slide] }, { strict: true });
      expect(result.ok, `${layout} ${JSON.stringify(result.report?.deck)}`).toBe(true);
    }
    // The handoff fixture, without the motion it asks for.
    const fixture = parse(FIXTURE) as {
      slides: { duration?: number; objects: { step?: number }[] }[];
    };
    for (const slide of fixture.slides) {
      delete slide.duration;
      for (const object of slide.objects) delete object.step;
    }
    const whole = exportDeckPptx(fixture, { strict: true, includeHidden: true });
    expect(whole.ok, JSON.stringify(whole.report)).toBe(true);
  });

  it('fails strict on missing glyphs', () => {
    const glyph = exportDeckPptx(words('\u{1F680}'), { strict: true });
    expect(glyph.report?.deck.map((n) => n.code)).toContain('missing-glyph');
    expect(glyph.ok).toBe(false);
  });

  it.each(['accent', 'muted', 'text'])('lays no wash over a slide filled with %s', (background) => {
    const slides = [
      { layout: 'section', background },
      {
        layout: 'roadmap',
        background,
        objects: ['a', 'b'].map((id) => ({ id, type: 'text', slot: 'phases', text: id })),
      },
    ];
    const { parts } = exported({ ...words('x'), slides }, { allowOverflow: true });
    for (const slide of ['slide1', 'slide2']) {
      expect(text(parts, `ppt/slides/${slide}.xml`)).not.toContain('<a:gradFill');
    }
  });

  it('draws layout decoration as shapes behind the content', () => {
    const slides = [
      {
        layout: 'title-content',
        objects: [{ id: 'h', type: 'text', slot: 'title', text: 'Head' }],
      },
      { layout: 'section' },
      {
        layout: 'process',
        objects: ['a', 'b'].map((id) => ({ id, type: 'text', slot: 'steps', text: id })),
      },
      { layout: 'closing' },
    ];
    const { parts, report } = exported({ ...words('x'), slides }, { strict: true });
    const first = text(parts, 'ppt/slides/slide1.xml');
    for (const name of ['rule', 'footer', 'page number']) {
      expect(first).toMatch(new RegExp(`name="Decoration \\d+ ${name}"`));
    }
    expect(first).toContain('type="slidenum"');
    expect(first.indexOf('Decoration')).toBeLessThan(first.indexOf('>Head<'));
    expect(first).toContain('adec:decorative');
    expect(text(parts, 'ppt/slides/slide2.xml')).toContain('<a:gradFill');
    const process = text(parts, 'ppt/slides/slide3.xml');
    expect(process.match(/name="Decoration \d+ step"/g)).toHaveLength(2);
    expect(process.match(/name="Decoration \d+ connector"/g)).toHaveLength(1);
    expect(process).toContain(`tIns="${28 * 9525}"`);
    const note = report?.deck.find((n) => n.code === 'layout-decoration');
    expect(note).toMatchObject({ loss: 'none' });
    expect(note?.message).toContain('slide 4');
    expect(note?.message).not.toContain('slide 3');
    assertPackage(parts);
  });

  it('marks right-to-left paragraphs', () => {
    const { parts } = exported(words('\u05e9\u05dc\u05d5\u05dd world'));
    expect(slideOne(parts)).toContain('<a:pPr rtl="1" marL="0" indent="0" algn="r">');
    expect(slideOne(exported(words('hello \u05e9')).parts)).not.toContain('rtl="1"');
  });

  it('encodes mail links and keeps overlong links as text', () => {
    const link = (href: string) => words([{ text: 'go', href }]);
    const mail = exported(link('mailto:a b@c.com'));
    expect(text(mail.parts, 'ppt/slides/_rels/slide1.xml.rels')).toContain('mailto:a%20b@c.com');
    const long = exported(link(`https://example.com/${'a'.repeat(2100)}`));
    expect(slideOne(long.parts)).not.toContain('hlinkClick');
    expect(long.report?.slides[0]?.objects[0]).toMatchObject({ loss: 'minor' });
  });

  it('counts omitted content without naming it', () => {
    const input = {
      ...words('x'),
      slides: [
        {
          id: 'open',
          layout: 'blank',
          objects: [{ id: 'zz-object', type: 'text', text: 'x', hidden: true, frame }],
        },
        {
          id: 'zz-slide',
          layout: 'blank',
          hidden: true,
          objects: [
            { id: 'zz-inner', type: 'text', text: '\u{1F680}', frame },
            { id: 'zz-inner-2', type: 'text', text: 'y', frame },
          ],
        },
      ],
    };
    const { report, diagnostics } = exported(input);
    expect(JSON.stringify([report, diagnostics])).not.toContain('zz-');
    expect(JSON.stringify(report?.deck)).toContain('1 hidden slide(s)');
    expect(JSON.stringify(report?.deck)).toContain('1 hidden object(s)');
  });

  it('refuses a pie with nothing to show, with or without fallbacks', () => {
    for (const values of [[0], [-1]]) {
      const object = { ...chart, chart: 'pie', series: [{ name: 's', values }] };
      const result = exportDeckPptx(deck([object]), { allowFallback: true });
      expect(result.ok).toBe(false);
      expect(result.diagnostics[0]?.details?.rule).toBe('deck/chart-values');
    }
  });

  it('says a page spec is not a deck', () => {
    const { ok, diagnostics } = exportDeckPptx('title: T\nblocks: []\n');
    expect(ok).toBe(false);
    expect(diagnostics[0]?.message).toContain('Page Spec');
  });

  it('states that PowerPoint and Keynote were not verified', () => {
    expect(exported(words('x')).report?.verification).toContain('Not verified in PowerPoint');
  });
});

describe('ak-render export --format pptx safety', () => {
  const capture = () => {
    let err = '';
    let out = '';
    return {
      io: { stdout: (t: string) => (out += t), stderr: (t: string) => (err += t) },
      err: () => err,
      out: () => out,
    };
  };

  it('never replaces its own input, however it is spelled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-'));
    const source = join(dir, 'deck.yaml');
    writeFileSync(source, FIXTURE);
    symlinkSync(source, join(dir, 'soft.pptx'));
    linkSync(source, join(dir, 'hard.pptx'));
    const spellings = [
      source,
      relative(process.cwd(), source),
      join(dir, 'soft.pptx'),
      join(dir, 'hard.pptx'),
    ];
    for (const target of spellings) {
      const c = capture();
      const code = await run(['export', source, '--format', 'pptx', '--out', target], c.io);
      expect(code, target).toBe(2);
      expect(c.err()).toContain('is the input');
      expect(readFileSync(source, 'utf8')).toBe(FIXTURE);
    }
    const c = capture();
    await run(['export', source, '--format', 'pptx', '--out', join(dir, 'new.pptx')], c.io);
    expect(readdirSync(dir).sort()).toEqual(['deck.yaml', 'hard.pptx', 'new.pptx', 'soft.pptx']);
    rmSync(dir, { recursive: true });
  });

  it('never lets another command replace its input either', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ak-out-'));
    const page = join(dir, 'page.yaml');
    const source = 'title: T\nblocks:\n  - type: markdown\n    content: hello\n';
    writeFileSync(page, source);
    symlinkSync(page, join(dir, 'soft'));
    linkSync(page, join(dir, 'hard'));
    const intent = join(dir, 'intent.yaml');
    writeFileSync(intent, source);
    const cases = [
      [page, '--out', page],
      [page, '--out', join(dir, 'soft')],
      [page, '--out', join(dir, 'hard')],
      ['export', page, '--format', 'png', '--out', page],
      ['export', page, '--format', 'pdf', '--out', join(dir, 'hard')],
      ['compose', intent, '--out', intent],
      ['compose', intent, '--spec-out', intent],
      ['publish', page, '--out', page],
      ['publish', page, '--out', join(dir, 'new.html'), '--spec-out', join(dir, 'soft')],
    ];
    for (const args of cases) {
      const c = capture();
      expect(await run(args, c.io), args.join(' ')).toBe(2);
      expect(c.err(), args.join(' ')).toContain('is the input file');
    }
    expect(readFileSync(page, 'utf8')).toBe(source);
    expect(readFileSync(intent, 'utf8')).toBe(source);
    rmSync(dir, { recursive: true });
  });

  it('refuses pptx options anywhere else', async () => {
    for (const flag of [
      '--strict',
      '--include-notes',
      '--include-hidden',
      '--allow-fallback',
      '--include-author',
    ]) {
      // Compile and validate take --strict for a deck, so they read the file first.
      for (const args of [
        ['export', 'x.yaml', '--format', 'png', '--out', 'x.png'],
        ...(flag === '--strict' ? [] : [['validate', 'x.yaml'], ['x.yaml']]),
      ]) {
        const c = capture();
        expect(await run([...args, flag], c.io), `${args} ${flag}`).toBe(2);
        expect(c.err()).toContain(`${flag} only applies to`);
      }
    }
  });

  it('describes the options and the verification status in help', async () => {
    const c = capture();
    await run(['export', '--help'], c.io);
    expect(c.out()).toContain('--include-author');
    expect(c.out()).toContain('not verified in PowerPoint or Keynote');
  });
});

describe('a table column after a column of figures', () => {
  it('starts further in, and no other margin moves', () => {
    const { parts } = exported({
      kind: 'deck',
      version: 1,
      meta: { title: 'T' },
      slides: [
        {
          id: 's',
          layout: 'title-content',
          objects: [
            {
              type: 'table',
              slot: 'body',
              columns: ['Share', 'Month', 'Count'],
              rows: [['18%', 'Tháng 11/2026', 4]],
            },
          ],
        },
      ],
    });
    const margins = [
      ...text(parts, 'ppt/slides/slide1.xml').matchAll(/<a:tcPr marL="(\d+)" marR="(\d+)"/gu),
    ].map(([, left, right]) => [Number(left), Number(right)] as const);
    const plain = margins[0]?.[0] as number;
    expect(margins.map(([left]) => left > plain)).toEqual([false, true, false, false, true, false]);
    expect(new Set(margins.map(([, right]) => right))).toEqual(new Set([plain]));
  });
});

describe('writing over what is already at --out', () => {
  const quiet = { stdout: () => true, stderr: () => true };
  const posix = process.platform !== 'win32';
  const toPptx = async (dir: string, out: string) => {
    const source = join(dir, 'deck.yaml');
    writeFileSync(source, FIXTURE);
    return run(['export', source, '--format', 'pptx', '--out', out], quiet);
  };
  /** A one-band and a stitched capture of a page that renders nothing real. */
  const capture = (out: string, maxPixels: number) =>
    capturePng(
      {
        evaluate: (async () => ({ width: 4, height: 8 })) as never,
        screenshot: async (options) => rgbaPng(4, options.clip?.height ?? 8),
      },
      { out, scale: 1, maxPixels, remaining: () => 10_000 },
    );
  const writers: [string, (dir: string, out: string) => Promise<unknown>][] = [
    ['pptx', toPptx],
    ['one-shot capture', (_, out) => capture(out, 1_000)],
    ['stitched capture', (_, out) => capture(out, 8)],
  ];

  it.each(writers)('%s updates the target of a link and keeps its mode', async (_, write) => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-out-'));
    const target = join(dir, 'target.bin');
    writeFileSync(target, 'old');
    chmodSync(target, 0o600);
    symlinkSync('target.bin', join(dir, 'link.bin'));
    symlinkSync('made.bin', join(dir, 'dangling.bin'));
    await write(dir, join(dir, 'link.bin'));
    await write(dir, join(dir, 'dangling.bin'));
    expect(lstatSync(join(dir, 'link.bin')).isSymbolicLink()).toBe(true);
    expect(readFileSync(target).length).toBeGreaterThan(3);
    expect(lstatSync(join(dir, 'dangling.bin')).isSymbolicLink()).toBe(true);
    expect(statSync(join(dir, 'made.bin')).isFile()).toBe(true);
    if (posix) expect(statSync(target).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir).filter((name) => /\.(tmp|partial)$/u.test(name))).toEqual([]);
    rmSync(dir, { recursive: true });
  });

  it.runIf(posix).each(writers)('%s writes into a FIFO and leaves it one', async (_, write) => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-fifo-'));
    const fifo = join(dir, 'pipe');
    const copy = join(dir, 'copy');
    await new Promise((done) => spawn('mkfifo', [fifo]).on('exit', done));
    const reader = spawn('sh', ['-c', 'exec cat "$1" > "$2"', 'sh', fifo, copy]);
    const finished = new Promise((done) => reader.on('exit', done));
    try {
      await write(dir, fifo);
      expect(statSync(fifo).isFIFO()).toBe(true);
      await finished;
      expect(readFileSync(copy).length).toBeGreaterThan(20);
    } finally {
      reader.kill();
      rmSync(dir, { recursive: true });
    }
  });

  it('refuses a directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-dir-'));
    mkdirSync(join(dir, 'taken'));
    expect(await toPptx(dir, join(dir, 'taken'))).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(['deck.yaml', 'taken']);
    rmSync(dir, { recursive: true });
  });
});

describe('pptx hierarchy like the web deck', () => {
  const cells = (layout: string, slot: string, texts: string[]) => ({
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    slides: [
      {
        layout,
        objects: texts.map((value, i) => ({
          id: `c${i}`,
          type: 'text',
          slot: slot === 'columns' ? (i === 0 ? 'left' : 'right') : slot,
          text: value,
        })),
      },
    ],
  });
  /** Each authored text box: its body properties and the run properties of each paragraph. */
  const boxes = (xml: string) =>
    [...xml.matchAll(/<p:sp>(?:(?!<\/p:sp>).)*?name="c\d".*?<\/p:sp>/gu)].map(([shape]) => ({
      shape,
      body: /<a:bodyPr[^>]*>/u.exec(shape)?.[0] ?? '',
      top: /<a:off x="\d+" y="(\d+)"/u.exec(shape)?.[1],
      paragraphs: [...shape.matchAll(/<a:p>.*?<\/a:p>/gu)].map(([paragraph]) => ({
        paragraph,
        size: Number(/ sz="(\d+)"/u.exec(paragraph)?.[1]),
        bold: / b="1"/u.test(paragraph),
        scheme: /<a:rPr[^>]*><a:solidFill><a:schemeClr val="(\w+)"/u.exec(paragraph)?.[1],
        font: /<a:latin typeface="([^"]+)"/u.exec(paragraph)?.[1],
      })),
    }));
  const noted = (result: ReturnType<typeof exported>) =>
    result.report?.deck.find((n) => n.code === 'layout-decoration')?.message ?? '';

  it.each([
    ['process', 'steps'],
    ['roadmap', 'phases'],
  ])('anchors %s steps to the top, with a heading and muted detail', (layout, slot) => {
    const result = exported(cells(layout, slot, ['One\nA much longer detail\nand more', 'Two\nx']));
    const found = boxes(slideOne(result.parts));
    expect(found).toHaveLength(2);
    for (const box of found) expect(box.body).toContain('anchor="t"');
    expect(found[0]?.top).toBe(found[1]?.top);
    const [head, detail] = found[0]?.paragraphs ?? [];
    expect(head).toMatchObject({ bold: true, font: '+mj-lt' });
    expect(detail?.size).toBeLessThan(head?.size as number);
    expect(detail?.bold).toBe(false);
    expect(detail?.scheme).not.toBe(head?.scheme);
    expect(noted(result)).not.toContain('step heading');
  });

  it('makes a key figure large and accented and its label small and muted', () => {
    const result = exported(cells('kpi', 'metrics', ['25%\nGrowth', '98%\nHappy']));
    const [figure, label] = boxes(slideOne(result.parts))[0]?.paragraphs ?? [];
    expect(figure).toMatchObject({ bold: true, font: '+mj-lt' });
    expect(label).toMatchObject({ bold: false, font: '+mn-lt' });
    expect(label?.size).toBeCloseTo((figure?.size as number) * 0.36, -1);
    expect(label?.scheme).not.toBe(figure?.scheme);
    expect(noted(result)).not.toContain('metric');
  });

  it('draws comparison headings as headings with their rules', () => {
    const result = exported(cells('comparison', 'columns', ['Before\nSlow', 'After\nFast']));
    const xml = slideOne(result.parts);
    const [left, right] = boxes(xml);
    for (const box of [left, right]) {
      expect(box?.paragraphs[0]).toMatchObject({ bold: true, font: '+mj-lt' });
      expect(box?.paragraphs[1]).toMatchObject({ bold: false, font: '+mn-lt' });
    }
    expect(right?.paragraphs[0]?.scheme).toBe('accent1');
    expect(left?.paragraphs[0]?.scheme).not.toBe('accent1');
    expect(xml.match(/name="Decoration \d+ underline"/gu)).toHaveLength(2);
    expect(noted(result)).not.toContain('comparison');
    // A column that is one paragraph is plain text, as on the web.
    const plain = slideOne(exported(cells('comparison', 'columns', ['Only', 'Text'])).parts);
    expect(plain).not.toContain('underline');
    expect(boxes(plain)[0]?.paragraphs[0]?.bold).toBe(false);
  });

  it('writes the description to the file properties', () => {
    const meta = { title: 'T', description: 'Plan for <2027>' };
    const { parts } = exported({ ...deck([]), meta }, { strict: true });
    expect(text(parts, 'docProps/core.xml')).toContain(
      '<dc:description>Plan for &lt;2027&gt;</dc:description>',
    );
  });
});

describe('the staged file beside --out', () => {
  const shoot = (out: string) =>
    capturePng(
      {
        evaluate: (async () => ({ width: 4, height: 8 })) as never,
        screenshot: async (options) => {
          await new Promise((done) => setTimeout(done, 5));
          return rgbaPng(4, options.clip?.height ?? 8);
        },
      },
      { out, scale: 1, maxPixels: 8, remaining: () => 10_000 },
    );
  const staged = (dir: string) => readdirSync(dir).filter((n) => /\.(tmp|partial)$/u.test(n));

  it('is never shared by parallel writers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-race-'));
    const out = join(dir, 'page.png');
    await Promise.all([shoot(out), shoot(out), shoot(out)]);
    expect(readFileSync(out).subarray(1, 4).toString()).toBe('PNG');
    expect(staged(dir)).toEqual([]);
    rmSync(dir, { recursive: true });
  });

  it('never follows a link left at a predictable name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-planted-'));
    const victim = join(dir, 'victim');
    writeFileSync(victim, 'keep');
    symlinkSync(victim, join(dir, 'page.png.partial'));
    await shoot(join(dir, 'page.png'));
    expect(readFileSync(victim, 'utf8')).toBe('keep');
    rmSync(dir, { recursive: true });
  });

  it('refuses a read-only target like a plain write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pptx-ro-'));
    const source = join(dir, 'deck.yaml');
    writeFileSync(source, FIXTURE);
    for (const name of ['deck.pptx', 'page.png']) {
      writeFileSync(join(dir, name), 'keep');
      chmodSync(join(dir, name), 0o400);
    }
    const io = { stdout: () => true, stderr: () => true };
    const out = join(dir, 'deck.pptx');
    expect(await run(['export', source, '--format', 'pptx', '--out', out], io)).toBe(2);
    await expect(shoot(join(dir, 'page.png'))).rejects.toMatchObject({ code: 'write-failed' });
    for (const name of ['deck.pptx', 'page.png']) {
      expect(readFileSync(join(dir, name), 'utf8')).toBe('keep');
    }
    expect(staged(dir)).toEqual([]);
    rmSync(dir, { recursive: true });
  });
});

describe('a capped line of body text', () => {
  it.each([
    ['left', /<a:pPr marL="0" indent="0" marR="\d+" algn="l">/u],
    ['center', /<a:pPr marL="(\d+)" indent="0" marR="\1" algn="ctr">/u],
    ['right', /<a:pPr marL="[1-9]\d*" indent="0" algn="r">/u],
  ])('is kept as short in PowerPoint as on the web, aligned %s', (align, props) => {
    const { parts } = exported({
      kind: 'deck',
      version: 1,
      meta: { title: 'Measure', lang: 'en' },
      theme: 'editorial',
      slides: [
        {
          id: 'a',
          layout: 'blank',
          objects: [
            {
              type: 'text',
              text: 'A wide box of small body text. '.repeat(8),
              frame: { x: 40, y: 200, w: 1200, h: 300 },
              align,
              fontSize: 16,
            },
          ],
        },
      ],
    });
    expect(text(parts, 'ppt/slides/slide1.xml')).toMatch(props);
  });
});
