import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  browserEvidence,
  decision,
  exchangeEvidence,
  profileEvidence,
  unitEvidence,
} from '../../scripts/canvas-matrix-checks.mjs';

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));

describe('Canvas release evidence', () => {
  it('blocks missing evidence and stops on failure', () => {
    const passed = { status: 'PASS' };
    const blocked = { status: 'BLOCKED' };
    expect(decision([])).toBe(1);
    expect(decision([passed])).toBe(0);
    expect(decision([passed, blocked])).toBe(2);
    expect(decision([passed, blocked, { status: 'FAIL' }])).toBe(1);
    expect(decision([passed, { status: 'skipped' }])).toBe(1);
  });

  it('ties each assertion to its file and refuses partial unit runs', () => {
    const result = { title: 'locks', status: 'passed' };
    const suite = {
      name: 'tests/unit/sample.test.ts',
      status: 'passed',
      assertionResults: [result],
    };
    const check = () => unitEvidence({ testResults: [suite] }, 'sample.test.ts', ['locks']);
    expect(check()).toBe(1);
    suite.name = 'other.test.ts';
    expect(check).toThrow();
    suite.name = 'sample.test.ts';
    suite.assertionResults.push({ title: 'other', status: 'pending' });
    expect(check).toThrow();
    suite.assertionResults = [];
    expect(check).toThrow();
  });

  it('refuses wrong projects, expected failures, retries and duplicated browser cases', () => {
    const test = {
      projectName: 'chromium-gl',
      expectedStatus: 'passed',
      status: 'expected',
      results: [{ status: 'passed' }],
    };
    const spec = { file: 'studio.spec.ts', title: 'recovery @gl', tests: [test] };
    const nested = { specs: [spec] };
    const check = () =>
      browserEvidence({ suites: [{ specs: [], suites: [nested] }] }, spec.file, [spec.title]);
    expect(check()).toBe(1);
    test.projectName = 'chromium';
    expect(check).toThrow();
    test.projectName = 'chromium-gl';
    test.expectedStatus = 'failed';
    expect(check).toThrow();
    test.expectedStatus = 'passed';
    test.results.unshift({ status: 'failed' });
    expect(check).toThrow();
    test.results.shift();
    nested.specs.push(spec);
    expect(check).toThrow();
  });

  it('checks every exchange record and rejects blank, incomplete or altered comparisons', () => {
    const data = json('experiments/canvas-openpencil/results/fig-exchange.json');
    expect(exchangeEvidence(data)).toEqual({ records: 476, retained: 232, edits: 20 });
    const sample = data.samples[0];
    sample.pixels.ink[0] = 0;
    expect(() => exchangeEvidence(data)).toThrow();
    sample.pixels.ink[0] = 1;
    sample.pixels.reopenPixels = 1;
    expect(() => exchangeEvidence(data)).toThrow();
    sample.pixels.reopenPixels = 0;
    sample.layers[0][1] = sample.sourceOnly[0][0];
    expect(() => exchangeEvidence(data)).toThrow();
  });

  it('checks all profile sizes, matched environments, samples and final frames', () => {
    const before = json('docs/artifacts/canvas-profile-before.json');
    const after = json('docs/artifacts/canvas-profile-after.json');
    expect(profileEvidence(before, after)).toEqual({ fps: 56.69, p95: 16.8 });
    const row = after.results[1];
    row.frameMs.n--;
    expect(() => profileEvidence(before, after)).toThrow();
    row.frameMs.n++;
    after.cpu = 'another machine';
    expect(() => profileEvidence(before, after)).toThrow();
    after.cpu = before.cpu;
    row.stagePngSha256 = '0'.repeat(64);
    expect(() => profileEvidence(before, after)).toThrow();
  });
});
