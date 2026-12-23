import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExport } from '../../src/canvas/cli/export.js';
import { runImport } from '../../src/canvas/cli/import.js';
import { defaultOutput } from '../../src/canvas/io/command.js';
import { CANVAS_IO_LIMITS } from '../../src/canvas/io/limits.js';
import { readDesignPackage, writeDesignPackage } from '../../src/canvas/io/package.js';
import { designFromText } from '../../src/canvas/io/text-format.js';
import { readZip, writeZip } from '../../src/canvas/io/zip.js';
import { type DesignDocument, designHash, serializeDesign } from '../../src/design/index.js';
import { type RawEntry, rawZip } from './canvas-io-zip-support.js';
import { asset, card } from './design-fixture.js';

let folder: string;
let out: string;
let err: string;
const io = { stdout: (s: string) => (out += s), stderr: (s: string) => (err += s) };
const at = (name: string) => join(folder, name);
const text = new TextEncoder();
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** The card with a picture that was removed from the page and stayed in the table. */
function leftover(): DesignDocument {
  const bytes = Buffer.from('GIF89aREMOVED-PICTURE');
  const document = card();
  document.assets = {
    ...document.assets,
    gone: {
      mime: 'image/gif',
      sha256: sha(bytes),
      size: bytes.length,
      data: bytes.toString('base64'),
    },
  };
  return document;
}
const removed = Buffer.from('GIF89aREMOVED-PICTURE');

function version(document: DesignDocument, extra: { message?: string; name?: string } = {}) {
  return {
    load: () => document,
    revision: {
      id: 'r1',
      documentId: document.id,
      parent: null,
      hash: designHash(document),
      actor: { kind: 'person' as const, ...(extra.name ? { name: extra.name } : {}) },
      at: '2026-01-01T00:00:00Z',
      ...(extra.message ? { message: extra.message } : {}),
    },
  };
}

function packaged(document = card(), options = {}) {
  const made = writeDesignPackage(document, options);
  if (!made.ok) throw new Error(JSON.stringify(made.diagnostics));
  return made;
}

const entriesOf = (bytes: Uint8Array) =>
  readZip(bytes, { entries: 100, totalBytes: 1e8, entryBytes: () => 1e8, ignored: () => false });

const refusal = (bytes: Uint8Array) => {
  const result = readDesignPackage(bytes);
  if (result.ok) throw new Error('accepted');
  return `${result.diagnostics[0]?.code} ${result.diagnostics[0]?.message}`;
};

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-io-'));
  writeFileSync(at('a.akdesign'), serializeDesign(card()));
  out = '';
  err = '';
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('assets nothing uses', () => {
  it('stay out of package, YAML and JSON, and in the design file', () => {
    const source = serializeDesign(leftover());
    writeFileSync(at('l.akdesign'), source);
    for (const [format, name] of [
      ['package', 'l.akdesign.zip'],
      ['yaml', 'l.yaml'],
      ['json', 'l.json'],
    ] as const) {
      err = '';
      expect(runExport([at('l.akdesign')], io, { json: false, format })).toBe(0);
      expect(err).toContain('1 asset(s) that nothing uses are left out');
      const written = readFileSync(at(name));
      expect(written.includes(removed.toString('base64'))).toBe(false);
      expect(written.includes(removed)).toBe(false);
      expect(written.includes(asset.sha256)).toBe(true);
    }
    expect(readFileSync(at('l.akdesign'), 'utf8')).toBe(source);
  });

  it('are kept when a font family, a component override or unknown content names them', () => {
    const document = card();
    const font = {
      mime: 'font/woff2',
      sha256: 'a'.repeat(64),
      size: 4,
      family: 'Inter',
      weight: 400,
      fontStyle: 'normal' as const,
    };
    document.assets = { ...document.assets, face: font, later: { ...asset } };
    document.nodes.title = { ...document.nodes.title, future: { picture: 'later' } } as never;
    const read = readDesignPackage(packaged(document).bytes);
    expect(read.ok && Object.keys(read.document.assets ?? {}).sort()).toEqual([
      'face',
      'img',
      'later',
    ]);
  });

  it('are kept in the versions that use them, and the export says so', () => {
    const old = card();
    const now = card();
    now.nodes.photo = { ...now.nodes.photo, type: 'shape', shape: 'rectangle' } as never;
    delete (now.nodes.photo as { asset?: string }).asset;
    const made = packaged(now, { includeHistory: true, history: [version(old)] });
    expect(made.diagnostics.map((d) => d.message).join()).toContain('with the assets they use');
    const read = readDesignPackage(made.bytes);
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostics));
    expect(read.document.assets).toBeUndefined();
    expect(read.history[0]?.load().assets?.img).toEqual(asset);
  });

  it('are left out of a version too, which still reads back and packages again', () => {
    const made = packaged(card(), { includeHistory: true, history: [version(leftover())] });
    expect(Buffer.from(made.bytes).includes(removed)).toBe(false);
    const read = readDesignPackage(made.bytes);
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostics));
    expect(read.history[0]?.load().assets?.gone).toBeUndefined();
    const again = packaged(read.document, { includeHistory: true, history: read.history });
    expect(Buffer.from(again.bytes)).toEqual(Buffer.from(made.bytes));
  });
});

