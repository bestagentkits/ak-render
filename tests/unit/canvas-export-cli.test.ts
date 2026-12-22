import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runExport } from '../../src/canvas/cli/export.js';
import { runImport } from '../../src/canvas/cli/import.js';
import { writeDesignPackage } from '../../src/canvas/io/package.js';
import { designHash, serializeDesign } from '../../src/design/index.js';
import { card } from './design-fixture.js';

let folder: string;
let out: string;
let err: string;
const io = { stdout: (s: string) => (out += s), stderr: (s: string) => (err += s) };
const at = (name: string) => join(folder, name);
const source = () => serializeDesign(card());

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'canvas-io-'));
  writeFileSync(at('a.akdesign'), source());
  out = '';
  err = '';
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe('canvas export and import commands', () => {
  it('goes to a package, YAML and JSON and back to the same file', () => {
    expect(runExport([at('a.akdesign')], io, { json: false })).toBe(0);
    for (const format of ['yaml', 'json'])
      expect(runExport([at('a.akdesign')], io, { json: false, format })).toBe(0);
    for (const name of ['a.akdesign.zip', 'a.yaml', 'a.json']) {
      expect(runImport([at(name)], io, { json: false, out: at(`${name}.akdesign`) })).toBe(0);
      expect(readFileSync(at(`${name}.akdesign`), 'utf8')).toBe(source());
    }
    expect(readdirSync(folder).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('refuses to replace a file until told to', () => {
    writeFileSync(at('a.yaml'), 'mine');
    const flags = { json: true, format: 'yaml' };
    expect(runExport([at('a.akdesign')], io, flags)).toBe(1);
    expect(JSON.parse(out)).toMatchObject({ ok: false, error: { code: 'OUTPUT_EXISTS' } });
    expect(readFileSync(at('a.yaml'), 'utf8')).toBe('mine');
    out = '';
    expect(runExport([at('a.akdesign'), '--force'], io, flags)).toBe(0);
    expect(readFileSync(at('a.yaml'), 'utf8')).toContain('akdesign');
  });

  it('never writes through a link, even with --force', () => {
    writeFileSync(at('target'), 'keep');
    symlinkSync(at('target'), at('a.yaml'));
    expect(runExport([at('a.akdesign'), '--force'], io, { json: false, format: 'yaml' })).toBe(1);
    expect(readFileSync(at('target'), 'utf8')).toBe('keep');
  });

  it('writes nothing in a dry run, and reports what it would refuse', () => {
    expect(runExport([at('a.akdesign')], io, { json: true, dryRun: true })).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ ok: true, dryRun: true, format: 'package' });
    expect(existsSync(at('a.akdesign.zip'))).toBe(false);
    writeFileSync(at('a.akdesign.zip'), 'mine');
    out = '';
    expect(runExport([at('a.akdesign')], io, { json: true, dryRun: true })).toBe(1);
  });

  it('reports a missing folder in a dry run too', () => {
    for (const dryRun of [true, false]) {
      out = '';
      const flags = { json: true, dryRun, out: at('none/a.zip') };
      expect(runExport([at('a.akdesign')], io, flags)).toBe(1);
      expect(JSON.parse(out).error.code).toBe('OUTPUT_NO_FOLDER');
    }
  });

  it.each(['svg', 'png', 'jpeg', 'pdf', 'html'])('says %s export is unavailable', (format) => {
    for (const flags of [
      { json: false, format },
      { json: false, out: at(`a.${format}`) },
    ]) {
      err = '';
      expect(runExport([at('a.akdesign')], io, flags)).toBe(2);
      expect(err).toContain('not available in this version');
    }
    expect(readdirSync(folder)).toEqual(['a.akdesign']);
  });

  it('says image import is unavailable', () => {
    expect(runImport([at('a.svg')], io, { json: false })).toBe(2);
    expect(err).toContain('not available');
  });

  it('names usage mistakes', () => {
    for (const [args, flags] of [
      [[], { json: false }],
      [[at('a.akdesign'), '--nope'], { json: false }],
      [[at('a.akdesign'), '--include-history'], { json: false, format: 'yaml' }],
      [[at('a.akdesign')], { json: false, format: 'docx' }],
    ] as const)
      expect(runExport([...args], io, flags)).toBe(2);
    expect(runImport([at('a.akdesign')], io, { json: false })).toBe(2);
  });

  it('keeps history out of a repackage unless asked, and never imports it', () => {
    const document = card();
    const made = writeDesignPackage(document, {
      includeHistory: true,
      history: [
        {
          document,
          revision: {
            id: 'r1',
            documentId: document.id,
            parent: null,
            hash: designHash(document),
            actor: { kind: 'agent' },
            at: '2026-01-01T00:00:00Z',
          },
        },
      ],
    });
    if (!made.ok) throw new Error('not packaged');
    writeFileSync(at('h.akdesign.zip'), made.bytes);
    const history = (args: string[], name: string) => {
      out = '';
      expect(runExport([at('h.akdesign.zip'), ...args], io, { json: true, out: at(name) })).toBe(0);
      return JSON.parse(out).history;
    };
    expect(history([], 'b.zip')).toEqual({ included: 0, leftOut: 1 });
    expect(history(['--include-history'], 'c.zip')).toEqual({ included: 1, leftOut: 0 });
    expect(runImport([at('c.zip')], io, { json: false, out: at('c.akdesign') })).toBe(0);
    expect(err).toContain('not imported');
    expect(readFileSync(at('c.akdesign'), 'utf8')).toBe(source());
  });

  it('writes nothing from a broken, oversized or non-file input', () => {
    writeFileSync(at('bad.yaml'), 'format: [');
    writeFileSync(at('bad.akdesign'), Buffer.from([0xff, 0xfe, 0x7b]));
    writeFileSync(at('cut.zip'), 'PK');
    for (const name of ['bad.yaml', 'bad.akdesign', 'cut.zip', 'gone.yaml'])
      expect(runImport([at(name)], io, { json: false, out: at('x.akdesign') })).toBe(1);
    expect(runImport([`${folder}/.json`], io, { json: false })).toBe(1);
    expect(existsSync(at('x.akdesign'))).toBe(false);
  });
});
