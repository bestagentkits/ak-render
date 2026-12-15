/**
 * Generate the QGP conformance receipts in fixtures/qgp/receipts from the
 * built package: one valid quick receipt per policy, and invalid ones derived
 * from it (unknown schema or protocol, a forged verdict, a pass that did not
 * complete, a malformed digest), with what a verifier must say about each in
 * expected.json. `--check` fails when the committed files differ.
 *
 * Run `pnpm build` first. Regenerate after a rule, version or receipt change,
 * like the theme snapshots.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const check = process.argv.includes('--check');
const dir = fileURLToPath(new URL('../fixtures/qgp/', import.meta.url));
const { auditUi } = await import(new URL('../dist/index.js', import.meta.url));
const { qgpReceiptDigest } = await import(
  new URL('../dist/quality/qgp-receipt.js', import.meta.url)
);

const spec = JSON.parse(readFileSync(`${dir}wide-table.json`, 'utf8'));
const policy = (name) => JSON.parse(readFileSync(`${dir}policies/${name}.json`, 'utf8'));

const observe = (await auditUi(spec, { qgp: { invocation: 'observe' } })).qgp.receipt;
const intentional = (await auditUi(spec, { qgp: { project: policy('enforce-intentional') } })).qgp
  .receipt;
const failing = (await auditUi(spec, { qgp: { invocation: { failOn: 'warning' } } })).qgp.receipt;

/** A receipt changed after sealing: the digest no longer matches. */
const edited = (receipt, change) => ({ ...receipt, ...change });
/** A receipt changed and sealed again: only a semantic check can refuse it. */
const resealed = async (receipt, change) => {
  const body = { ...receipt, ...change };
  return { ...body, digest: await qgpReceiptDigest(body) };
};

const receipts = {
  'valid-observe.json': [observe, { valid: true }],
  'valid-intentional.json': [intentional, { valid: true }],
  'valid-fail.json': [failing, { valid: true }],
  'invalid-unknown-schema.json': [
    await resealed(observe, { schema: 'ak-render.qgp-receipt/2' }),
    { valid: false, problem: 'unknown receipt schema' },
  ],
  'invalid-unknown-protocol.json': [
    await resealed(observe, { protocol: 'qgp/2' }),
    { valid: false, problem: 'unknown protocol' },
  ],
  'invalid-forged-verdict.json': [
    edited(failing, { verdict: 'pass' }),
    { valid: false, problem: 'edited or forged' },
  ],
  'invalid-pass-incomplete.json': [
    await resealed(observe, { execution: 'cancelled' }),
    { valid: false, problem: 'a pass must come from a completed run' },
  ],
  'invalid-digest-format.json': [
    { ...observe, digest: 'sha256:abc' },
    { valid: false, problem: 'digest must be sha256' },
  ],
};

const expected = {
  about:
    'QGP receipt conformance fixtures. Each receipt with what verifyQgpReceipt must answer for it (bound to wide-table.json compiled by this build). Regenerate with pnpm build && pnpm qgp:generate.',
  spec: 'wide-table.json',
  receipts: Object.fromEntries(Object.entries(receipts).map(([name, [, want]]) => [name, want])),
};

const files = {
  ...Object.fromEntries(
    Object.entries(receipts).map(([name, [receipt]]) => [`receipts/${name}`, receipt]),
  ),
  'expected.json': expected,
};

let stale = 0;
for (const [name, value] of Object.entries(files)) {
  const path = `${dir}${name}`;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  if (check) {
    if (!existsSync(path) || readFileSync(path, 'utf8') !== text) {
      console.error(`qgp fixtures: ${name} is stale; run pnpm build && pnpm qgp:generate`);
      stale += 1;
    }
  } else writeFileSync(path, text);
}
if (stale > 0) process.exit(1);
console.log(`qgp fixtures: ${check ? 'checked' : 'wrote'} ${Object.keys(files).length} file(s)`);