describe('the output is never the input', () => {
  it.each(['same name', 'symbolic link', 'hard link'])('refuses it: %s', (kind) => {
    let target = at('a.akdesign');
    if (kind !== 'same name') {
      target = at('other.akdesign');
      (kind === 'symbolic link' ? symlinkSync : linkSync)(at('a.akdesign'), target);
    }
    const before = readFileSync(at('a.akdesign'), 'utf8');
    for (const args of [[at('a.akdesign')], [at('a.akdesign'), '--force']]) {
      out = '';
      expect(runExport(args, io, { json: true, out: target })).toBe(1);
      const { error } = JSON.parse(out);
      expect(error.code).toBe('OUTPUT_IS_INPUT');
      expect(error.message).toContain('--out');
      expect(error.message).not.toContain('--force');
    }
    expect(readFileSync(at('a.akdesign'), 'utf8')).toBe(before);
  });

  it('gives a default name that would be the input another one', () => {
    writeFileSync(at('b.json'), serializeDesign(card()));
    expect(runExport([at('b.json'), '--force'], io, { json: true, format: 'json' })).toBe(0);
    expect(JSON.parse(out).output).toBe(at('b.export.json'));
    out = '';
    expect(runImport([at('a.akdesign'), '--force'], io, { json: true })).toBe(0);
    expect(JSON.parse(out).output).toBe(at('a.imported.akdesign'));
  });

  it('suggests another --out first, never a consent flag', () => {
    writeFileSync(at('a.yaml'), 'mine');
    expect(runExport([at('a.akdesign')], io, { json: false, format: 'yaml' })).toBe(1);
    expect(err).toContain('--out');
    expect(err).not.toContain('--force');
  });
});

describe('reports', () => {
  it('counts the history left out, for people and for programs', () => {
    const made = packaged(card(), { includeHistory: true, history: [version(card())] });
    writeFileSync(at('h.zip'), made.bytes);
    expect(runExport([at('h.zip')], io, { json: false, out: at('x.zip') })).toBe(0);
    expect(err).toContain('1 earlier version(s) are left out');
    out = '';
    expect(runExport([at('h.zip')], io, { json: true, out: at('x.json') })).toBe(0);
    const report = JSON.parse(out);
    expect(report.history).toEqual({ included: 0, leftOut: 1 });
    expect(JSON.stringify(report.warnings)).toContain('1 earlier version(s) are left out');
  });

  it.each([
    ['x.docx', undefined],
    ['x', undefined],
    ['x.yaml', 'json'],
    ['x.json', 'package'],
    ['x.akdesign', 'package'],
    ['x.akdesign', 'yaml'],
    ['x.zip', 'json'],
  ])('calls --out %s with --format %s a usage error', (name, format) => {
    const flags = { json: false, out: at(name), ...(format ? { format } : {}) };
    expect(runExport([at('a.akdesign')], io, flags)).toBe(2);
    expect(existsSync(at(name))).toBe(false);
  });

  it('writes JSON to a .akdesign name', () => {
    expect(runExport([at('a.akdesign')], io, { json: false, out: at('c.akdesign') })).toBe(0);
    expect(readFileSync(at('c.akdesign'), 'utf8')).toBe(serializeDesign(card()));
  });

  it.runIf(existsSync('/proc/self'))('finds a folder it cannot write in, dry run or not', () => {
    for (const dryRun of [true, false]) {
      out = '';
      const flags = { json: true, dryRun, out: '/proc/self/x.zip' };
      expect(runExport([at('a.akdesign')], io, flags)).toBe(1);
      const { error } = JSON.parse(out);
      expect(error.code).toBe('OUTPUT_NOT_WRITTEN');
      expect(error.message).toContain('cannot write /proc/self/x.zip');
      expect(error.message).toContain('--out');
    }
  });

  it('leaves nothing behind in a dry run', () => {
    expect(runExport([at('a.akdesign')], io, { json: false, dryRun: true })).toBe(0);
    expect(readdirSync(folder)).toEqual(['a.akdesign']);
  });
});

