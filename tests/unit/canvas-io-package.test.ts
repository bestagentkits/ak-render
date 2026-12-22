import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CANVAS_IO_LIMITS } from '../../src/canvas/io/limits.js';
import { readDesignPackage, writeDesignPackage } from '../../src/canvas/io/package.js';
import { readZip, writeZip } from '../../src/canvas/io/zip.js';
import {
  type DesignDocument,
  designHash,
  parseDesign,
  serializeDesign,
} from '../../src/design/index.js';
import { type RawEntry, rawZip } from './canvas-io-zip-support.js';
import { card, PNG } from './design-fixture.js';

const text = new TextEncoder();
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function parsed(document: DesignDocument): DesignDocument {
  const result = parseDesign(serializeDesign(document));
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}

function written(document: DesignDocument, options?: Parameters<typeof writeDesignPackage>[1]) {
  const result = writeDesignPackage(document, options);
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

const entriesOf = (bytes: Uint8Array) =>
  readZip(bytes, { entries: 100, totalBytes: 1e8, entryBytes: () => 1e8, ignored: () => false });

const refusal = (bytes: Uint8Array) => {
  const result = readDesignPackage(bytes);
  if (result.ok) throw new Error('the package was accepted');
  return `${result.diagnostics[0]?.code} ${result.diagnostics[0]?.message}`;
};

/** A second image, a GIF, with its own marker bytes. */
function gif(marker: string) {
  const bytes = Buffer.from(`GIF89a${marker}`);
  return {
    mime: 'image/gif',
    sha256: sha(bytes),
    size: bytes.length,
    data: bytes.toString('base64'),
  };
}

/** The entries of a valid package, to change one thing about. */
function parts(): RawEntry[] {
  return [...entriesOf(written(card()).bytes)].map(([name, bytes]) => ({ name, bytes }));
}

interface Manifest {
  version: number;
  extra?: number;
  design: { path: string; sha256: string; size: number; embedded: string[] };
  assets: Array<{ path: string; sha256: string; size: number }>;
}

/** The same package with its manifest changed by `edit`. */
function withManifest(edit: (manifest: Manifest) => unknown, entries = parts()): Buffer {
  return rawZip(
    entries.map((entry) => {
      if (entry.name !== 'manifest.json') return entry;
      const manifest = JSON.parse(Buffer.from(entry.bytes).toString());
      edit(manifest);
      return { ...entry, bytes: text.encode(JSON.stringify(manifest)) };
    }),
  );
}

describe('canvas package', () => {
  it('reads back the design it wrote, assets as files, byte for byte', () => {
    const document = parsed(card());
    const { bytes } = written(document);
    const names = [...entriesOf(bytes).keys()];
    expect(names).toEqual([
      `assets/${sha(Buffer.from(PNG, 'base64'))}.png`,
      'design.akdesign',
      'manifest.json',
    ]);
    expect(
      Buffer.from(entriesOf(bytes).get('design.akdesign') as Uint8Array).toString(),
    ).not.toContain(PNG);
    const read = readDesignPackage(bytes);
    expect(read.ok && serializeDesign(read.document)).toBe(serializeDesign(document));
    expect(read.ok && read.history).toEqual([]);
  });

  it('gives equal bytes for equal designs, however they were built', () => {
    const document = card();
    const reordered = {
      ...document,
      nodes: Object.fromEntries(Object.entries(document.nodes).reverse()),
    };
    expect(Buffer.from(written(reordered).bytes)).toEqual(Buffer.from(written(document).bytes));
    const header = Buffer.from(written(document).bytes);
    expect([header.readUInt16LE(10), header.readUInt16LE(12)]).toEqual([0, 0x21]);
  });

  it('keeps base64 that would not re-encode to itself inside the design file', () => {
    const document = card();
    const other = gif('a');
    // Same bytes, another spelling: the unused low bits of the last character are set.
    const bytes = Buffer.from(other.data, 'base64');
    expect(bytes.length % 3).toBe(1);
    const odd = `${other.data.slice(0, -3)}${String.fromCharCode(other.data.charCodeAt(other.data.length - 3) + 1)}==`;
    expect(Buffer.from(odd, 'base64')).toEqual(bytes);
    document.assets = { ...document.assets, odd: { ...other, data: odd } };
    document.nodes.photo = { ...document.nodes.photo, asset: 'odd' } as never;
    const source = parsed(document);
    const read = readDesignPackage(written(source).bytes);
    expect(read.ok && read.document.assets?.odd?.data).toBe(odd);
  });

  it('leaves history out unless asked, and restores its assets when asked', () => {
    const before = card();
    before.assets = { old: gif('SECRET-PIXELS') };
    before.nodes.title = { ...before.nodes.title, text: 'SECRET-DRAFT-WORDING' } as never;
    before.nodes.photo = { ...before.nodes.photo, asset: 'old' } as never;
    const old = parsed(before);
    const revision = {
      id: 'r1',
      documentId: old.id,
      parent: null,
      hash: designHash(old),
      actor: { kind: 'person' as const, name: 'An' },
      at: '2026-01-01T00:00:00Z',
      message: 'first pass',
    };
    const history = [{ revision, load: () => old }];

    const plain = Buffer.from(written(card(), { history }).bytes);
    for (const secret of ['SECRET-PIXELS', 'SECRET-DRAFT-WORDING', 'first pass'])
      expect(plain.includes(secret)).toBe(false);

    const full = written(card(), { history, includeHistory: true });
    for (const secret of ['SECRET-DRAFT-WORDING', 'first pass'])
      expect(Buffer.from(full.bytes).includes(secret)).toBe(true);
    expect(full.revisions).toBe(1);
    expect(full.diagnostics.map((d) => d.message).join()).toContain('may be private');
    const read = readDesignPackage(full.bytes);
    if (!read.ok) throw new Error(JSON.stringify(read.diagnostics));
    expect(read.history).toHaveLength(1);
    expect(read.history[0]?.revision).toEqual(revision);
    const version = read.history[0]?.load() as DesignDocument;
    expect(version.assets?.old).toEqual(old.assets?.old);
    expect(serializeDesign(version)).toBe(serializeDesign(old));
    expect(read.document.assets?.old).toBeUndefined();
  });

  it('refuses a version that is not of this design or not what its record says', () => {
    const document = parsed(card());
    const revision = {
      id: 'r1',
      documentId: document.id,
      parent: null,
      hash: 'd-wrong',
      actor: { kind: 'agent' as const },
      at: '2026-01-01T00:00:00Z',
    };
    const result = writeDesignPackage(document, {
      includeHistory: true,
      history: [{ revision, load: () => document }],
    });
    expect(result.ok).toBe(false);
  });

  it('says what a package does not carry', () => {
    const document = card();
    const { data: _, ...bare } = document.assets?.img ?? gif('none');
    document.assets = { img: bare as never };
    const messages = written(document)
      .diagnostics.map((d) => d.message)
      .join();
    expect(messages).toContain('not complete offline');
    expect(messages).toContain('widget layer');
    const read = readDesignPackage(written(document).bytes);
    expect(read.ok && read.document.assets?.img?.data).toBeUndefined();
  });

  it('accepts a package zipped again with deflate', () => {
    const zipped = rawZip(parts().map((entry) => ({ ...entry, deflate: true })));
    expect(readDesignPackage(zipped).ok).toBe(true);
  });

  it.each([
    ['../evil', 'unexpected entry'],
    ['/etc/passwd', 'unexpected entry'],
    ['assets/../../x.png', 'unexpected entry'],
    ['assets\\x.png', 'unexpected entry'],
    ['__proto__', 'unexpected entry'],
    ['history/1.akdesign', 'unexpected entry'],
    ['notes.txt', 'unexpected entry'],
    ['design.akdesign', 'two entries'],
    ['DESIGN.akdesign', 'two entries'],
  ])('refuses the entry name %s', (name, why) => {
    expect(refusal(rawZip([...parts(), { name, bytes: text.encode('x') }]))).toContain(why);
  });

  it.each([
    ['a symbolic link', { unixMode: 0o120777 }, 'symbolic link'],
    ['a device', { unixMode: 0o020666 }, 'not a regular file'],
    ['encryption', { flags: 1 }, 'encrypted'],
    ['another compression', { method: 12 }, 'compression 12'],
    ['a wrong checksum', { crc: 1 }, 'checksum'],
    ['another name in its local header', { localName: 'design.akdesigm' }, 'another name'],
    ['a size beyond the cap', { size: CANVAS_IO_LIMITS.documentBytes + 1 }, 'declares more'],
    ['a stored size that lies', { size: 3 }, 'sizes'],
    ['a deflated size that lies', { deflate: true, size: 3 }, 'declared size'],
    ['a deflated size too large', { deflate: true, size: 1_000_000 }, 'not the size'],
  ])('refuses %s', (_, change, why) => {
    const entries = parts().map((entry) =>
      entry.name === 'design.akdesign' ? { ...entry, ...change } : entry,
    );
    expect(refusal(rawZip(entries))).toContain(why);
  });

  it('refuses a bomb by its declared size, and a lying one at its cap', () => {
    const zeros = new Uint8Array(CANVAS_IO_LIMITS.manifestBytes + 1);
    expect(refusal(rawZip([{ name: 'manifest.json', bytes: zeros, deflate: true }]))).toContain(
      'declares more',
    );
    // Declares 10 bytes and holds megabytes: inflation stops at what was declared.
    const liar = rawZip([{ name: 'manifest.json', bytes: zeros, deflate: true, size: 10 }]);
    expect(refusal(liar)).toContain('does not inflate');
    const many = ['0001', '0002', '0003', '0004', '0005'].map((n) => ({
      name: `history/${n}.akdesign`,
      bytes: new Uint8Array(1),
      size: CANVAS_IO_LIMITS.documentBytes,
      deflate: true,
    }));
    expect(refusal(rawZip(many))).toContain('the entries declare more');
  });

  it('refuses an entry that lies inside another', () => {
    // The first entry's data is itself a whole local record for the second.
    const name = 'history/0001.akdesign';
    const bytes = text.encode('x');
    const record = rawZip([{ name, bytes }]).subarray(0, 30 + name.length + bytes.length);
    const outer = 'manifest.json';
    const zip = rawZip([
      { name: outer, bytes: record },
      { name, bytes, offset: 30 + outer.length },
    ]);
    expect(refusal(zip)).toContain('overlaps');
  });

  it('refuses too many entries and zip64', () => {
    expect(refusal(rawZip(parts(), { count: CANVAS_IO_LIMITS.packageEntries + 1 }))).toContain(
      'entries',
    );
    expect(refusal(rawZip(parts(), { count: 0xffff }))).toContain('zip64');
  });

  it('refuses a file cut anywhere and one that is not a zip', () => {
    const { bytes } = written(card());
    for (let length = 0; length < bytes.length; length += 97)
      expect(readDesignPackage(bytes.subarray(0, length)).ok).toBe(false);
    expect(readDesignPackage(bytes.subarray(0, bytes.length - 1)).ok).toBe(false);
    expect(refusal(text.encode('{"format":"akdesign"}'))).toContain('zip');
    expect(refusal(Buffer.concat([Buffer.from('MZ'), bytes]))).toContain('PACKAGE_PARSE');
  });

  it('checks the manifest against the entries', () => {
    expect(refusal(rawZip(parts().filter((e) => e.name !== 'manifest.json')))).toContain(
      'no manifest',
    );
    expect(refusal(withManifest((m) => (m.design.sha256 = '0'.repeat(64))))).toContain('hash');
    expect(refusal(withManifest((m) => (m.extra = 1)))).toContain('manifest');
    expect(refusal(withManifest((m) => (m.version = 2)))).toContain('version');
    expect(refusal(withManifest((m) => (m.assets = [])))).toContain('is missing');
    expect(refusal(withManifest((m) => (m.design.embedded = [])))).toContain('no design uses');
    expect(refusal(withManifest((m) => m.design.embedded.push('img')))).toContain(
      'does not expect',
    );
    expect(refusal(withManifest((m) => (m.design.embedded = ['constructor'])))).toContain(
      'does not expect',
    );
    const unlisted = rawZip([
      ...parts(),
      { name: `assets/${'0'.repeat(64)}.png`, bytes: text.encode('x') },
    ]);
    expect(refusal(unlisted)).toContain('not listed');
    const raw = parts().map((e) =>
      e.name === 'manifest.json' ? { ...e, bytes: text.encode('{"__proto__":{}}') } : e,
    );
    expect(refusal(rawZip(raw))).toContain('manifest');
  });

  it('checks asset bytes against their name and the design', () => {
    const swapped = parts().map((e) =>
      e.name.startsWith('assets/') ? { ...e, bytes: Buffer.from('not the image') } : e,
    );
    expect(refusal(rawZip(swapped))).toContain('PACKAGE_INTEGRITY');
    // A file that is honestly named and listed, but is not an image.
    const bytes = Buffer.from('not the image');
    const name = `assets/${sha(bytes)}.png`;
    const renamed = parts().map((e) => (e.name.startsWith('assets/') ? { name, bytes } : e));
    const zip = withManifest((m) => {
      m.assets = [{ path: name, sha256: sha(bytes), size: bytes.length }];
    }, renamed);
    expect(refusal(zip)).toContain('is missing');
  });

  it('gives the design diagnostics for a design entry that is not valid', () => {
    const bytes = text.encode('{"format":"akdesign","version":99}');
    const zip = withManifest(
      (m) => {
        m.design = {
          path: 'design.akdesign',
          sha256: sha(bytes),
          size: bytes.length,
          embedded: [],
        };
        m.assets = [];
      },
      parts()
        .filter((e) => !e.name.startsWith('assets/'))
        .map((e) => (e.name === 'design.akdesign' ? { ...e, bytes } : e)),
    );
    expect(refusal(zip)).toContain('DESIGN_VERSION');
  });

  it('sorts entries whatever order they are given in', () => {
    const a = { name: 'a', bytes: text.encode('1') };
    const b = { name: 'b', bytes: text.encode('2') };
    expect(writeZip([b, a])).toEqual(writeZip([a, b]));
  });
});
