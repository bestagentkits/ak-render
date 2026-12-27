#!/usr/bin/env node
// Local only. Build the checkout, exercise its public APIs and collect fresh evidence.
// A missing test, failed process or incomplete report never counts as a pass.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import {
  browserEvidence,
  decision,
  exchangeEvidence,
  profileEvidence,
  unitEvidence,
} from './canvas-matrix-checks.mjs';
import { browser, unit } from './canvas-matrix-suites.mjs';

if (process.argv.length > 2) throw new Error('Usage: pnpm canvas:matrix');
mkdirSync('out', { recursive: true });
const dir = mkdtempSync('out/canvas-matrix-');
console.log('Writing evidence to', dir);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const clean = () => !git('status', '--porcelain', '--untracked-files=normal');
const sha = git('rev-parse', 'HEAD');
const started = new Date().toISOString();
const initialClean = clean();
const rows = [];
const hashes = {};
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
function read(path) {
  const bytes = readFileSync(path);
  hashes[path] = digest(bytes);
  return JSON.parse(bytes);
}
const env = {
  node: process.version,
  system: [platform(), arch(), release()].join(' '),
  cpu: cpus()[0]?.model,
};
function record(name, status, evidence) {
  rows.push({ name, status, evidence });
  console.log(status, name, evidence);
}
async function check(name, inspect) {
  try {
    record(name, 'PASS', await inspect());
    return true;
  } catch (err) {
    record(name, 'FAIL', err.message.split('\n')[0].slice(0, 200));
    return false;
  }
}
function run(log, args, extra = {}) {
  const fd = openSync(join(dir, log), 'wx');
  const environment = {
    ...process.env,
    ...extra,
    RECORD_CANVAS_TEXT: '0',
    AK_RENDER_CHROMIUM: chromium.executablePath(),
  };
  delete environment.NO_COLOR;
  try {
    const proc = spawnSync(process.execPath, args, { env: environment, stdio: ['ignore', fd, fd] });
    if (proc.error) throw proc.error;
    assert.equal(proc.status, 0, `See ${log}`);
  } finally {
    closeSync(fd);
  }
}

let api;
const built = await check('Build and generated files', async () => {
  assert(process.env.npm_execpath, 'Run pnpm canvas:matrix');
  for (const command of ['build', 'canvas-runtime:check', 'canvas-fonts:check', 'editor:check']) {
    run(`${command.replace(':', '-')}.log`, [process.env.npm_execpath, 'run', command]);
  }
  api = await import('../dist/index.js');
  return 'Build, Canvas runtime, font metrics and page editor verified';
});
const browserReady = await check('Chromium', async () => {
  // Verify both the default Playwright shell and the full executable used by the CLI.
  for (const options of [{}, { executablePath: chromium.executablePath() }]) {
    const session = await chromium.launch(options);
    try {
      const actual = session.version();
      assert.match(actual, /^153\./);
      if (env.chromium) assert.equal(actual, env.chromium);
      env.chromium = actual;
    } finally {
      await session.close();
    }
  }
  return env.chromium;
});

const spike = 'experiments/canvas-openpencil/results/';
await check('P0 #249 #250 backend isolation', () => {
  const pkg = read('package.json');
  for (const key of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    assert(!Object.keys(pkg[key] ?? {}).some((name) => name.startsWith('@open-pencil/')));
  }
  assert(!pkg.files.some((path) => path.includes('experiments')));
  const { result } = read(`${spike}scenario.json`);
  assert.equal(result.lockedWrite, 'accepted');
  assert.equal(result.reopenDiff.idChanged, 1);
  assert.equal(read(`${spike}render-bench.json`).rows.length, 20);
  return 'Rejected model accepted a locked edit and changed one ID. ADR 0009 keeps AK commands and SVG';
});