/** Zip tools people use, run over the unpacked entries of a package. */
const TOOLS: [string, string, (target: string) => string[]][] = [
  ['zip -r', 'zip', (target) => ['-q', '-r', target, '.']],
  [
    'python zipfile',
    'python3',
    (target) => [
      '-I',
      '-m',
      'zipfile',
      '-c',
      target,
      'manifest.json',
      'design.akdesign',
      'assets',
      'history',
    ],
  ],
  ['jar', 'jar', (target) => ['cf', target, '.']],
];
const present = (tool: string) =>
  (process.env.PATH ?? '').split(':').some((dir) => existsSync(join(dir, tool)));

describe('packages zipped again by common tools', () => {
  for (const [name, tool, args] of TOOLS)
    it.runIf(present(tool))(
      `reads what ${name} writes`,
      () => {
        const made = packaged(card(), { includeHistory: true, history: [version(card())] });
        mkdirSync(at('tree'));
        for (const [entry, bytes] of entriesOf(made.bytes)) {
          mkdirSync(join(folder, 'tree', entry, '..'), { recursive: true });
          writeFileSync(join(folder, 'tree', entry), bytes);
        }
        execFileSync(tool, args(at('again.zip')), { cwd: at('tree') });
        const read = readDesignPackage(readFileSync(at('again.zip')));
        expect(read.ok ? serializeDesign(read.document) : read.diagnostics).toBe(
          serializeDesign(card()),
        );
      },
      30_000,
    );

  it('ignores what macOS Finder adds', () => {
    const entries: RawEntry[] = [...entriesOf(packaged().bytes)].map(([name, bytes]) => ({
      name,
      bytes,
    }));
    const junk = text.encode('junk');
    for (const name of ['__MACOSX/._design.akdesign', '.DS_Store', 'assets/.DS_Store'])
      entries.push({ name, bytes: junk });
    expect(readDesignPackage(rawZip(entries)).ok).toBe(true);
    expect(refusal(rawZip([...entries, { name: 'assets/', bytes: junk }]))).toContain('PACKAGE_');
    expect(refusal(rawZip([...entries, { name: 'other/', bytes: new Uint8Array() }]))).toContain(
      'PACKAGE_UNSAFE',
    );
  });
});

