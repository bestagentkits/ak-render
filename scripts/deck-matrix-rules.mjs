// The rules of the deck release matrix: which rows exist, how recorded evidence
// becomes a row status and when a milestone counts as ready. Nothing here runs a
// check, so nothing here can produce a pass.
import { posix } from 'node:path';

export const SCHEMA = 'ak-render.deck-matrix/v1';

export const MILESTONES = ['P1', 'P2', 'P3'];

export const STATUSES = ['pass', 'fail', 'blocked', 'manual-pending'];

export const VIEWPORTS = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
  mobile: { width: 390, height: 844 },
};

export const METRICS = [
  'startupMs',
  'inputLatencyMs',
  'heapBytes',
  'repairPasses',
  'htmlBytes',
  'pptxBytes',
];

/** Rows only a person with the app or the hardware can decide. */
const MANUAL_MODES = new Set(['native-app', 'device']);

const LANGS = ['en', 'vi'];

/** `langs` lists the languages that must each have recorded a pass. */
const row = (id, mode, what, extra = {}) => ({ id, milestone: 'P1', mode, what, ...extra });
const both = (id, mode, what, extra = {}) => row(id, mode, what, { ...extra, langs: LANGS });
const perViewport = (id, mode, what) =>
  Object.keys(VIEWPORTS).map((viewport) => both(id, mode, what, { viewport }));

/** `file` is what a person tests; `app` and `os` are what may sign the row. */
const manual = (id, mode, what, file, app, os) => row(id, mode, what, { file, app, os });
const BROWSERS = /chrome|chromium|safari|firefox|edge/i;
const ANY = /\w/;

export const CATALOGUE = [
  row('fixture.deterministic', 'node', 'The committed decks match their generator'),
  row('fixture.valid', 'node', 'Both decks validate strictly with no diagnostics'),
  row('fixture.coverage', 'node', 'Every layout, object, chart and shape kind is present'),
  row('edit.scoped-update', 'node', 'A scoped update keeps every other field and id byte-equal'),
  row('edit.locked-refused', 'node', 'A locked object refuses the update'),
  row('privacy.audience-projection', 'node', 'The audience copy holds no private string'),
  row('output.deterministic', 'node', 'The files a person signs come out the same twice'),
  ...perViewport(
    'playback.offline',
    'browser',
    'Plays every visible slide with its content shown and no request or error',
  ),
  ...perViewport(
    'playback.no-clipping',
    'browser',
    'No object or chart label is clipped and no picture is missing',
  ),
  both('playback.keyboard', 'browser', 'The deck is reachable forwards and back by keyboard'),
  both('playback.static-no-script', 'browser', 'Every slide reads without script'),
  both('playback.reduced-motion', 'browser', 'Reduced motion leaves content shown and still'),
  both('playback.edited-reopen', 'browser', 'A hand edit and a scoped update show after reopening'),
  both('privacy.html', 'browser', 'The HTML holds no private string'),
  both('print.page-count', 'browser', 'The PDF has one page per visible slide, with its title'),
  both('print.edited', 'browser', 'The PDF of the edited deck shows both edits'),
  both('print.pdf-privacy', 'browser', 'The PDF text holds no private string'),
  both('pptx.export', 'node', 'The deck exports to a package that passes integrity checks'),
  both('pptx.core-editable', 'node', 'Text, tables and charts are native objects, not pictures'),
  both('pptx.chart-data', 'node', 'Chart values and the embedded workbook match the deck'),
  both('pptx.edited', 'node', 'The PowerPoint file of the edited deck holds both edits'),
  both('pptx.notes-policy', 'node', 'Notes and hidden slides appear only when asked for'),
  both('pptx.privacy', 'node', 'The audience export holds no private string'),
  row('pptx.libreoffice-smoke', 'smoke', 'LibreOffice opens the export (not a PowerPoint result)'),
  row(
    'perf.measured',
    'browser',
    'Startup, input latency, heap, sizes and repair passes are recorded',
  ),
  row('perf.baseline', 'node', 'No regression against the committed baseline'),
  row('suite.completed', 'node', 'The browser suite itself finished without a failure'),
  ...[
    ['windows', 'PowerPoint for Windows', /windows/i],
    ['macos', 'PowerPoint for macOS', /mac/i],
  ].map(([name, label, os]) =>
    manual(
      `manual.powerpoint-${name}`,
      'native-app',
      `${label}: open, edit, notes, save`,
      'pptx',
      /powerpoint/i,
      os,
    ),
  ),
  manual(
    'manual.keynote-macos',
    'native-app',
    'Keynote: open, edit, export',
    'pptx',
    /keynote/i,
    /mac/i,
  ),
  manual(
    'manual.safari-macos',
    'device',
    'Safari on macOS: playback, print',
    'html',
    /safari/i,
    /mac/i,
  ),
  manual('manual.ios', 'device', 'Safari on an iPhone or iPad', 'html', /safari/i, /ios|ipados/i),
  manual('manual.android', 'device', 'Chrome on an Android phone', 'html', /chrome/i, /android/i),
  manual('manual.display-4k', 'device', 'A real 4K display or projector', 'html', BROWSERS, ANY),
  manual('manual.presenter-hardware', 'device', 'Clicker and second screen', 'html', BROWSERS, ANY),
];

