// The rules of the deck release matrix: which rows exist, how recorded evidence
// becomes a row status and when a milestone counts as ready. Nothing here runs a
// check, so nothing here can produce a pass.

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

const row = (id, mode, what, viewport) => ({
  id,
  milestone: 'P1',
  mode,
  what,
  ...(viewport ? { viewport } : {}),
});
const perViewport = (id, mode, what) =>
  Object.keys(VIEWPORTS).map((viewport) => row(id, mode, what, viewport));

export const CATALOGUE = [
  row('fixture.deterministic', 'node', 'The committed decks match their generator'),
  row('fixture.valid', 'node', 'Both decks validate strictly with no diagnostics'),
  row('fixture.coverage', 'node', 'Every layout, object, chart and shape kind is present'),
  row('edit.scoped-update', 'node', 'A scoped update keeps every other field and id byte-equal'),
  row('edit.locked-refused', 'node', 'A locked object refuses the update'),
  row('privacy.audience-projection', 'node', 'The audience copy holds no private string'),
  ...perViewport(
    'playback.offline',
    'browser',
    'Plays every visible slide with no request or error',
  ),
  ...perViewport(
    'playback.no-clipping',
    'browser',
    'No object is clipped and no picture is missing',
  ),
  row('playback.keyboard', 'browser', 'The whole deck is reachable by keyboard'),
  row('playback.static-no-script', 'browser', 'Every slide reads without script'),
  row('playback.reduced-motion', 'browser', 'Reduced motion leaves no animation running'),
  row(
    'playback.edited-reopen',
    'browser',
    'A hand edit and a scoped update both show after reopening',
  ),
  row('privacy.html', 'browser', 'The HTML holds no private string'),
  row('print.page-count', 'browser', 'The PDF has one page per visible slide'),
  row('print.pdf-privacy', 'browser', 'The PDF text holds no private string'),
  row('pptx.export', 'node', 'The deck exports to a package that passes integrity checks'),
  row('pptx.core-editable', 'node', 'Text, tables and charts are native objects, not pictures'),
  row('pptx.chart-data', 'node', 'Chart values and the embedded workbook match the deck'),
  row('pptx.notes-policy', 'node', 'Notes and hidden slides appear only when asked for'),
  row('pptx.privacy', 'node', 'The audience export holds no private string'),
  row('pptx.corrupt-refused', 'node', 'A damaged package fails the integrity check'),
  row('pptx.libreoffice-smoke', 'smoke', 'LibreOffice opens the export (not a PowerPoint result)'),
  row('perf.measured', 'browser', 'Startup, input latency, heap and sizes are recorded'),
  row('perf.baseline', 'node', 'No regression against the committed baseline'),
  row('suite.completed', 'node', 'The browser suite itself finished without a failure'),
  row('manual.powerpoint-windows', 'native-app', 'PowerPoint for Windows: open, edit, notes, save'),
  row('manual.powerpoint-macos', 'native-app', 'PowerPoint for macOS: open, edit, notes, save'),
  row('manual.keynote-macos', 'native-app', 'Keynote: open, edit, notes, export'),
  row('manual.safari-macos', 'device', 'Safari on macOS: playback and print'),
  row('manual.ios', 'device', 'Safari on an iPhone or iPad: touch playback'),
  row('manual.android', 'device', 'Chrome on an Android phone: touch playback'),
  row('manual.display-4k', 'device', 'A real 4K display or projector'),
  row('manual.presenter-hardware', 'device', 'Clicker and second screen'),
];

export const rowKey = (entry) =>
  entry.viewport ? `${entry.id}@${entry.viewport}` : String(entry.id);

/** The fields a signed manual run needs; see docs/deck-manual-runs.md. */
const SIGNED_FIELDS = ['row', 'app', 'version', 'os', 'fixtureHash', 'result', 'signer', 'date'];

/** Why a signed record does not count, or undefined when it does. */
export function refuseRun(run, { fixtureHash, fileExists }) {
  const missing = [...SIGNED_FIELDS, 'screenshot'].filter((key) => !run?.[key]);
  if (missing.length > 0) return `missing ${missing.join(', ')}`;
  if (!['pass', 'fail'].includes(run.result)) return 'result must be pass or fail';
  if (run.fixtureHash !== fixtureHash) return 'signed against different fixtures';
  if (!fileExists(run.screenshot)) return `screenshot ${run.screenshot} is not in the repository`;
  return undefined;
}

function automatedRow(records) {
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
  return { status: 'pass', evidence: [...new Set(passed.map((r) => r.evidence))].join('; ') };
}

/**
 * Turn the recorded results into one row per catalogue entry. A row nothing
 * reported on is blocked, and a native-app or device row stays manual-pending
 * until a complete signed run for the same fixtures exists.
 */
export function buildRows(records, { runs = [], fixtureHash = '', fileExists = () => false } = {}) {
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
  return CATALOGUE.map((entry) => {
    const { what: _what, ...base } = entry;
    if (!MANUAL_MODES.has(entry.mode)) {
      const result = automatedRow(byKey.get(rowKey(entry)) ?? []);
      if (result.reason === undefined) delete result.reason;
      return { ...base, ...result };
    }
    const mine = runs.filter((run) => run.row === entry.id);
    const valid = mine.filter((run) => !refuseRun(run, { fixtureHash, fileExists }));
    const run = valid.find((r) => r.result === 'fail') ?? valid.at(-1);
    if (run) {
      return {
        ...base,
        status: run.result,
        evidence: `${run.app} ${run.version}, ${run.os}, signed by ${run.signer} on ${run.date}; ${run.screenshot}`,
      };
    }
    const why = mine.length > 0 ? refuseRun(mine.at(-1), { fixtureHash, fileExists }) : undefined;
    return {
      ...base,
      status: 'manual-pending',
      evidence: '',
      reason: why ? `signed run not counted: ${why}` : 'needs a person; docs/deck-manual-runs.md',
    };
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

/** Sizes are deterministic; timings on a shared runner are only held to a wide bound. */
const LIMITS = { htmlBytes: 1.1, pptxBytes: 1.1, startupMs: 3, inputLatencyMs: 3, heapBytes: 1.5 };

/** The baseline row, from this run's metrics and the previously committed ones. */
export function baselineRecord(metrics, baseline) {
  const compared = Object.keys(LIMITS).filter(
    (name) => typeof metrics?.[name] === 'number' && baseline?.[name] > 0,
  );
  const id = 'perf.baseline';
  if (compared.length === 0) {
    return { id, status: 'blocked', reason: 'no measured baseline to compare with' };
  }
  const worse = compared.filter((name) => metrics[name] > baseline[name] * LIMITS[name]);
  const text = (name) => `${name} ${baseline[name]} -> ${metrics[name]}`;
  if (worse.length > 0) {
    return { id, status: 'fail', reason: `regressed: ${worse.map(text).join(', ')}` };
  }
  return { id, status: 'pass', evidence: compared.map(text).join(', ') };
}

const cell = (value) =>
  String(value ?? '')
    .replaceAll('|', '\\|')
    .replace(/\s+/g, ' ');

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
  return `${lines.join('\n')}\n`;
}