describe('a package inside one folder', () => {
  const entries = () => [...entriesOf(packaged().bytes)];
  const inside = (folder: string): RawEntry[] =>
    entries().map(([name, bytes]) => ({ name: `${folder}/${name}`, bytes }));
  const empty = new Uint8Array();

  it('is read, with what compress actions add beside it', () => {
    const zipped = rawZip([
      { name: 'mydesign/', bytes: empty, unixMode: 0o40755 },
      { name: 'mydesign/assets/', bytes: empty, unixMode: 0o40755 },
      ...inside('mydesign'),
      { name: 'mydesign/.DS_Store', bytes: text.encode('junk') },
      { name: '__MACOSX/mydesign/._manifest.json', bytes: text.encode('junk') },
    ]);
    const read = readDesignPackage(zipped);
    expect(read.ok ? serializeDesign(read.document) : read.diagnostics).toBe(
      serializeDesign(card()),
    );
  });

  it.runIf(present('zip'))('reads what zip -r writes from the folder above', () => {
    mkdirSync(at('mydesign'));
    for (const [entry, bytes] of entries()) {
      mkdirSync(join(at('mydesign'), entry, '..'), { recursive: true });
      writeFileSync(join(at('mydesign'), entry), bytes);
    }
    execFileSync('zip', ['-q', '-r', 'pre.zip', 'mydesign'], { cwd: folder });
    expect(readDesignPackage(readFileSync(at('pre.zip'))).ok).toBe(true);
  });

  it.each([
    ['a second folder', [...inside('one'), ...inside('two')]],
    ['a file beside the folder', [...inside('one'), { name: 'notes.txt', bytes: empty }]],
    ['two folders deep', inside('one/two')],
    ['a folder named ..', inside('..')],
    ['an absolute folder', inside('')],
    ['a drive letter', inside('C:')],
  ])('is refused with %s, saying what to do', (_, list) => {
    expect(refusal(rawZip(list))).toMatch(/^PACKAGE_UNSAFE .*zip that one folder/);
  });

  it('checks what is inside the folder as before', () => {
    for (const [name, why] of [
      ['one/../escape', 'unexpected entry'],
      ['one/DESIGN.akdesign', 'letter case'],
    ] as const)
      expect(refusal(rawZip([...inside('one'), { name, bytes: empty }]))).toContain(why);
    const link = inside('one').map((entry) => ({ ...entry, unixMode: 0o120000 }));
    expect(refusal(rawZip(link))).toContain('symbolic link');
    const lying = inside('one').map((entry) => ({ ...entry, localName: entry.name.slice(4) }));
    expect(refusal(rawZip(lying))).toContain('local header');
  });
});

describe('an input name too long to add an ending to', () => {
  it('is refused with a way out', () => {
    const input = at(`${'n'.repeat(244)}.akdesign`);
    writeFileSync(input, serializeDesign(card()));
    expect(runExport([input], io, { json: true })).toBe(1);
    expect(JSON.parse(out).error).toEqual({
      code: 'OUTPUT_NAME_TOO_LONG',
      message: expect.stringContaining('--out'),
    });
  });
});

describe('the default output name', () => {
  // The folder does not exist, so only the length of the name is judged.
  const input = `/nowhere/${'\u6f22'.repeat(90)}.akdesign`;
  const platform = process.platform;
  const on = (value: NodeJS.Platform) =>
    Object.defineProperty(process, 'platform', { value, configurable: true });
  afterEach(() => on(platform));

  it('is counted in bytes on Linux and macOS', () => {
    for (const value of ['linux', 'darwin'] as const) {
      on(value);
      expect(() => defaultOutput(input, '.akdesign.zip', 'copy')).toThrow('--out');
    }
  });

  it('is counted in UTF-16 units on Windows', () => {
    on('win32');
    expect(defaultOutput(input, '.akdesign.zip', 'copy')).toBe(`${input}.zip`);
    const long = `/nowhere/${'n'.repeat(250)}.akdesign`;
    expect(() => defaultOutput(long, '.akdesign.zip', 'copy')).toThrow('--out');
  });
});

describe('an input too large to read', () => {
  it.each([
    ['akdesign', CANVAS_IO_LIMITS.documentBytes],
    ['json', CANVAS_IO_LIMITS.documentBytes],
    ['yaml', CANVAS_IO_LIMITS.documentBytes],
    ['akdesign.zip', CANVAS_IO_LIMITS.packageBytes],
  ])('says what to do for a .%s file', (ending, limit) => {
    const input = at(`huge.${ending}`);
    writeFileSync(input, '');
    truncateSync(input, limit + 1);
    const run = ending === 'akdesign' ? runExport : runImport;
    expect(run([input], io, { json: true })).toBe(1);
    expect(JSON.parse(out).error).toEqual({
      code: 'TOO_LARGE',
      message: expect.stringContaining(
        ending === 'akdesign.zip'
          ? 'without --include-history, or split the design'
          : 'make the design smaller or split it',
      ),
    });
    // Only a package can be made smaller by exporting it again.
    if (ending !== 'akdesign.zip')
      expect(JSON.parse(out).error.message).not.toContain('export it again');
  });
});