export const rowKey = (entry) =>
  entry.viewport ? `${entry.id}@${entry.viewport}` : String(entry.id);

/** The fields a signed manual run needs; see docs/deck-manual-runs.md. */
const SIGNED_FIELDS = [
  'row',
  'app',
  'version',
  'os',
  'files',
  'result',
  'screenshot',
  'signer',
  'date',
];

export const SCREENSHOT_DIR = 'docs/artifacts/deck-manual';

/**
 * The decks a run generates, by the kind of manual row they are signed for. A
 * signed run names every file of its kind, so both languages and the copies
 * with speaker notes are tested.
 */
export const GENERATED = {
  html: ['matrix-en.html', 'matrix-vi.html'],
  pptx: ['matrix-en.pptx', 'matrix-en-notes.pptx', 'matrix-vi.pptx', 'matrix-vi-notes.pptx'],
};

const IMAGE_SIGNATURES = {
  png: [0x89, 0x50, 0x4e, 0x47],
  jpg: [0xff, 0xd8, 0xff],
  jpeg: [0xff, 0xd8, 0xff],
  webp: [0x52, 0x49, 0x46, 0x46],
};

const manualEntry = (id) => CATALOGUE.find((e) => e.id === id && MANUAL_MODES.has(e.mode));
const extensionOf = (path) => /\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '';

/** A real calendar date that has already begun somewhere on earth. */
function dateProblem(date, now) {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    return 'date must be a real YYYY-MM-DD date';
  }
  return time > now + 14 * 3_600_000 ? 'date is in the future' : undefined;
}