if (built) {
  const { compile, parseDesign, serializeDesign } = api;
  await check('P1 #248 #255 native files', () => {
    const paths = [
      'studio/demo',
      'io/showcase',
      'libraries/shop/demo',
      'libraries/shop/shop-1',
      'libraries/shop/shop-2',
    ];
    for (const name of paths) {
      const path = `fixtures/canvas/${name}.akdesign`;
      const original = read(path);
      const loaded = parseDesign(JSON.stringify(original));
      assert(loaded.ok, path);
      const text = serializeDesign(loaded.document);
      assert.deepEqual(JSON.parse(text), original, path);
      const reopened = parseDesign(text);
      assert(reopened.ok, path);
      assert.equal(serializeDesign(reopened.document), text, path);
    }
    return '5 native designs, all fields retained and canonical bytes identical on reopen';
  });
  await check('P3 #264 unchanged page fixtures', async () => {
    const { EDITOR_RUNTIME } = await import('../dist/editor/editor-runtime.generated.js');
    const { CANVAS_STUDIO_RUNTIME } = await import(
      '../dist/canvas/studio/canvas-studio-runtime.generated.js'
    );
    const markers = [
      EDITOR_RUNTIME.slice(0, 200),
      CANVAS_STUDIO_RUNTIME.slice(0, 200),
      'ak-canvas-source',
      'id="ak-canvas-editor"',
      'id="ak-edit-source"',
      'id="ak-edit-compiler"',
    ];
    const { baseline, samples } = read('docs/artifacts/canvas-pages.json');
    assert.equal(samples.length, 32);
    assert.deepEqual(
      samples.map((s) => s.file),
      readdirSync('fixtures/pages')
        .filter((f) => f.endsWith('.yaml'))
        .sort(),
    );
    let bytes = 0;
    for (const sample of samples) {
      const spec = readFileSync(join('fixtures/pages', sample.file), 'utf8');
      assert.equal(digest(spec), sample.source, sample.file);
      const html = compile(spec).html;
      assert.equal(digest(html), sample.before, sample.file);
      assert.equal(Buffer.byteLength(html), sample.bytes, sample.file);
      assert.equal(compile(spec, { editable: false }).html, html, sample.file);
      assert(!markers.some((marker) => html.includes(marker)), sample.file);
      bytes += sample.bytes;
    }
    return `${samples.length} pages identical to ${baseline} across ${bytes} bytes`;
  });
  await check('P3 #264 ordinary page', () => {
    const spec = {
      version: 1,
      meta: { title: 'Ordinary page' },
      blocks: [{ type: 'heading', text: 'Xin chào' }],
    };
    const canaries = { editorCompiler: 'COMPILER_CANARY', editorRuntime: 'RUNTIME_CANARY' };
    const html = compile(spec).html;
    assert.equal(
      compile(spec, { ...canaries, editable: false }).html,
      html,
      'editor options changed the ordinary page',
    );
    assert.doesNotMatch(html, /ak-edit-|ak-ed-bar|Tiptap|_CANARY/u);
    const control = compile(spec, { ...canaries, editable: true }).html;
    for (const marker of Object.values(canaries)) assert(control.includes(marker));
    assert.doesNotMatch(compile(spec, { themeToggle: false }).html, /<script\b/iu);
    // Pin the complete default reader script, including the theme switch.
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)];
    assert.equal(scripts.length, 1);
    assert.equal(
      digest(scripts[0][1]),
      '785d93f7382cc130460239e2d386735655f683a2d2c3be69646a2fd8e1047b3e',
    );
    hashes['ordinary.html'] = digest(html);
    writeFileSync(join(dir, 'ordinary.html'), html);
    return '0 editor bytes, pinned default reader and no script with the theme switch off';
  });
} else {
  record('Native and output checks', 'BLOCKED', 'A fresh build is required');
}

await check('P2 #258 projected layer reports', () => {
  const report = read(`${spike}fig-exchange.json`);
  const sources = read('experiments/canvas-openpencil/exchange/sources.json');
  const expected = Object.entries(sources).flatMap(([collection, entry]) =>
    Object.keys(entry.files).map((file) => `${collection}/${file}`),
  );
  assert.deepEqual(report.samples.map((sample) => sample.sample).sort(), expected.sort());
  for (const [file, hash] of Object.entries(sources.ak.files)) {
    assert.equal(digest(readFileSync(join(spike, 'samples', file))), hash, file);
  }
  const { records, retained, edits } = exchangeEvidence(report);
  return `${records} records, ${retained} source only, ${edits} visible edits. Prototype reactions lost`;
});
await check('P3 #263 paired software trace integrity', () => {
  const profile = (phase) => read(`docs/artifacts/canvas-profile-${phase}.json`);
  const { fps, p95 } = profileEvidence(profile('before'), profile('after'));
  return `Historical SVG, SwiftShader, 1k layers ${fps} FPS, p95 ${p95} ms. Target missed`;
});

