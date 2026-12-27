import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
  chartSeries,
  crc32,
  missingRelationships,
  packageProblems,
  packageText,
  sheetCells,
  slideParts,
  slideShapes,
  unzip,
  xmlParts,
  // @ts-expect-error -- plain ESM script without type declarations
} from '../../scripts/deck-matrix-pptx.mjs';
import {
  baselineRecord,
  buildRows,
  CATALOGUE,
  GENERATED,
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
const OTHER = `sha256:${'b'.repeat(64)}`;
const generated: Record<string, string[]> = GENERATED;
const hashes = (names: string[]) => Object.fromEntries(names.map((name) => [name, HASH]));
const filesOf = (row: string) =>
  hashes(generated[CATALOGUE.find((e: { id: string }) => e.id === row)?.file] as string[]);
const context = {
  files: hashes(Object.values(generated).flat()),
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
  files: filesOf(row),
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
    ['another result', { result: 'ok' }, /exactly pass or fail/],
    ['one hash instead of the files', { files: HASH }, /must map/],
    ['a missing language', { files: { 'matrix-en.pptx': HASH } }, /lacks .*matrix-vi\.pptx/],
    [
      'a file of the other kind',
      { files: { ...filesOf('manual.keynote-macos'), 'matrix-en.html': HASH } },
      /not a file of/,
    ],
    [
      'a short hash',
      { files: { ...filesOf('manual.keynote-macos'), 'matrix-vi.pptx': 'sha256:abc' } },
      /matrix-vi\.pptx must be sha256/,
    ],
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
    [
      'one file of another build',
      { files: { ...filesOf('manual.keynote-macos'), 'matrix-vi-notes.pptx': OTHER } },
      /stale: matrix-vi-notes\.pptx/,
    ],
  ])('refuses %s', (_name, change, reason) => {
    const result = refused(change);
    expect(result.status).toBe('manual-pending');
    expect(result.reason).toMatch(reason);
  });

  it('refuses a screenshot that is absent or not an image', () => {
    expect(row([run], { readImage: () => undefined }).reason).toMatch(/not in the repository/);
    expect(row([run], { readImage: () => Buffer.from('text') }).reason).toMatch(/not an image/);
    // A run that generated only some of the files signs nothing.
    expect(row([run], { files: hashes(['matrix-en.pptx']) }).reason).toMatch(/stale/);
  });

  it('keeps a row open while a failure is recorded', () => {
    expect(row([{ ...run, result: 'fail' }, run]).status).toBe('fail');
    const stale = { ...run, result: 'fail', files: { 'matrix-en.pptx': OTHER } };
    const open = row([run, stale]);
    expect(open.status).toBe('manual-pending');
    expect(open.reason).toMatch(/recorded failure/);
  });

  it.each([['Failed'], [' fail'], ['FAIL'], ['ok'], ['not pass'], [false], [undefined], ['']])(
    'keeps a row open over an entry with result %j',
    (result) => {
      for (const entry of [
        { ...run, result },
        { row: run.row, result },
      ]) {
        for (const runs of [
          [run, entry],
          [entry, run],
        ]) {
          const open = row(runs);
          expect(open.status).toBe('manual-pending');
          expect(open.reason).toMatch(/must be exactly pass or fail/);
        }
      }
    },
  );

  it('refuses a run for a row that does not exist', () => {
    expect(() => row([{ ...run, row: 'manual.keynote' }])).toThrow(/no manual row/);
    expect(refuseRun(null, context)).toMatch(/not a mapping/);
  });

  it('reads the fenced block only, and the committed entries are well formed', () => {
    const block = (body: string) => `text\n\`\`\`yaml deck-manual-runs\n${body}\n\`\`\`\n`;
    expect(signedRuns(block('- row: manual.ios'))).toEqual([{ row: 'manual.ios' }]);
    expect(signedRuns('```yaml\n- row: manual.ios\n```\n')).toEqual([]);
    expect(signedRuns(block(''))).toEqual([]);
    for (const body of ['[]\n- row: manual.ios', 'row: manual.ios', '- row: [']) {
      expect(() => signedRuns(block(body))).toThrow(/docs\/deck-manual-runs\.md.*\[\] line/s);
    }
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
    expect(text).not.toContain('To sign');
  });

  it('shows the files of a signed run ready to copy', () => {
    const artifact = { commit: 'abc', rows: rows([]), metrics: {}, files: context.files };
    const block = /```yaml\n {2}files:\n([\s\S]*?)```/.exec(toMarkdown(artifact))?.[0] ?? '';
    const entry = { ...signed('manual.ios'), files: undefined };
    const yaml = `- row: manual.ios\n${block.replace(/```(yaml)?\n?/g, '')}`;
    const [copied] = signedRuns(`\`\`\`yaml deck-manual-runs\n${yaml}\`\`\`\n`);
    expect(malformedRun({ ...entry, files: copied.files }, context.now)).toBeUndefined();
  });
});