/** What is wrong with the entry as written, whatever build is being judged. */
export function malformedRun(run, now = Date.now()) {
  if (typeof run !== 'object' || run === null) return 'the entry is not a mapping';
  const missing = SIGNED_FIELDS.filter((key) => run[key] === undefined || run[key] === '');
  if (missing.length > 0) return `missing ${missing.join(', ')}`;
  const notText = SIGNED_FIELDS.filter(
    (key) => key !== 'files' && (typeof run[key] !== 'string' || !run[key].trim()),
  );
  if (notText.length > 0) return `${notText.join(', ')} must be text (quote it)`;
  if (typeof run.files !== 'object' || run.files === null || Array.isArray(run.files)) {
    return 'files must map each tested file name to its sha256';
  }
  const blank = Object.keys(run).filter((key) => /<[^>]*>/.test(JSON.stringify(run[key])));
  if (blank.length > 0) return `${blank.join(', ')} still holds a placeholder`;
  const entry = manualEntry(run.row);
  if (!entry) return `${run.row} is not a manual row`;
  if (!['pass', 'fail'].includes(run.result)) return 'result must be pass or fail';
  const names = GENERATED[entry.file];
  const absent = names.filter((name) => !Object.hasOwn(run.files, name));
  if (absent.length > 0) return `files lacks ${absent.join(', ')}`;
  const extra = Object.keys(run.files).filter((name) => !names.includes(name));
  if (extra.length > 0) return `files names ${extra.join(', ')}, not a file of ${run.row}`;
  const bad = names.filter((name) => !/^sha256:[0-9a-f]{64}$/.test(run.files[name]));
  if (bad.length > 0) return `files: ${bad.join(', ')} must be sha256:<64 hex>`;
  if (!entry.app.test(run.app)) return `${run.app} is not an application for ${run.row}`;
  if (!entry.os.test(run.os)) return `${run.os} is not a system for ${run.row}`;
  const path = posix.normalize(run.screenshot);
  if (!path.startsWith(`${SCREENSHOT_DIR}/`) || !(extensionOf(path) in IMAGE_SIGNATURES)) {
    return `screenshot must be an image in ${SCREENSHOT_DIR}/`;
  }
  return dateProblem(run.date, now);
}

/**
 * Why a signed record does not count, or undefined when it does. `files` maps
 * the names this run generated to their hashes; a signature for any other bytes
 * is stale. `readImage` returns the first bytes of a file in the repository.
 */
export function refuseRun(run, { files = {}, readImage = () => undefined, now } = {}) {
  const problem = malformedRun(run, now);
  if (problem) return problem;
  const path = posix.normalize(run.screenshot);
  const head = readImage(path);
  if (!head) return `screenshot ${path} is not in the repository`;
  const magic = IMAGE_SIGNATURES[extensionOf(path)];
  if (magic.some((byte, i) => head[i] !== byte)) return `screenshot ${path} is not an image`;
  const stale = GENERATED[manualEntry(run.row).file].filter(
    (name) => files[name] !== run.files[name],
  );
  return stale.length === 0
    ? undefined
    : `stale: ${stale.join(', ')} is not what this run generated`;
}

function automatedRow(entry, records) {
  const has = (status) => records.filter((record) => record.status === status);
  const [failed] = has('fail');
  if (failed) return { status: 'fail', evidence: failed.evidence ?? '', reason: failed.reason };
  const started = has('started').length;
  const finished = records.length - started;
  if (started > finished) {
    return { status: 'fail', evidence: '', reason: 'the check started and never finished' };
  }
  const [blocked] = has('blocked');
  if (blocked) return { status: 'blocked', evidence: '', reason: blocked.reason };
  const passed = has('pass');
  if (passed.length === 0 || passed.some((record) => !record.evidence)) {
    return { status: 'blocked', evidence: '', reason: 'no evidence recorded' };
  }
  const missing = (entry.langs ?? []).filter((lang) => !passed.some((r) => r.lang === lang));
  if (missing.length > 0) {
    return { status: 'blocked', evidence: '', reason: `no record for ${missing.join(', ')}` };
  }
  return { status: 'pass', evidence: [...new Set(passed.map((r) => r.evidence))].join('; ') };
}

