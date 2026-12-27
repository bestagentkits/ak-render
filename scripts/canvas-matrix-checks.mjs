/** Evidence checks for the Canvas release matrix. No subprocesses or filesystem side effects. */
import assert from 'node:assert/strict';
import { basename } from 'node:path';

export function decision(rows) {
  if (!rows.length || rows.some((row) => !['PASS', 'BLOCKED'].includes(row.status))) return 1;
  return rows.some((row) => row.status === 'BLOCKED') ? 2 : 0;
}

// Pin a test to both its file and its exact name. A renamed, missing, skipped
// or retried test must be investigated, even if the test runner exits zero.
export function unitEvidence(report, file, titles) {
  const matches = report.testResults.filter((suite) => basename(suite.name) === file);
  assert.equal(matches.length, 1, 'expected one unit suite');
  const suite = matches[0];
  assert.equal(suite.status, 'passed');
  const results = suite.assertionResults;
  assert(
    results.length > 0 && results.every((test) => test.status === 'passed'),
    'incomplete unit suite',
  );
  for (const title of titles) {
    assert.equal(results.filter((test) => test.title === title).length, 1, title);
  }
  return results.length;
}

function specs(suites) {
  return suites.flatMap((suite) => [...suite.specs, ...specs(suite.suites ?? [])]);
}

export function browserEvidence(report, file, titles) {
  const all = specs(report.suites).filter((spec) => basename(spec.file) === file);
  for (const title of titles) {
    const matches = all.filter((spec) => spec.title === title);
    assert.equal(matches.length, 1, title);
    const tests = matches[0].tests;
    assert.equal(tests.length, 1, title);
    const test = tests[0];
    assert.equal(test.projectName, title.endsWith('@gl') ? 'chromium-gl' : 'chromium');
    assert.equal(test.expectedStatus, 'passed');
    assert.equal(test.status, 'expected');
    assert.equal(test.results.length, 1);
    assert.equal(test.results[0].status, 'passed');
  }
  return titles.length;
}

// This checks the isolated experiment, never production Figma compatibility.
export function exchangeEvidence(report) {
  for (const key of ['codec', 'graph', 'kiwi']) assert.equal(report[key], '0.18.0');
  assert.equal(report.chromium, '153.0.8010.12');
  assert.equal(report.production, 'closed');
  assert.equal(report.destinationEditing, 'unverified');
  assert.equal(report.clipboard, 'unverified');
  assert.equal(report.samples.length, 21);
  assert.equal(new Set(report.samples.map((item) => item.sample)).size, 21);
  let records = 0;
  let retained = 0;
  let edits = 0;
  for (const item of report.samples) {
    assert.equal(item.archiveCompared, true);
    assert.equal(item.akCompared, true);
    assert.equal(item.sourceRetained, true);
    assert.equal(item.pixels.reopenPixels, 0);
    assert.equal(item.pixels.ink.length, 3);
    assert(
      item.pixels.ink.every((pixels) => Number.isInteger(pixels) && pixels > 0),
      item.sample,
    );
    const ids = new Set(item.layers.map(([id]) => id));
    assert.equal(ids.size, item.layers.length, item.sample);
    if (item.sample === 'ak/mask.fig') {
      assert.deepEqual(item.verifiedEdit, []);
      assert.equal(item.pixels.editPixels, 0);
      assert(item.layers.some((layer) => layer[5].includes('mask') && !layer[6].length));
    } else {
      assert.equal(item.verifiedEdit.length, 1);
      assert(
        ids.has(item.verifiedEdit[0].id) && item.verifiedEdit[0].fields.length > 0,
        item.sample,
      );
      assert(item.pixels.editPixels > 0, item.sample);
      edits++;
    }
    assert.deepEqual(
      item.lostBeforeImport,
      item.sample === 'ak/prototype.fig' ? ['reactions'] : [],
    );
    const indexes = item.sourceOnly.map(([index, type]) => {
      assert(type);
      return index;
    });
    retained += indexes.length;
    for (const [id, index, scene, native, projected, limits, permitted] of item.layers) {
      assert(
        id && scene && native && [projected, limits, permitted].every(Array.isArray),
        item.sample,
      );
      // Expanded instances can also have derived layers with no source record.
      if (index !== null) indexes.push(index);
    }
    assert.equal(indexes.length, item.records);
    assert.equal(new Set(indexes).size, item.records);
    assert(
      indexes.every((id) => Number.isInteger(id) && id >= 0 && id < item.records),
      item.sample,
    );
    records += item.records;
  }
  assert.deepEqual({ records, retained, edits }, { records: 476, retained: 232, edits: 20 });
  return { records, retained, edits };
}

export function profileEvidence(before, after) {
  for (const key of [
    'platform',
    'cpu',
    'cpuMax',
    'node',
    'chromium',
    'glRenderer',
    'renderer',
    'viewport',
    'deviceScaleFactor',
  ]) {
    assert(before[key], key);
    assert.deepEqual(after[key], before[key], key);
  }
  assert.match(after.glRenderer, /SwiftShader/);
  assert.equal(after.renderer, 'Studio SVG');
  const digest = /^[0-9a-f]{64}$/;
  for (const run of [before, after]) {
    assert.match(run.bundleSha256, digest);
    assert.deepEqual(
      run.results.map((row) => row.layers),
      [100, 1000, 5000, 20000],
    );
    for (const row of run.results) {
      assert.match(row.stagePngSha256, digest);
      for (const [key, count] of Object.entries({
        layoutMs: 20,
        drawMs: 20,
        pickMs: 100,
        viewUpdateMs: 120,
        frameMs: 120,
      })) {
        const { n, p50, p95 } = row[key];
        assert.equal(n, count, key);
        assert(Number.isFinite(p50) && Number.isFinite(p95) && p95 >= p50 && p50 >= 0, key);
      }
      assert(Number.isFinite(row.firstPickMs) && row.firstPickMs >= 0);
      assert(
        Number.isFinite(row.fps) &&
          row.fps > 0 &&
          Number.isInteger(row.jsHeapBytes) &&
          row.jsHeapBytes > 0,
      );
    }
  }
  assert.notEqual(before.bundleSha256, after.bundleSha256);
  assert.deepEqual(
    before.results.map((row) => row.stagePngSha256),
    after.results.map((row) => row.stagePngSha256),
  );
  const { fps, frameMs } = after.results[1];
  return { fps, p95: frameMs.p95 };
}