const METRIC_VALUES = {
  htmlBytes: 1000,
  pptxBytes: 2000,
  repairPasses: 1,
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

  it('judges repair passes on every machine, including a different processor', () => {
    for (const machine of ['here', 'there']) {
      expect(compare({}, machine).evidence).toContain('repairPasses 1 -> 1');
      expect(compare({ repairPasses: 2 }, machine)).toMatchObject({
        status: 'fail',
        reason: 'regressed: repairPasses 1 -> 2',
      });
    }
  });

  it('needs a positive whole pass count from both runs', () => {
    const blocked = { status: 'blocked', reason: 'not comparable: repairPasses' };
    for (const repairPasses of [null, undefined, 0, 0.5, '1']) {
      expect(compare({ repairPasses })).toMatchObject(blocked);
      const prior = { ...METRIC_VALUES, repairPasses };
      expect(compare({}, 'here', { machine: 'here', metrics: prior })).toMatchObject(blocked);
    }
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

it('asks the manual runs for as many pages as the fixture prints', () => {
  const doc = readFileSync(new URL('../../docs/deck-manual-runs.md', import.meta.url), 'utf8');
  const { deck } = validateDeck(readFileSync(fixtureUrl('en'), 'utf8'));
  const printed = (deck?.slides ?? []).filter(
    (slide: { hidden?: boolean }) => !slide.hidden,
  ).length;
  const counts = [...doc.matchAll(/(\d+) pages/g)].map((match) => Number(match[1]));
  expect(counts.length).toBeGreaterThan(1);
  expect(new Set(counts)).toEqual(new Set([printed]));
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

  /** What a suite that ran everything records; the script measures the baseline itself. */
  const measuredRows = () =>
    allPassing().filter((record: { id: string }) => record.id !== 'perf.baseline');

  /** Run the script against an empty tree with a suite that only writes records. */
  function matrix(
    argv: string[],
    metrics: object = METRIC_VALUES,
    status = 0,
    records: object[] = measuredRows(),
  ) {
    tree();
    let ran = false;
    const run = ({ rowsDir }: { rowsDir: string }) => {
      ran = true;
      for (const record of records) {
        appendFileSync(join(rowsDir, 'rows.jsonl'), `${JSON.stringify(record)}\n`);
      }
      for (const [name, value] of Object.entries(metrics)) {
        appendFileSync(join(rowsDir, 'metrics.jsonl'), `${JSON.stringify({ name, value })}\n`);
      }
      return { status };
    };
    messages.length = 0;
    const code = main(['--out', 'out', ...argv], { root: tree(), run, log });
    return { code, ran };
  }

  it('fails a run in which an automated row recorded nothing, naming it', () => {
    expect(matrix([], METRIC_VALUES, 0, []).code).toBe(1);
    expect(messages.join('\n')).toMatch(/blocked rows: .*playback\.keyboard/);
    expect(matrix([], METRIC_VALUES, 0, measuredRows().slice(1)).code).toBe(1);
    // With every other row proved, the missing baseline alone does not fail.
    expect(matrix([]).code).toBe(0);
  });

  const baselineFile = () => join(root, 'docs/artifacts/deck-matrix.baseline.json');
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: tree(), stdio: 'pipe' },
    );
  const commitBaseline = () => {
    if (!existsSync(join(tree(), '.git'))) git('init', '-q');
    git('add', 'docs/artifacts/deck-matrix.baseline.json');
    git('commit', '-q', '-m', 'baseline');
  };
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

  it.each([
    ['a changed file', () => writeFileSync(join(tree(), 'source.txt'), 'two'), 'source.txt'],
    ['a new file', () => writeFileSync(join(tree(), 'extra.txt'), 'x'), 'extra.txt'],
  ])('fails --require on a commit with %s, naming it', (_what, change, path) => {
    writeFileSync(join(tree(), 'source.txt'), 'one');
    writeFileSync(join(tree(), '.gitignore'), 'out/\n');
    git('init', '-q');
    git('add', 'source.txt', '.gitignore');
    git('commit', '-q', '-m', 'source');
    matrix(['--require=P1']);
    expect(messages.join('\n')).not.toContain('uncommitted');
    change();
    expect(matrix(['--require=P1']).code).toBe(1);
    expect(messages.join('\n')).toMatch(/--require needs a committed tree.*uncommitted/s);
    expect(messages.join('\n')).toContain(path);
    // Without --require the run still records the state and passes.
    expect(matrix([]).code).toBe(0);
  });

  it('fails --require when the commit cannot be read', () => {
    expect(matrix(['--require=P1']).code).toBe(1);
    expect(messages.join('\n')).toContain('--require needs a committed tree: no commit');
  });

  it('keeps failing a regression until the baseline is updated on purpose', () => {
    mkdirSync(join(tree(), 'docs/artifacts'), { recursive: true });
    writeFileSync(
      baselineFile(),
      JSON.stringify({ machine: machineKind(), metrics: METRIC_VALUES }),
    );
    commitBaseline();
    const before = written();
    const worse = { ...METRIC_VALUES, htmlBytes: 1500 };
    expect(matrix([], worse).code).toBe(1);
    expect(matrix([], worse).code).toBe(1);
    expect(written()).toBe(before);
    matrix(['--update-baseline'], worse);
    expect(JSON.parse(written()).metrics.htmlBytes).toBe(1500);
    // Written but not committed, it does not count and the tree reads as changed.
    expect(matrix([], worse).code).toBe(1);
    const artifact = () => JSON.parse(readFileSync(join(root, 'out/deck-matrix.json'), 'utf8'));
    expect(artifact().commit).toMatch(/-dirty$/);
    commitBaseline();
    expect(matrix([], worse).code).toBe(0);
  });

  it.each(['missing', 'blocked', 'fail'])(
    'does not create or replace a baseline when an automated result is %s',
    (outcome) => {
      const [first, ...rest] = measuredRows();
      const records =
        outcome === 'missing' ? rest : [...rest, { ...first, status: outcome, reason: 'test' }];
      const update = () => matrix(['--update-baseline'], METRIC_VALUES, 0, records);
      expect(update().code).toBe(1);
      expect(existsSync(baselineFile())).toBe(false);

      // A complete run can set a baseline while manual sign-off is pending.
      expect(matrix(['--update-baseline'], { ...METRIC_VALUES, htmlBytes: 900 }).code).toBe(0);
      commitBaseline();
      const before = written();
      // The comparison now fails too. Only the comparison may be set aside.
      expect(update().code).toBe(1);
      expect(written()).toBe(before);
      expect(messages.join('\n')).toContain('baseline not updated');
    },
  );

  it('has no baseline until one is committed', () => {
    matrix(['--update-baseline']);
    matrix([]);
    const list: Row[] = JSON.parse(readFileSync(join(root, 'out/deck-matrix.json'), 'utf8')).rows;
    expect(byKey(list, 'perf.baseline').status).toBe('blocked');
  });

  it('removes only the decks it generates, by name', () => {
    const files = join(tree(), 'out/files');
    mkdirSync(join(files, 'mine'), { recursive: true });
    for (const name of ['notes.txt', 'mine/keep.pptx', 'matrix-en.html', 'matrix-vi.pptx']) {
      writeFileSync(join(files, name), 'x');
    }
    expect(matrix([]).code).toBe(0);
    expect(existsSync(join(files, 'notes.txt'))).toBe(true);
    expect(existsSync(join(files, 'mine/keep.pptx'))).toBe(true);
    expect(existsSync(join(files, 'matrix-en.html'))).toBe(false);
    expect(existsSync(join(files, 'matrix-vi.pptx'))).toBe(false);
  });

  it.each(['files/matrix-en.pptx', 'files', 'deck-matrix.json'])(
    'refuses a link at %s and removes nothing',
    (at) => {
      const out = join(tree(), 'out');
      const elsewhere = join(tree(), 'elsewhere');
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, 'matrix-en.html'), 'x');
      writeFileSync(join(elsewhere, 'target'), 'x');
      mkdirSync(join(out, at === 'files' ? '' : 'files'), { recursive: true });
      if (at !== 'files') writeFileSync(join(out, 'files/matrix-en.html'), 'x');
      symlinkSync(at === 'files' ? elsewhere : join(elsewhere, 'target'), join(out, at));
      expect(matrix([])).toEqual({ code: 2, ran: false });
      expect(messages.join()).toContain('is a link or not');
      expect(readFileSync(join(elsewhere, 'target'), 'utf8')).toBe('x');
      expect(existsSync(join(out, 'files/matrix-en.html'))).toBe(true);
    },
  );

  it('refuses a directory where a deck belongs', () => {
    mkdirSync(join(tree(), 'out/files/matrix-en.pptx'), { recursive: true });
    expect(matrix([])).toEqual({ code: 2, ran: false });
  });

  it.each(['[]\n- row: manual.ios', '- row: manual.iphone'])(
    'stops on a signed runs block %j before the suite runs',
    (body) => {
      mkdirSync(join(tree(), 'docs'), { recursive: true });
      const doc = `\`\`\`yaml deck-manual-runs\n${body}\n\`\`\`\n`;
      writeFileSync(join(root, 'docs/deck-manual-runs.md'), doc);
      expect(matrix([])).toEqual({ code: 2, ran: false });
      expect(messages.join()).toContain('docs/deck-manual-runs.md');
    },
  );

  it('does not write a baseline from a failed or partial run', () => {
    expect(matrix(['--update-baseline'], METRIC_VALUES, 1).code).toBe(1);
    expect(matrix(['--update-baseline'], { htmlBytes: 1 }).code).toBe(1);
    for (const repairPasses of [null, 0, 0.5, '1']) {
      expect(matrix(['--update-baseline'], { ...METRIC_VALUES, repairPasses }).code).toBe(1);
    }
    expect(() => written()).toThrow();
  });
});