/** A recorded failure always keeps the row open, whether or not it is complete. */
function manualRow(entry, runs, context) {
  const judged = runs
    .filter((run) => run.row === entry.id)
    .map((run) => ({ run, why: refuseRun(run, context) }));
  const signed = ({ app, version, os, signer, date, screenshot, files }) =>
    `${app} ${version}, ${os}, signed by ${signer} on ${date}; ${screenshot}; ${Object.entries(
      files,
    )
      .map(([name, hash]) => `${name} ${hash}`)
      .join(', ')}`;
  const failures = judged.filter(({ run }) => run.result === 'fail');
  // "Failed", "ok" or nothing at all may well be a failure, so it is not passed over.
  const unclear = judged.find(({ run }) => !['pass', 'fail'].includes(run.result));
  if (failures.length > 0) {
    const counted = failures.find(({ why }) => !why);
    if (counted) return { status: 'fail', evidence: signed(counted.run), reason: 'signed failure' };
    return {
      status: 'manual-pending',
      evidence: '',
      reason: `a recorded failure is open (entry not counted: ${failures[0].why})`,
    };
  }
  if (unclear) {
    const result = JSON.stringify(unclear.run.result) ?? 'missing';
    return {
      status: 'manual-pending',
      evidence: '',
      reason: `an entry has result ${result}; it must be exactly pass or fail, so correct or remove it`,
    };
  }
  const passed = judged.findLast(({ why }) => !why);
  if (passed) return { status: 'pass', evidence: signed(passed.run) };
  return {
    status: 'manual-pending',
    evidence: '',
    reason: judged.length
      ? `signed run not counted: ${judged.at(-1).why}`
      : 'needs a person; docs/deck-manual-runs.md',
  };
}

/** A mistyped row id must not make a recorded result disappear. */
export function strayRun(runs) {
  const at = runs.findIndex((run) => !manualEntry(run?.row));
  return at < 0 ? undefined : `signed run ${at + 1} is for no manual row: ${runs[at]?.row}`;
}

/**
 * Turn the recorded results into one row per catalogue entry. A row nothing
 * reported on is blocked, and a native-app or device row stays manual-pending
 * until a complete signed run for a file of this build exists.
 */
export function buildRows(records, { runs = [], ...context } = {}) {
  const known = new Map(CATALOGUE.map((entry) => [rowKey(entry), entry]));
  const byKey = new Map();
  for (const record of records) {
    const key = rowKey(record);
    const entry = known.get(key);
    if (!entry) throw new Error(`result for an unknown row: ${key}`);
    if (MANUAL_MODES.has(entry.mode)) {
      throw new Error(`automation cannot decide the manual row ${key}`);
    }
    byKey.set(key, [...(byKey.get(key) ?? []), record]);
  }
  const stray = strayRun(runs);
  if (stray) throw new Error(stray);
  return CATALOGUE.map((entry) => {
    const { what: _what, langs: _langs, file: _file, app: _app, os: _os, ...base } = entry;
    const result = MANUAL_MODES.has(entry.mode)
      ? manualRow(entry, runs, context)
      : automatedRow(entry, byKey.get(rowKey(entry)) ?? []);
    if (result.reason === undefined) delete result.reason;
    return { ...base, ...result };
  });
}

/** Ready only when the milestone has rows and every one of them passed. */
export function milestoneStatus(rows) {
  return Object.fromEntries(
    MILESTONES.map((milestone) => {
      const mine = rows.filter((entry) => entry.milestone === milestone);
      const open = mine.filter((entry) => entry.status !== 'pass').map(rowKey);
      return [milestone, { ready: mine.length > 0 && open.length === 0, rows: mine.length, open }];
    }),
  );
}

/** The slides a playback run did not get to. */
export const unmeasured = (slideIds, measured) => slideIds.filter((id) => !measured.has(id));

/**
 * Output sizes and repair passes are deterministic. Heap and timings are noisy.
 * Timings only mean something on the kind of machine that produced the baseline.
 */
const LIMITS = {
  htmlBytes: 1,
  pptxBytes: 1,
  repairPasses: 1,
  heapBytes: 1.5,
  startupMs: 3,
  inputLatencyMs: 3,
};
const TIMINGS = new Set(['startupMs', 'inputLatencyMs']);

export const BASELINE_METRICS = Object.keys(LIMITS);

/** The damaged fixture needs at least one complete repair pass. */
export function measuredMetric(name, value) {
  return (
    Number.isFinite(value) && value > 0 && (name !== 'repairPasses' || Number.isSafeInteger(value))
  );
}

