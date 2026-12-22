import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { signedRuns } from '../../scripts/deck-matrix.mjs';
import {
  buildFixture,
  FIXTURE_LANGS,
  FIXTURE_SLIDES,
  fixtureUrl,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-fixtures.mjs';
import {
  chartValues,
  crc32,
  isBalancedXml,
  packageProblems,
  packageText,
  unzip,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-pptx.mjs';
import {
  baselineRecord,
  buildRows,
  CATALOGUE,
  milestoneStatus,
  refuseRun,
  rowKey,
  toMarkdown,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-rules.mjs';
import { validateDeck } from '../../src/deck/index.js';

type Row = { id: string; viewport?: string; mode: string; status: string; reason?: string };
const rows = (records: object[], options?: object): Row[] => buildRows(records, options);
const byKey = (list: Row[], key: string) => list.find((r) => rowKey(r) === key) as Row;
const isManual = (r: { mode: string }) => r.mode === 'native-app' || r.mode === 'device';

/** Every automated row passing, which still leaves the manual rows open. */
const allPassing = () =>
  CATALOGUE.filter((entry: { mode: string }) => !isManual(entry)).map(
    (entry: { id: string; viewport?: string }) => ({
      id: entry.id,
      viewport: entry.viewport,
      status: 'pass',
      evidence: 'seen',
    }),
  );

const signed = (row: string) => ({
  row,
  app: 'App',
  version: '1',
  os: 'OS',
  fixtureHash: 'sha256:abc',
  result: 'pass',
  screenshot: 'shot.png',
  signer: 'Signer',
  date: '2000-01-01',
});

describe('fixtures', () => {
  it.each(FIXTURE_LANGS as string[])('%s is generated, strict-valid and 30 slides', (lang) => {
    const text = readFileSync(fixtureUrl(lang), 'utf8');
    expect(text).toBe(buildFixture(lang));
    const result = validateDeck(text, { strict: true });
    expect(result.diagnostics).toEqual([]);
    expect(result.deck?.slides).toHaveLength(FIXTURE_SLIDES);
  });
});

describe('row rules', () => {
  it('blocks a row nothing reported on', () => {
    const list = rows([]);
    for (const row of list) {
      expect(row.status).toBe(isManual(row) ? 'manual-pending' : 'blocked');
    }
  });

  it('keeps a missing feature blocked, with the reason', () => {
    const list = rows([{ id: 'pptx.export', status: 'blocked', reason: 'no export' }]);
    expect(byKey(list, 'pptx.export')).toMatchObject({ status: 'blocked', reason: 'no export' });
  });

  it('never passes a row without evidence, or one that did not finish', () => {
    const key = { id: 'playback.offline', viewport: '720p' };
    const status = (...records: object[]) =>
      byKey(rows(records.map((r) => ({ ...key, ...r }))), 'playback.offline@720p').status;
    expect(status({ status: 'pass' })).toBe('blocked');
    expect(status({ status: 'started' })).toBe('fail');
    expect(status({ status: 'started' }, { status: 'pass', evidence: 'ok' })).toBe('pass');
    expect(status({ status: 'pass', evidence: 'ok' }, { status: 'fail' })).toBe('fail');
    expect(status({ status: 'pass', evidence: 'ok' }, { status: 'blocked' })).toBe('blocked');
  });

  it('refuses unknown rows and automated claims about manual rows', () => {
    expect(() => rows([{ id: 'nope', status: 'pass' }])).toThrow(/unknown row/);
    expect(() => rows([{ id: 'manual.ios', status: 'pass', evidence: 'x' }])).toThrow(/manual/);
  });

  it('counts a manual run only when it is complete, current and backed by a file', () => {
    const context = { fixtureHash: 'sha256:abc', fileExists: () => true };
    const run = signed('manual.keynote-macos');
    const status = (change: object, extra = context) =>
      byKey(rows([], { ...extra, runs: [{ ...run, ...change }] }), 'manual.keynote-macos').status;
    expect(status({})).toBe('pass');
    expect(status({ result: 'fail' })).toBe('fail');
    expect(status({ signer: '' })).toBe('manual-pending');
    expect(status({ result: 'ok' })).toBe('manual-pending');
    expect(status({ fixtureHash: 'sha256:old' })).toBe('manual-pending');
    expect(status({}, { ...context, fileExists: () => false })).toBe('manual-pending');
    expect(refuseRun({}, context)).toContain('missing');
  });

  it('reads signed runs from the fenced block and ignores the blank form', () => {
    const doc = readFileSync('docs/deck-manual-runs.md', 'utf8');
    expect(signedRuns(doc)).toEqual([]);
    expect(signedRuns('```yaml deck-manual-runs\n- row: manual.ios\n```\n')).toEqual([
      { row: 'manual.ios' },
    ]);
  });
});

describe('milestone rules', () => {
  it('is never ready while a manual row is pending', () => {
    const state = milestoneStatus(rows(allPassing()));
    expect(state.P1.ready).toBe(false);
    expect(state.P1.open).toEqual(CATALOGUE.filter(isManual).map(rowKey));
  });

  it('is ready only when every row passed, and one open row undoes it', () => {
    const runs = CATALOGUE.filter(isManual).map((e: { id: string }) => signed(e.id));
    const context = { runs, fixtureHash: 'sha256:abc', fileExists: () => true };
    const complete = rows(allPassing(), context);
    expect(milestoneStatus(complete).P1).toMatchObject({ ready: true, open: [] });
    for (const status of ['fail', 'blocked', 'manual-pending']) {
      const changed = complete.map((r, i) => (i === 0 ? { ...r, status } : r));
      expect(milestoneStatus(changed).P1.ready, status).toBe(false);
    }
  });

  it('does not call a milestone without rows ready', () => {
    const state = milestoneStatus(rows(allPassing()));
    expect(state.P2).toMatchObject({ ready: false, rows: 0 });
    expect(state.P3.ready).toBe(false);
  });

  it('writes every row into the Markdown', () => {
    const list = rows([]);
    const text = toMarkdown({ commit: 'abc', rows: list, metrics: {} });
    for (const row of list) expect(text).toContain(`| ${rowKey(row)} |`);
    expect(text).toContain('not measured');
  });
});

describe('baseline', () => {
  it('is blocked without a baseline and fails on growth', () => {
    expect(baselineRecord({ htmlBytes: 100 }, undefined).status).toBe('blocked');
    expect(baselineRecord({ htmlBytes: 100 }, { htmlBytes: null }).status).toBe('blocked');
    expect(baselineRecord({ htmlBytes: 105 }, { htmlBytes: 100 }).status).toBe('pass');
    expect(baselineRecord({ htmlBytes: 111 }, { htmlBytes: 100 }).status).toBe('fail');
    expect(baselineRecord({ startupMs: 290 }, { startupMs: 100 }).status).toBe('pass');
    expect(baselineRecord({ startupMs: 301 }, { startupMs: 100 }).status).toBe('fail');
  });
});

/** A stored or deflated zip, enough to damage on purpose. */
function zip(files: [string, Buffer, 0 | 8][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data, method] of files) {
    const body = method === 8 ? deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc32(data), 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), body);
    central.push(head, Buffer.from(name));
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

describe('pptx integrity', () => {
  const xml = (text: string) => Buffer.from(`<?xml version="1.0"?>${text}`);
  const good = (rel = 'ppt/presentation.xml') =>
    zip([
      ['[Content_Types].xml', xml('<Types/>'), 8],
      ['_rels/.rels', xml(`<R><Relationship Id="a" Target="${rel}"/></R>`), 0],
      ['ppt/presentation.xml', xml('<p:presentation><a b=">"/></p:presentation>'), 8],
    ]);

  it('accepts an intact package and reads nested text', () => {
    expect(packageProblems(good())).toEqual([]);
    const outer = zip([['ppt/embeddings/book.xlsx', good(), 8]]);
    expect(packageText(outer)).toContain('<Types/>');
  });

  it('refuses truncated, damaged, dangling and malformed packages', () => {
    const bytes = good();
    expect(packageProblems(bytes.subarray(0, bytes.length - 30))).not.toEqual([]);
    const flipped = Buffer.from(bytes);
    const at = flipped.indexOf('<R><Rel');
    flipped[at] = 0x21;
    expect(packageProblems(flipped)).toEqual(['bad checksum: _rels/.rels']);
    expect(packageProblems(good('ppt/gone.xml'))).toEqual([
      '_rels/.rels points at a missing part: ppt/gone.xml',
    ]);
    expect(packageProblems(zip([['a.xml', xml('<a><b></a>'), 0]]))).toContain(
      'malformed XML: a.xml',
    );
    expect(() => unzip(Buffer.from('not a zip at all, far too plain'))).toThrow(/not a zip/);
  });

  it('checks XML nesting and reads chart caches', () => {
    expect(isBalancedXml('<a><b/></a>')).toBe(true);
    expect(isBalancedXml('<a></b>')).toBe(false);
    const cache = '<c:val><c:numRef><c:pt idx="0"><c:v>12</c:v></c:pt></c:numRef></c:val>';
    expect(chartValues(cache + cache)).toEqual([[12], [12]]);
  });
});