describe('landed features', () => {
  it('names only known features', () => {
    for (const name of LANDED) expect(Object.keys(FEATURES)).toContain(name);
  });

  it('lists every feature whose module is in the tree', () => {
    for (const [name, { module }] of Object.entries(
      FEATURES as Record<string, { module: string }>,
    )) {
      if (existsSync(module)) {
        expect(LANDED, `${module} is in the tree: add '${name}' to LANDED`).toContain(name);
      }
    }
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
  const OFFICE = 'application/vnd.openxmlformats-officedocument';
  const presentation = `<Override PartName="/ppt/presentation.xml" ContentType="${OFFICE}.presentationml.presentation.main+xml"/>`;
  const typesWith = (overrides: string) =>
    xml(
      `<Types><Default Extension="xml" ContentType="a"/><Default Extension="rels" ContentType="b"/><Default Extension="png" ContentType="c"/>${overrides}</Types>`,
    );
  const types = typesWith(presentation);
  const link = (type: string, target: string) =>
    `<Relationship Id="${type}" Type="x/${type}" Target="${target}"/>`;
  /** A theme and a master with its layout, the least a presentation needs. */
  const needed =
    link('theme', '/ppt/theme/theme1.xml') +
    link('slideMaster', '/ppt/slideMasters/slideMaster1.xml');
  const linked: [string, Buffer, 0 | 8][] = [
    ['ppt/theme/theme1.xml', xml('<t/>'), 0],
    ['ppt/slideMasters/slideMaster1.xml', xml('<m/>'), 0],
    [
      'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      xml(
        `<R>${link('theme', '../theme/theme1.xml')}${link('slideLayout', '../slideLayouts/slideLayout1.xml')}</R>`,
      ),
      0,
    ],
    ['ppt/slideLayouts/slideLayout1.xml', xml('<l/>'), 0],
    [
      'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      xml(`<R>${link('slideMaster', '../slideMasters/slideMaster1.xml')}</R>`),
      0,
    ],
  ];
  const good = (rel = 'ppt/presentation.xml') =>
    zip([
      ['[Content_Types].xml', types, 8],
      ['_rels/.rels', xml(`<R><Relationship Id="a" Target="${rel}"/></R>`), 0],
      ['ppt/presentation.xml', xml('<p:presentation><a b=">"/></p:presentation>'), 8],
      ['ppt/_rels/presentation.xml.rels', xml(`<R>${needed}</R>`), 0],
      ...linked,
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

  const deck = (body: string, rels: string, overrides: string) =>
    zip([
      ['[Content_Types].xml', typesWith(presentation + overrides), 8],
      ['_rels/.rels', xml('<R/>'), 0],
      ['ppt/presentation.xml', xml('<p/>'), 0],
      ['ppt/_rels/presentation.xml.rels', xml(`<R>${needed}</R>`), 0],
      ...linked,
      ['ppt/slides/slide1.xml', xml(body), 0],
      [
        'ppt/slides/_rels/slide1.xml.rels',
        xml(`<R>${rels}${link('slideLayout', '../slideLayouts/slideLayout1.xml')}</R>`),
        0,
      ],
      ['ppt/media/a.png', PNG, 0],
      ['ppt/charts/chart1.xml', xml('<c/>'), 0],
    ]);
  const typed =
    `<Override PartName="/ppt/slides/slide1.xml" ContentType="${OFFICE}.presentationml.slide+xml"/>` +
    `<Override PartName="/ppt/charts/chart1.xml" ContentType="${OFFICE}.drawingml.chart+xml"/>`;
  const rel = (id: string, type: string, target: string) =>
    `<Relationship Id="${id}" Type="x/${type}" Target="${target}"/>`;
  const body = '<a:blip r:embed="rId2"/><c:chart xmlns:c="c" r:id="rId3"/>';
  const rels =
    rel('rId2', 'image', '../media/a.png') + rel('rId3', 'chart', '../charts/chart1.xml');

  it('needs the specific type of slides, charts and the presentation', () => {
    expect(packageProblems(deck(body, rels, typed))).toEqual([]);
    expect(packageProblems(deck(body, rels, ''))).toEqual([
      'ppt/slides/slide1.xml is not declared as presentationml.slide+xml',
      'ppt/charts/chart1.xml is not declared as drawingml.chart+xml',
    ]);
  });

  it('resolves every reference to a relationship of the right kind', () => {
    const gone = packageProblems(deck(body.replace('rId2', 'rId9'), rels, typed));
    expect(gone).toEqual(['ppt/slides/slide1.xml: r:embed="rId9" has no relationship']);
    const swapped = body.replace('rId2', 'rId0').replace('rId3', 'rId2').replace('rId0', 'rId3');
    expect(packageProblems(deck(swapped, rels, typed))).toHaveLength(2);
  });

  const slideList = (order: string[]) => {
    const ids = order.map((id, i) => `<p:sldId id="${256 + i}" r:id="${id}"/>`).join('');
    return new Map([
      ['ppt/slides/slide1.xml', xml('<s/>')],
      ['ppt/slides/slide2.xml', xml('<s/>')],
      [
        'ppt/presentation.xml',
        xml(`<p:presentation><p:sldIdLst>${ids}</p:sldIdLst></p:presentation>`),
      ],
      [
        'ppt/_rels/presentation.xml.rels',
        xml(
          `<R>${rel('a', 'slide', 'slides/slide1.xml')}${rel('b', 'slide', 'slides/slide2.xml')}</R>`,
        ),
      ],
    ]);
  };

  it('takes slide order from the presentation, not from part names', () => {
    expect(slideParts(slideList(['b', 'a']))).toEqual([
      'ppt/slides/slide2.xml',
      'ppt/slides/slide1.xml',
    ]);
    expect(slideParts(slideList(['a']))).toEqual(['ppt/slides/slide1.xml']);
    expect(() => slideParts(slideList(['a', 'gone']))).toThrow(/gone/);
  });

  it('names each relationship a part type is missing', () => {
    const entries = new Map(
      [
        'ppt/presentation.xml',
        'ppt/slides/slide1.xml',
        'ppt/slideLayouts/slideLayout1.xml',
        'ppt/slideMasters/slideMaster1.xml',
        'ppt/notesSlides/notesSlide1.xml',
        'ppt/notesMasters/notesMaster1.xml',
      ].map((name) => [name, xml('<a/>')]),
    );
    expect(missingRelationships(entries)).toEqual([
      'ppt/presentation.xml has 0 slideMaster relationships, needs 1',
      'ppt/presentation.xml has 0 theme relationships, needs 1',
      'ppt/presentation.xml has 0 notesMaster relationships, needs 1',
      'ppt/slides/slide1.xml has 0 slideLayout relationships, needs 1',
      'ppt/slideLayouts/slideLayout1.xml has 0 slideMaster relationships, needs 1',
      'ppt/slideMasters/slideMaster1.xml has 0 theme relationships, needs 1',
      'ppt/slideMasters/slideMaster1.xml has 0 slideLayout relationships, needs at least 1',
      'ppt/notesSlides/notesSlide1.xml has 0 notesMaster relationships, needs 1',
      'ppt/notesSlides/notesSlide1.xml has 0 slide relationships, needs 1',
      'ppt/notesMasters/notesMaster1.xml has 0 theme relationships, needs 1',
    ]);
  });

  it('reads whether an element is hidden, and a table frame', () => {
    const table =
      '<p:graphicFrame><p:cNvPr id="3" name="t" hidden="1"/><p:xfrm><a:off x="5" y="6"/><a:ext cx="7" cy="8"/></p:xfrm></p:graphicFrame>';
    expect(slideShapes(table)).toEqual([
      { tag: 'graphicFrame', name: 't', box: { x: 5, y: 6, w: 7, h: 8 }, hidden: true },
    ]);
  });

  it('reads the chart caches, the workbook cells and the drawn shapes', () => {
    const reference = (element: string, cells: string, value: string) =>
      `<c:${element}><c:strRef><c:f>${cells}</c:f><c:pt idx="0"><c:v>${value}</c:v></c:pt></c:strRef></c:${element}>`;
    const series = `<c:ser>${reference('tx', 'B1', 'A &amp; B')}${reference('cat', 'A2', 'Q1')}${reference('val', 'B2', '12')}</c:ser>`;
    expect(chartSeries(series)).toEqual([
      {
        nameCells: 'B1',
        name: 'A & B',
        categoryCells: 'A2',
        categories: ['Q1'],
        valueCells: 'B2',
        values: [12],
      },
    ]);
    const cells = '<c r="B1" t="inlineStr"><is><t>n</t></is></c><c r="B2"><v>12</v></c>';
    expect(sheetCells(cells)).toEqual({ B1: 'n', B2: 12 });
    const picture =
      '<p:pic><p:cNvPr id="2" name="a"/><a:blip r:embed="rId2"/><a:off x="1" y="2"/><a:ext cx="3" cy="4"/></p:pic>';
    expect(slideShapes(picture)).toEqual([
      { tag: 'pic', name: 'a', box: { x: 1, y: 2, w: 3, h: 4 }, reference: 'rId2' },
    ]);
  });
});