describe('revision text', () => {
  const long = 'm'.repeat(CANVAS_IO_LIMITS.revisionText);

  it('carries a long message and actor name', () => {
    const made = packaged(card(), {
      includeHistory: true,
      history: [version(card(), { message: long, name: long })],
    });
    const read = readDesignPackage(made.bytes);
    expect(read.ok && read.history[0]?.revision.message).toBe(long);
  });

  it.each(['message', 'name'] as const)('says which %s is too long', (field) => {
    const made = writeDesignPackage(card(), {
      includeHistory: true,
      history: [version(card(), { [field]: `${long}m` })],
    });
    expect(!made.ok && made.diagnostics[0]).toMatchObject({ code: 'PACKAGE_BOUNDS' });
    expect(!made.ok && made.diagnostics[0]?.message).toContain('longer than 10000 characters');
  });
});

describe('manifest and asset names', () => {
  const parts = () => entriesOf(packaged().bytes);

  it('refuses a repeated manifest key', () => {
    const entries = parts();
    const manifest = Buffer.from(entries.get('manifest.json') as Uint8Array)
      .toString()
      .replace('"version": 1,', '"version": 1, "version": 1,');
    entries.set('manifest.json', text.encode(manifest));
    expect(refusal(writeZip([...entries].map(([name, bytes]) => ({ name, bytes }))))).toContain(
      'repeats a key',
    );
  });

  it('refuses a nested manifest before parsing what follows', () => {
    const entries = parts();
    const manifest = `${'['.repeat(100)}${'{},'.repeat(1_000_000)}`;
    entries.set('manifest.json', text.encode(manifest));
    expect(refusal(writeZip([...entries].map(([name, bytes]) => ({ name, bytes }))))).toContain(
      'PACKAGE_BOUNDS',
    );
  });

  /** A package whose manifest was changed to match renamed or added asset files. */
  function renamed(change: (name: string) => string[]) {
    const entries = parts();
    const manifest = JSON.parse(Buffer.from(entries.get('manifest.json') as Uint8Array).toString());
    const [listed] = manifest.assets;
    const bytes = entries.get(listed.path) as Uint8Array;
    entries.delete(listed.path);
    manifest.assets = change(listed.path).map((path) => ({ ...listed, path }));
    for (const { path } of manifest.assets) entries.set(path, bytes);
    entries.set('manifest.json', text.encode(JSON.stringify(manifest)));
    return writeZip([...entries].map(([name, data]) => ({ name, bytes: data })));
  }

  it('refuses the same bytes under two endings', () => {
    const bytes = renamed((path) => [path, path.replace('.png', '.gif')]);
    expect(refusal(bytes)).toContain('PACKAGE_INTEGRITY');
  });

  it('refuses an ending that contradicts the type', () => {
    const bytes = renamed((path) => [path.replace('.png', '.gif')]);
    expect(refusal(bytes)).toContain('ending of another type');
  });
});

describe('YAML tags', () => {
  const head = 'format: akdesign\nversion: 1\nid: d\nchildren: []\nnodes: {}\n';

  it.each([
    'x: !!set {a: null}',
    'x: !!omap [a: 1]',
    'x: !!pairs [a: 1]',
    'x: !<tag:yaml.org,2002:set> {a: null}',
    'x: !!binary aGk=',
    'x: !local [1]',
  ])('refuses %s', (line) => {
    const result = designFromText(`${head}${line}\n`, 'yaml');
    expect(!result.ok && result.diagnostics[0]?.message).toContain('is not accepted');
  });

  it('accepts the plain map, list and string tags', () => {
    const result = designFromText(`${head}x: !!map {a: !!seq [!!str 1]}\n`, 'yaml');
    expect(result.ok).toBe(true);
  });
});