async function suites(kind, manifest, fileSuffix, verify, command) {
  const file = `${kind}.json`;
  const output = join(dir, file);
  const files = manifest.map(([, name]) => `tests/${kind}/${name}${fileSuffix}`);
  const expected = manifest.flatMap(([, , ...titles]) => titles);
  let report;
  await check(`${kind} process and report`, () => {
    command(files, expected, resolve(output));
    report = read(output);
    if (kind === 'unit') {
      assert.equal(report.success, true);
      assert.equal(report.numTotalTests, report.numPassedTests);
      assert.equal(report.testResults.length, manifest.length);
    } else {
      assert.deepEqual(report.errors, []);
      assert.equal(report.stats.expected, expected.length);
      for (const key of ['flaky', 'skipped', 'unexpected']) assert.equal(report.stats[key], 0);
    }
    return file;
  });
  if (!report) {
    try {
      report = read(output);
    } catch {
      record(`${kind} evidence`, 'BLOCKED', `No readable ${file}`);
      return;
    }
  }
  for (const [phase, name, ...titles] of manifest) {
    const test = name + fileSuffix;
    await check(`${phase} ${test}`, () => `${verify(report, test, titles)} passed in ${file}`);
  }
}

await suites('unit', unit, '.test.ts', unitEvidence, (files, _, output) => {
  run('unit.log', [
    'node_modules/vitest/vitest.mjs',
    'run',
    '--maxWorkers=1',
    '--retry=0',
    '--reporter=json',
    '--outputFile',
    output,
    ...files,
  ]);
});
if (!built || !browserReady) {
  record('browser evidence', 'BLOCKED', 'Requires a fresh build and Chromium 153');
} else {
  await suites('browser', browser, '.spec.ts', browserEvidence, (files, titles, output) => {
    const escaped = titles.map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
    run(
      'browser.log',
      [
        'node_modules/@playwright/test/cli.js',
        'test',
        '--workers=1',
        '--retries=0',
        '--forbid-only',
        '--reporter=json',
        '--output',
        join(dir, 'browser-artifacts'),
        '--grep',
        `(?:${escaped.join('|')})$`,
        ...files,
      ],
      { PLAYWRIGHT_JSON_OUTPUT_FILE: output },
    );
  });
}

// Remove a blocker only in a reviewed change that checks the missing evidence.
// Test doubles and software GL cannot authorize these rows.
record(
  'P0 #249 #250 backend approval',
  'BLOCKED',
  'ADR 0009 is proposed. Record the owner decision',
);
record(
  'P1 #254 native input',
  'BLOCKED',
  'Run Vietnamese Telex and VNI with real OS input methods and keyboard navigation',
);
record(
  'P2 #258 Figma exchange',
  'BLOCKED',
  'Need 10 designer fixtures, real destination edits, clipboard and reviewed loss reports',
);
record(
  'P3 #261 file picker',
  'BLOCKED',
  'Confirm native save, cancellation and denied permission on a supported desktop',
);
record(
  'P3 #263 physical GPU',
  'BLOCKED',
  'Measure on reference hardware and demonstrate recovery. Software GL is insufficient',
);
if (!initialClean || !clean() || git('rev-parse', 'HEAD') !== sha) {
  record('Candidate identity', 'BLOCKED', 'Rerun on a clean, unchanged revision');
}
const code = decision(rows);
const verdict = code === 0 ? 'READY FOR REVIEW' : 'NO GO';
const data = { sha, started, finished: new Date().toISOString(), env, verdict, code, rows, hashes };
const summary = [
  `# Canvas P0–P3 · ${verdict}`,
  '',
  `${sha} · ${started}`,
  '',
  Object.values(env).join(' · '),
  '',
  '| Check | Result | Evidence |',
  '|---|---|---|',
  ...rows.map(({ name, status, evidence }) =>
    ['|', name, '|', status, '|', String(evidence).replaceAll('|', '\\|'), '|'].join(' '),
  ),
  '',
  'See matrix.json for input and result SHA-256 hashes. This command never publishes or deploys.',
  '',
];
writeFileSync(join(dir, 'matrix.md'), summary.join('\n'));
writeFileSync(join(dir, 'matrix.json'), `${JSON.stringify(data, null, 2)}\n`);
console.log(verdict, join(dir, 'matrix.md'));
process.exitCode = code;
