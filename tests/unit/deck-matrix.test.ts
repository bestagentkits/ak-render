import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { machineKind, main, parseOptions, signedRuns } from '../../scripts/deck-matrix.mjs';
// @ts-expect-error -- plain ESM script without type declarations
import { FEATURES, LANDED } from '../../scripts/deck-matrix-features.mjs';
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
  packageProblems,
  packageText,
  unzip,
  xmlParts,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-pptx.mjs';
import {
  baselineRecord,
  buildRows,
  CATALOGUE,
  malformedRun,
  milestoneStatus,
  refuseRun,
  rowKey,
  toMarkdown,
  unmeasured,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-rules.mjs';
import { validateDeck } from '../../src/deck/index.js';

type Row = { id: string; viewport?: string; mode: string; status: string; reason?: string };
const rows = (records: object[], options?: object): Row[] => buildRows(records, options);
const byKey = (list: Row[], key: string) => list.find((r) => rowKey(r) === key) as Row;
const isManual = (r: { mode: string }) => r.mode === 'native-app' || r.mode === 'device';

/** Every automated row passing in every language it asks for. */
const allPassing = () =>
  CATALOGUE.filter((entry: { mode: string }) => !isManual(entry)).flatMap(
    (entry: { id: string; viewport?: string; langs?: string[] }) =>
      (entry.langs ?? [undefined]).map((lang) => ({
        id: entry.id,
        viewport: entry.viewport,
        lang,
        status: 'pass',
        evidence: 'seen',
      })),
  );

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HASH = `sha256:${'a'.repeat(64)}`;
const context = {
  files: { 'matrix-en.html': HASH, 'matrix-en.pptx': HASH },
  readImage: () => PNG,
  now: Date.parse('2030-06-01T12:00:00Z'),
};

const APPS: Record<string, [app: string, os: string]> = {
  'manual.powerpoint-windows': ['Microsoft PowerPoint', 'Windows 11'],
  'manual.powerpoint-macos': ['Microsoft PowerPoint', 'macOS 15'],
  'manual.keynote-macos': ['Keynote', 'macOS 15'],
  'manual.safari-macos': ['Safari', 'macOS 15'],
  'manual.ios': ['Safari', 'iOS 18'],
  'manual.android': ['Chrome', 'Android 15'],
  'manual.display-4k': ['Chrome', 'Windows 11'],
  'manual.presenter-hardware': ['Chrome', 'macOS 15'],
};

const signed = (row: string) => ({
  row,
  app: APPS[row]?.[0],
  version: '1.0',
  os: APPS[row]?.[1],
  fileHash: HASH,
  result: 'pass',
  screenshot: 'docs/artifacts/deck-manual/shot.png',
  signer: 'Signer',
  date: '2030-05-31',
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
    const key = { id: 'perf.measured' };
    const status = (...records: object[]) =>
      byKey(rows(records.map((r) => ({ ...key, ...r }))), 'perf.measured').status;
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

  it('passes a language row only when every language recorded a pass', () => {
    const key = { id: 'privacy.html', status: 'pass', evidence: 'ok' };
    const one = byKey(rows([{ ...key, lang: 'en' }]), 'privacy.html');
    expect(one).toMatchObject({ status: 'blocked', reason: 'no record for vi' });
    const two = rows([
      { ...key, lang: 'en' },
      { ...key, lang: 'vi' },
    ]);
    expect(byKey(two, 'privacy.html').status).toBe('pass');
  });
});

describe('signed runs', () => {
  const run = signed('manual.keynote-macos');
  const row = (runs: object[], extra: object = {}) =>
    byKey(rows([], { ...context, ...extra, runs }), 'manual.keynote-macos');
  const refused = (change: object) => row([{ ...run, ...change }]);

  it('counts a complete run for a file of this build', () => {
    expect(row([run]).status).toBe('pass');
  });

  it.each([
    ['a placeholder', { version: '<exact version>' }, /placeholder/],
    ['a placeholder in an extra field', { notes: '<anything>' }, /placeholder/],
    ['a number', { version: 16 }, /must be text/],
    ['a blank', { signer: ' ' }, /must be text/],
    ['a missing field', { signer: '' }, /missing signer/],
    ['another result', { result: 'ok' }, /pass or fail/],
    ['a short hash', { fileHash: 'sha256:abc' }, /fileHash/],
    ['another application', { app: 'Microsoft PowerPoint' }, /not an application/],
    ['another system', { os: 'Windows 11' }, /not a system/],
    ['an impossible date', { date: '2030-02-30' }, /real/],
    ['a date in words', { date: 'today' }, /real/],
    ['a future date', { date: '2030-06-05' }, /future/],
    ['a screenshot elsewhere', { screenshot: 'README.md' }, /image in/],
    [
      'a path that leaves the folder',
      { screenshot: 'docs/artifacts/deck-manual/../../../shot.png' },
      /image in/,
    ],
    ['a text file', { screenshot: 'docs/artifacts/deck-manual/shot.md' }, /image in/],
    ['another build', { fileHash: `sha256:${'b'.repeat(64)}` }, /stale/],
  ])('refuses %s', (_name, change, reason) => {
    const result = refused(change);
    expect(result.status).toBe('manual-pending');
    expect(result.reason).toMatch(reason);
  });

  it('refuses a screenshot that is absent or not an image', () => {
    expect(row([run], { readImage: () => undefined }).reason).toMatch(/not in the repository/);
    expect(row([run], { readImage: () => Buffer.from('text') }).reason).toMatch(/not an image/);
    // A file of the other format does not sign this row.
    expect(row([run], { files: { 'matrix-en.html': HASH } }).reason).toMatch(/stale/);
  });

  it('keeps a row open while a failure is recorded', () => {
    expect(row([{ ...run, result: 'fail' }, run]).status).toBe('fail');
    const stale = { ...run, result: 'fail', fileHash: `sha256:${'b'.repeat(64)}` };
    for (const failure of [stale, { row: run.row, result: ' Failed' }]) {
      const open = row([run, failure]);
      expect(open.status).toBe('manual-pending');
      expect(open.reason).toMatch(/recorded failure/);
    }
  });

  it('refuses a run for a row that does not exist', () => {
    expect(() => row([{ ...run, row: 'manual.keynote' }])).toThrow(/no manual row/);
    expect(refuseRun(null, context)).toMatch(/not a mapping/);
  });

  it('reads the fenced block only, and the committed entries are well formed', () => {
    const block = (body: string) => `text\n\`\`\`yaml deck-manual-runs\n${body}\n\`\`\`\n`;
    expect(signedRuns(block('- row: manual.ios'))).toEqual([{ row: 'manual.ios' }]);
    expect(signedRuns('```yaml\n- row: manual.ios\n```\n')).toEqual([]);
    const doc = readFileSync('docs/deck-manual-runs.md', 'utf8');
    for (const entry of signedRuns(doc)) expect(malformedRun(entry)).toBeUndefined();
    const form = /^```yaml\n([\s\S]*?)^```/m.exec(doc)?.[1] ?? '';
    const [blank] = signedRuns(block(form));
    expect(malformedRun(blank)).toMatch(/placeholder/);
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
    const complete = rows(allPassing(), { ...context, runs });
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

const METRIC_VALUES = {
  htmlBytes: 1000,
  pptxBytes: 2000,
  heapBytes: 100,
  startupMs: 100,
  inputLatencyMs: 10,
};
const baseline = { machine: 'here', metrics: METRIC_VALUES };
const compare = (change: object, machine = 'here', against: object | undefined = baseline) =>
  baselineRecord({ ...METRIC_VALUES, ...change }, against, machine);

describe('baseline', () => {
  it('compares sizes strictly and timings with room', () => {
    expect(compare({}).status).toBe('pass');
    expect(compare({ htmlBytes: 1001 }).status).toBe('fail');
    expect(compare({ pptxBytes: 2001 }).status).toBe('fail');
    expect(compare({ heapBytes: 151 }).status).toBe('fail');
    expect(compare({ startupMs: 300 }).status).toBe('pass');
    expect(compare({ startupMs: 301 }).status).toBe('fail');
  });

  it('is blocked without a baseline or with a metric missing', () => {
    expect(baselineRecord(METRIC_VALUES, undefined, 'here').status).toBe('blocked');
    const missing = compare({ pptxBytes: null });
    expect(missing).toMatchObject({ status: 'blocked', reason: 'not comparable: pptxBytes' });
    expect(compare({}, 'here', { machine: 'here', metrics: {} }).status).toBe('blocked');
  });

  it('reports but does not judge timings from another kind of machine', () => {
    const other = compare({ startupMs: 900 }, 'there');
    expect(other.status).toBe('pass');
    expect(other.evidence).toContain('timings not judged');
    expect(compare({ htmlBytes: 1001 }, 'there').status).toBe('fail');
  });
});

describe('command line', () => {
  let root = '';
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = '';
  });

  const messages: string[] = [];
  const log = { log: (m: string) => messages.push(m), error: (m: string) => messages.push(m) };

  const tree = () => {
    if (!root) root = mkdtempSync(join(tmpdir(), 'deck-matrix-test-'));
    return root;
  };

  /** Run the script against an empty tree with a suite that only writes records. */
  function matrix(argv: string[], metrics: object = METRIC_VALUES, status = 0) {
    tree();
    let ran = false;
    const run = ({ rowsDir }: { rowsDir: string }) => {
      ran = true;
      for (const [name, value] of Object.entries(metrics)) {
        appendFileSync(join(rowsDir, 'metrics.jsonl'), `${JSON.stringify({ name, value })}\n`);
      }
      return { status };
    };
    messages.length = 0;
    const code = main(['--out', 'out', ...argv], { root: tree(), run, log });
    return { code, ran };
  }

  const baselineFile = () => join(root, 'docs/artifacts/deck-matrix.baseline.json');
  const written = () => readFileSync(baselineFile(), 'utf8');

  it.each([
    [['--requre', 'P1']],
    [['--require=P9']],
    [['--require']],
    [['P1']],
    [['--update-baseline=yes']],
  ])('stops on %j before anything runs', (argv) => {
    expect(matrix(argv)).toEqual({ code: 2, ran: false });
  });

  it('accepts both spellings of an option', () => {
    expect(parseOptions(['--require=P1']).require).toBe('P1');
    expect(parseOptions(['--require', 'P1']).require).toBe('P1');
  });

  it('fails a required milestone that is not ready', () => {
    expect(matrix([]).code).toBe(0);
    expect(matrix(['--require=P1'])).toEqual({ code: 1, ran: true });
  });

  it('keeps failing a regression until the baseline is updated on purpose', () => {
    mkdirSync(join(tree(), 'docs/artifacts'), { recursive: true });
    writeFileSync(
      baselineFile(),
      JSON.stringify({ machine: machineKind(), metrics: METRIC_VALUES }),
    );
    const before = written();
    const worse = { ...METRIC_VALUES, htmlBytes: 1500 };
    expect(matrix([], worse).code).toBe(1);
    expect(matrix([], worse).code).toBe(1);
    expect(written()).toBe(before);
    matrix(['--update-baseline'], worse);
    expect(JSON.parse(written()).metrics.htmlBytes).toBe(1500);
    expect(matrix([], worse).code).toBe(0);
  });

  it('does not write a baseline from a failed or partial run', () => {
    expect(matrix(['--update-baseline'], METRIC_VALUES, 1).code).toBe(1);
    expect(matrix(['--update-baseline'], { htmlBytes: 1 }).code).toBe(1);
    expect(() => written()).toThrow();
  });
});

describe('landed features', () => {
  it('names only known features', () => {
    for (const name of LANDED) expect(Object.keys(FEATURES)).toContain(name);
  });

  it('keeps the committed matrix in step with its data', () => {
    const read = (name: string) => readFileSync(`docs/artifacts/deck-matrix.${name}`, 'utf8');
    expect(read('md')).toBe(toMarkdown(JSON.parse(read('json'))));
  });

  it('notices a slide that was never measured', () => {
    expect(unmeasured(['a', 'b'], new Set(['a']))).toEqual(['b']);
    expect(unmeasured(['a'], new Set(['a']))).toEqual([]);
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
  const types = xml(
    '<Types><Default Extension="xml" ContentType="a"/><Default Extension="rels" ContentType="b"/></Types>',
  );
  const good = (rel = 'ppt/presentation.xml') =>
    zip([
      ['[Content_Types].xml', types, 8],
      ['_rels/.rels', xml(`<R><Relationship Id="a" Target="${rel}"/></R>`), 0],
      ['ppt/presentation.xml', xml('<p:presentation><a b=">"/></p:presentation>'), 8],
    ]);

  it('accepts an intact package and reads nested text', () => {
    expect(packageProblems(good())).toEqual([]);
    const outer = zip([['ppt/embeddings/book.xlsx', good(), 8]]);
    expect(packageText(outer)).toContain('<Types>');
    expect(xmlParts(outer).map(([name]: string[]) => name)).toContain(
      'ppt/embeddings/book.xlsx!ppt/presentation.xml',
    );
  });

  it('refuses truncated, damaged, dangling and untyped packages', () => {
    const bytes = good();
    expect(packageProblems(bytes.subarray(0, bytes.length - 30))).not.toEqual([]);
    const flipped = Buffer.from(bytes);
    const at = flipped.indexOf('<R><Rel');
    flipped[at] = 0x21;
    expect(packageProblems(flipped)).toEqual(['bad checksum: _rels/.rels']);
    expect(packageProblems(good('ppt/gone.xml'))).toEqual([
      '_rels/.rels points at a missing part: ppt/gone.xml',
    ]);
    expect(packageProblems(zip([['ppt/media/a.png', PNG, 0]]))).toContain(
      'no content type: ppt/media/a.png',
    );
    expect(() => unzip(Buffer.from('not a zip at all, far too plain'))).toThrow(/not a zip/);
  });

  it('reads chart caches', () => {
    const cache = '<c:val><c:numRef><c:pt idx="0"><c:v>12</c:v></c:pt></c:numRef></c:val>';
    expect(chartValues(cache + cache)).toEqual([[12], [12]]);
  });
});