/** The baseline row, from this run's metrics and the committed baseline file. */
export function baselineRecord(metrics, baseline, machine) {
  const id = 'perf.baseline';
  if (!baseline?.metrics) {
    return { id, status: 'blocked', reason: 'no committed baseline to compare with' };
  }
  const missing = BASELINE_METRICS.filter(
    (name) =>
      !measuredMetric(name, metrics?.[name]) || !measuredMetric(name, baseline.metrics[name]),
  );
  const present = BASELINE_METRICS.filter((name) => !missing.includes(name));
  const otherMachine = baseline.machine !== machine;
  const judged = present.filter((name) => !(otherMachine && TIMINGS.has(name)));
  const text = (name) => `${name} ${baseline.metrics[name]} -> ${metrics[name]}`;
  const worse = judged.filter((name) => metrics[name] > baseline.metrics[name] * LIMITS[name]);
  if (worse.length > 0) {
    return { id, status: 'fail', reason: `regressed: ${worse.map(text).join(', ')}` };
  }
  if (missing.length > 0) {
    return { id, status: 'blocked', reason: `not comparable: ${missing.join(', ')}` };
  }
  const skipped = present.filter((name) => !judged.includes(name));
  const note = skipped.length
    ? `; timings not judged, the baseline is from another kind of machine (${baseline.machine}): ${skipped.map(text).join(', ')}`
    : '';
  return { id, status: 'pass', evidence: `${judged.map(text).join(', ')}${note}` };
}

const cell = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replace(/\s+/g, ' ');

/** The `files` field of a signed run, ready to copy. */
function signingBlocks(files) {
  const rows = { html: 'Safari, phone, display and presenter', pptx: 'PowerPoint and Keynote' };
  const blocks = Object.entries(GENERATED)
    .filter(([, names]) => names.every((name) => files[name]))
    .flatMap(([kind, names]) => [
      '',
      `For the ${rows[kind]} rows:`,
      '',
      '```yaml',
      '  files:',
      ...names.map((name) => `    ${name}: ${files[name]}`),
      '```',
    ]);
  return blocks.length === 0 ? [] : ['', '## To sign a manual row', ...blocks];
}

export function toMarkdown(artifact) {
  const lines = [
    '# Deck release matrix',
    '',
    `Generated by \`pnpm deck:matrix\` at commit \`${artifact.commit}\`. Do not edit by hand.`,
    '',
    '| Milestone | Ready | Rows | Pass | Fail | Blocked | Manual pending |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const [name, state] of Object.entries(milestoneStatus(artifact.rows))) {
    const count = (status) =>
      artifact.rows.filter((r) => r.milestone === name && r.status === status).length;
    lines.push(
      `| ${name} | ${state.ready ? 'yes' : 'no'} | ${state.rows} | ${STATUSES.map(count).join(' | ')} |`,
    );
  }
  lines.push('', '| Row | Mode | Status | Evidence or reason |', '| --- | --- | --- | --- |');
  for (const entry of artifact.rows) {
    const note = entry.status === 'pass' ? entry.evidence : entry.reason;
    lines.push(`| ${rowKey(entry)} | ${entry.mode} | ${entry.status} | ${cell(note)} |`);
  }
  lines.push('', '| Metric | Value |', '| --- | --- |');
  for (const name of METRICS) {
    lines.push(`| ${name} | ${artifact.metrics[name] ?? 'not measured'} |`);
  }
  lines.push('', `Measured on: ${artifact.machine ?? 'unknown'}.`);
  lines.push('', '| Generated file | SHA-256 |', '| --- | --- |');
  const files = Object.entries(artifact.files ?? {});
  for (const [name, hash] of files) lines.push(`| ${name} | ${hash} |`);
  if (files.length === 0) lines.push('| none | the player and the export are not in this tree |');
  lines.push(...signingBlocks(artifact.files ?? {}));
  return `${lines.join('\n')}\n`;
}
