import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExport } from '../../src/canvas/cli/export.js';
import { runImport } from '../../src/canvas/cli/import.js';
import { ExportRefusal, findFrame, prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameHtml } from '../../src/canvas/io/export-html.js';
import { reportFrame } from '../../src/canvas/io/export-judge.js';
import { rasterSize } from '../../src/canvas/io/export-raster.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import { exportFrame } from '../../src/canvas/io/export-visual.js';
import { run as runCli } from '../../src/cli.js';
import { serializeDesign } from '../../src/design/index.js';
import {
  board,
  brokenFontAsset,
  fontAsset,
  nestedFrame,
  SHOWCASE,
  showcase,
  text,
} from './canvas-export-fixtures.js';

const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof ExportRefusal) return error.code;
    throw error;
  }
  return 'accepted';
};

const PRIVATE = /SENTINEL|data-key|JetBrains|card-label|card-dot|chip[0-9]|zigzag/;

/** Every id a fragment reference names, and every id that is there to be named. */
function references(markup: string): { named: string[]; present: Set<string> } {
  const named = [...markup.matchAll(/(?:url\(#|href="#)([^)"]*)/g)].map((m) => m[1] as string);
  const present = new Set([...markup.matchAll(/ id="([^"]*)"/g)].map((m) => m[1] as string));
  return { named, present };
}

describe('the drawing of a frame', () => {
  it('keeps paths as paths and text as text, with the faces it uses and no other', () => {
    const svg = frameSvg(prepareFrame(showcase(), 'page', 'svg'));
    expect(svg).toContain('<path ');
    expect(svg).toContain('>Xin chào, thiết kế đẹp</text>');
    expect(svg).toMatch(/@font-face\{font-family:"AK Geist"/);
    expect(svg).not.toMatch(/<script|javascript:|(?:href|src)="(?!data:|#)|url\((?!data:|#)/);
  });

  it('carries nothing of hidden layers, layer names, ids or file names', () => {
    for (const format of ['svg', 'html'] as const) {
      const frame = prepareFrame(showcase(), 'page', format);
      const made = format === 'svg' ? frameSvg(frame) : frameHtml(frame);
      // Font bytes are not text of the design and can spell anything.
      expect(made.replace(/base64,[A-Za-z0-9+/=]+/g, '')).not.toMatch(PRIVATE);
    }
  });

  it('keeps every reference to a drawn part after the ids are replaced', () => {
    for (const made of [
      frameSvg(prepareFrame(showcase(), 'page', 'svg')),
      frameHtml(prepareFrame(showcase(), 'page', 'html')),
    ]) {
      const { named, present } = references(made);
      expect(named.length).toBeGreaterThan(3);
      expect(made).toContain('<use href="#ak');
      expect(named.filter((id) => !present.has(id))).toEqual([]);
    }
  });

  it('writes HTML without scripts, behind a policy that loads nothing', () => {
    const html = frameHtml(prepareFrame(showcase(), 'page', 'html'));
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; img-src data:`);
    expect(html).not.toMatch(/<script| on[a-z]+=|<link|<iframe/);
    expect(html).toContain('flex-direction:row');
  });

  it('writes the layers of HTML in the order of the tree', () => {
    const html = frameHtml(prepareFrame(showcase(), 'page', 'html'));
    const order = ['Xin chào', 'Hàng tự xếp', '>Thẻ<', 'outside the frame', 'Chữ mờ'].map((word) =>
      html.indexOf(word),
    );
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('sets a nested frame at its own origin', () => {
    const frame = prepareFrame(showcase(), 'chips', 'svg');
    expect([frame.width, frame.height]).toEqual([576, 88]);
    expect(frameSvg(frame)).toContain('viewBox="0 0 576 88"');
  });
});

describe('the report of a frame', () => {
  const report = (format: 'svg' | 'png' | 'pdf' | 'html') =>
    reportFrame(prepareFrame(showcase(), 'page', format), format).report;

  it('names every layer under the frame once, the copies of a component included', () => {
    const ids = report('svg').layers.map((layer) => layer.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual(
      [
        'page',
        'header',
        'chips',
        'chip1',
        'chip2',
        'chip3',
        'chip4',
        'mark',
        'zigzag',
        'photo',
        'card-a',
        'card-a/card-dot',
        'card-a/card-label',
        'secret',
        'ghost',
        'tilted',
        'glass',
        'pip',
        'pip2',
        'beside',
        'faded',
      ].sort(),
    );
  });

  it('says why a layer is not the editable thing it was', () => {
    const of = (format: 'svg' | 'png' | 'pdf' | 'html', id: string) =>
      report(format).layers.find((layer) => layer.id === id);
    expect(of('svg', 'secret')).toMatchObject({ outcome: 'omitted', reason: 'hidden' });
    expect(of('svg', 'ghost')).toMatchObject({ outcome: 'omitted', reason: 'fully transparent' });
    expect(of('svg', 'card-a')?.outcome).toBe('converted');
    expect(of('svg', 'photo')?.reason).toContain('cut away');
    expect(of('svg', 'beside')?.reason).toContain('its content is in the file');
    expect(of('pdf', 'mark')?.outcome).toBe('converted');
    expect(of('pdf', 'header')?.outcome).toBe('converted');
    expect(of('png', 'header')?.outcome).toBe('rasterized');
    expect(of('png', 'beside')).toMatchObject({ outcome: 'omitted', reason: 'outside the frame' });
  });

  it('omits what is inside a hidden layer, and draws none of it', () => {
    const document = board([
      {
        id: 'box',
        type: 'frame',
        x: 0,
        y: 0,
        width: 100,
        height: 60,
        hidden: true,
        children: ['inside'],
      },
      text('inside', 'SENTINEL'),
    ]);
    const frame = prepareFrame(document, 'board', 'svg');
    expect(frameSvg(frame)).not.toContain('SENTINEL');
    expect(reportFrame(frame, 'svg').report.layers.find((l) => l.id === 'inside')).toMatchObject({
      outcome: 'omitted',
      reason: 'hidden',
    });
    const faint = board([
      {
        id: 'box',
        type: 'frame',
        x: 0,
        y: 0,
        width: 100,
        height: 60,
        opacity: 0,
        children: ['in'],
      },
      text('in', 'SENTINEL'),
    ]);
    const under = prepareFrame(faint, 'board', 'svg');
    expect(frameSvg(under)).not.toContain('SENTINEL');
    expect(reportFrame(under, 'svg').report.layers.find((l) => l.id === 'in')).toMatchObject({
      outcome: 'omitted',
      reason: 'inside a fully transparent layer',
    });
  });
});

describe('what stops an export', () => {
  it.each(['svg', 'html', 'png', 'jpeg', 'pdf'] as const)(
    'checks ancestor visibility before exporting a nested %s',
    (format) => {
      for (const visibility of [{ hidden: true }, { opacity: 0 }]) {
        const design = nestedFrame(visibility);
        expect(refusal(() => prepareFrame(design, 'inner', format))).toBe('FRAME_HIDDEN');
      }
      expect(prepareFrame(nestedFrame({ opacity: 0.5 }), 'inner', format).frameId).toBe('inner');
    },
  );
  const inFont = (family: string, more = {}) =>
    text('words', 'ab', { textStyle: { fontFamily: family }, ...more });

  it('refuses a font the design does not carry, unless no drawn layer asks for it', () => {
    expect(refusal(() => prepareFrame(board([inFont('Nowhere')]), 'board', 'png'))).toBe(
      'FONT_MISSING',
    );
    expect(
      refusal(() => prepareFrame(board([inFont('Nowhere', { hidden: true })]), 'board', 'png')),
    ).toBe('accepted');
  });

  it('refuses a font file that cannot be used', () => {
    const document = board([inFont('Mine')], { assets: { f: brokenFontAsset() } });
    expect(refusal(() => prepareFrame(document, 'board', 'png'))).toBe('FONT_NOT_LOADED');
  });

  it('embeds a font only as far as its file permits', () => {
    const under = (fsType: number, format: 'svg' | 'html' | 'png' | 'pdf') =>
      refusal(() =>
        prepareFrame(
          board([inFont('Mine')], { assets: { f: fontAsset(fsType) } }),
          'board',
          format,
        ),
      );
    // Installable, preview and print only, restricted.
    expect([under(0, 'svg'), under(0, 'png')]).toEqual(['accepted', 'accepted']);
    expect([under(4, 'svg'), under(4, 'html'), under(4, 'png'), under(4, 'pdf')]).toEqual([
      'FONT_NOT_EMBEDDABLE',
      'FONT_NOT_EMBEDDABLE',
      'accepted',
      'accepted',
    ]);
    expect([under(2, 'svg'), under(2, 'png')]).toEqual([
      'FONT_NOT_EMBEDDABLE',
      'FONT_NOT_EMBEDDABLE',
    ]);
  });

  it('refuses a picture past the limits before a browser starts', () => {
    const wide = prepareFrame(board([], {}, { width: 9000, height: 9000 }), 'board', 'png');
    expect(rasterSize(wide, 'png', 1)).toMatchObject({ width: 9000, height: 9000 });
    expect(refusal(() => rasterSize(wide, 'png', 2))).toBe('EXPORT_TOO_LARGE');
    expect(refusal(() => rasterSize(wide, 'jpeg', 1))).toBe('EXPORT_TOO_LARGE');
  });

  it('asks which frame when there are several, and says which there are', () => {
    const document = showcase();
    expect(findFrame(document, 'chips')).toBe('chips');
    expect(findFrame(document, 'Glass')).toBe('glass');
    expect(refusal(() => findFrame(document, undefined))).toBe('FRAME_NEEDED');
    expect(refusal(() => findFrame(document, 'nothing'))).toBe('FRAME_NOT_FOUND');
    expect(refusal(() => findFrame(document, 'header'))).toBe('FRAME_NOT_FOUND');
    (document.nodes.glass as { name?: string }).name = 'Chips';
    expect(refusal(() => findFrame(document, 'Chips'))).toBe('FRAME_AMBIGUOUS');
    expect(findFrame(board([]), undefined)).toBe('board');
    (document.nodes.page as { hidden?: boolean }).hidden = true;
    expect(refusal(() => prepareFrame(document, 'page', 'svg'))).toBe('FRAME_HIDDEN');
  });
});

describe('canvas export of a frame, as a command', () => {
  let folder: string;
  let out: string;
  let err: string;
  const io = { stdout: (s: string) => (out += s), stderr: (s: string) => (err += s) };
  const at = (name: string) => join(folder, name);
  const run = async (args: string[], flags: Record<string, unknown> = {}) => {
    out = '';
    err = '';
    return runExport(args, io, { json: false, ...flags });
  };
  const design = () => at('s.akdesign');

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'canvas-io-'));
    writeFileSync(design(), readFileSync(SHOWCASE));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('never writes an explicitly named hidden descendant over a published frame or its report', async () => {
    const output = at('s.html');
    const report = at('s.html.report.json');
    writeFileSync(output, 'previous');
    writeFileSync(report, 'prior report');
    for (const visibility of [{ hidden: true }, { opacity: 0 }]) {
      writeFileSync(design(), serializeDesign(nestedFrame(visibility)));
      for (const frame of ['inner', 'Inside']) {
        expect(await run([design(), '--force'], { frame, format: 'html', json: true })).toBe(1);
        expect(JSON.parse(out).error.code).toBe('FRAME_HIDDEN');
        expect(readFileSync(output, 'utf8')).toBe('previous');
        expect(readFileSync(report, 'utf8')).toBe('prior report');
      }
    }
  });

  it('writes the file and its report, and replaces neither without --force', async () => {
    expect(await run([design()], { frame: 'page', format: 'svg' })).toBe(0);
    expect(out).toContain(`Wrote ${at('s.svg')} (svg, `);
    expect(err).toContain('warning: nodes.photo:');
    const written = JSON.parse(readFileSync(at('s.svg.report.json'), 'utf8'));
    expect(written.layers).toHaveLength(21);
    writeFileSync(at('s.svg'), 'mine');
    expect(await run([design()], { frame: 'page', format: 'svg' })).toBe(1);
    expect(err).toContain('already exists');
    expect(readFileSync(at('s.svg'), 'utf8')).toBe('mine');
    expect(await run([design(), '--force'], { frame: 'page', format: 'svg' })).toBe(0);
    expect(readFileSync(at('s.svg'), 'utf8')).toMatch(/^<svg /);
  });

  it('writes neither file when the report cannot be written', async () => {
    mkdirSync(at('s.html.report.json'));
    expect(await run([design()], { frame: 'page', format: 'html' })).toBe(1);
    expect(existsSync(at('s.html'))).toBe(false);
    writeFileSync(at('s.svg.report.json'), 'mine');
    expect(await run([design()], { frame: 'page', format: 'svg' })).toBe(1);
    expect(existsSync(at('s.svg'))).toBe(false);
  });

  it('takes the file back when its report fails as it is written', async () => {
    const into = {
      check: () => undefined,
      place: (staged: string, path: string) => {
        if (path.endsWith('.report.json')) throw new Error('disk full');
        writeFileSync(path, readFileSync(staged));
      },
    };
    const request = { document: showcase(), frame: 'page', format: 'svg' as const };
    await expect(exportFrame(request, at('s.svg'), into, false)).rejects.toThrow('disk full');
    expect(readdirSync(folder).filter((name) => name !== 's.akdesign')).toEqual([]);
  });

  it('takes the format from --out, and prints one JSON answer', async () => {
    expect(await run([design()], { frame: 'page', out: at('a.htm'), json: true })).toBe(0);
    expect(err).toBe('');
    const answer = JSON.parse(out);
    expect(answer).toMatchObject({
      ok: true,
      action: 'export',
      format: 'html',
      frame: 'page',
      output: at('a.htm'),
      reportFile: at('a.htm.report.json'),
    });
    expect(answer.bytes).toBe(readFileSync(at('a.htm')).length);
    expect(answer.report.layers).toHaveLength(21);
  });

  it('writes nothing in a dry run', async () => {
    for (const format of ['svg', 'png', 'pdf'])
      expect(await run([design()], { frame: 'page', format, dryRun: true })).toBe(0);
    expect(out).toContain('Would write');
    expect(readdirSync(folder)).toEqual(['s.akdesign']);
  });

  it.each([
    [[], { format: 'svg' }, 'FRAME_NEEDED', 2],
    [[], { frame: 'no', format: 'svg' }, 'FRAME_NOT_FOUND', 2],
    [[], { frame: 'page', format: 'webp' }, 'FORMAT_UNAVAILABLE', 2],
    [[], { frame: 'page', format: 'svg', out: 'a.png' }, 'USAGE', 2],
    [[], { frame: 'page', format: 'yaml' }, 'USAGE', 2],
    [[], { frame: 'page' }, 'USAGE', 2],
    [[], { frame: 'page', format: 'svg', scale: '2' }, 'USAGE', 2],
    [[], { frame: 'page', format: 'html', chromium: '/x' }, 'USAGE', 2],
    [[], { frame: 'page', format: 'png', scale: '4' }, 'USAGE', 2],
    [[], { frame: 'page', format: 'png', timeout: '0' }, 'USAGE', 2],
    [[], { scale: '2' }, 'USAGE', 2],
    [[], { frame: 'page' }, 'USAGE', 2],
    [['--include-history'], { frame: 'page', format: 'svg' }, 'USAGE', 2],
  ])('refuses %j with %j as %s', async (args, flags, code, exit) => {
    const given = 'out' in flags ? { ...flags, out: at(flags.out as string) } : flags;
    expect(await run([design(), ...(args as string[])], { ...given, json: true })).toBe(exit);
    expect(JSON.parse(out).error.code).toBe(code);
    expect(readdirSync(folder)).toEqual(['s.akdesign']);
  });

  it.each([
    [['--frame', 'page'], 0, ''],
    [['--frame', '-x'], 2, 'no artboard or frame has the id or name "-x"'],
    [['--frame'], 2, '--frame requires a value'],
    [['--frame=page'], 2, 'unknown option --frame=page'],
  ])('reads %j from the command line like other flags', async (flags, exit, message) => {
    out = '';
    err = '';
    const args = ['canvas', 'export', design(), '--format', 'svg', ...flags];
    expect(await runCli(args, io)).toBe(exit);
    expect(err).toContain(message);
  });

  it('takes no --frame where there is no frame to pick', async () => {
    expect(await run([design()], { format: 'yaml', frame: 'page' })).toBe(2);
    expect(err).toContain('--frame goes with');
    expect(runImport([design()], io, { json: false, frame: 'page' })).toBe(2);
    expect(err).toContain('takes no --frame');
  });

  it('still writes the design itself in its own formats', async () => {
    writeFileSync(at('b.akdesign'), serializeDesign(board([])));
    expect(await run([at('b.akdesign')], { format: 'yaml' })).toBe(0);
    expect(existsSync(at('b.yaml'))).toBe(true);
  });
});
