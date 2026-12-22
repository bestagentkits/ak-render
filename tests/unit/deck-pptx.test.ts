import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { run } from '../../src/cli.js';
import { externalTarget } from '../../src/deck/pptx/export.js';
import { exportDeckPptx } from '../../src/deck/pptx/index.js';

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
  const png = (colour: string) => ({
    type: 'image/png',
    data: Buffer.concat([
      Buffer.from('89504e470d0a1a0a0000000d49484452000000020000000208020000', 'hex'),
      Buffer.from(colour),
    ]).toString('base64'),
  });
  const PRIVATE = {
    kind: 'deck',
    version: 1,
    meta: { title: 'T' },
    assets: { shown: png('shown-pixels'), secret: png('secret-pixels') },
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

  it('treats a rotated chart and a negative pie value as critical', () => {
    const series = [{ name: 's', values: [-1] }];
    for (const object of [
      { ...chart, frame: { ...frame, rotation: 10 }, series: [{ name: 's', values: [1] }] },
      { ...chart, chart: 'pie', series },
    ]) {
      expect(exportDeckPptx(deck([object])).ok).toBe(false);
      expect(exportDeckPptx(deck([object]), { allowFallback: true }).ok).toBe(true);
    }
  });

  it('fails strict mode on any loss and passes a clean deck', () => {
    const clean = deck([{ type: 'text', text: 'ok', frame }]);
    expect(exportDeckPptx(clean, { strict: true }).ok).toBe(true);
    const motion = deck([{ type: 'text', text: 'ok', step: 1, frame }]);
    expect(exportDeckPptx(motion, { strict: true }).ok).toBe(false);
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
