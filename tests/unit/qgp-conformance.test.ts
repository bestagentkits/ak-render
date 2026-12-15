import { readFileSync } from 'node:fs';
import Ajv2020Import from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { auditUi } from '../../src/audit/ui-audit.js';
import { compile } from '../../src/index.js';
import { validateQgpReceipt, verifyQgpReceipt } from '../../src/quality/qgp-verify.js';

type CompiledValidator = ((data: unknown) => boolean) & { errors?: unknown[] | null };
const Ajv2020 = Ajv2020Import as unknown as new (
  options?: Record<string, unknown>,
) => { compile(schema: object): CompiledValidator; validateSchema(schema: object): boolean };

const read = (path: string) =>
  JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')) as Record<
    string,
    unknown
  >;

const schema = read('schema/qgp-receipt.v1.json');
const expected = read('fixtures/qgp/expected.json') as {
  receipts: Record<string, { valid: boolean; problem?: string }>;
};
const spec = read('fixtures/qgp/wide-table.json');
const html = compile(spec).html;

describe('QGP receipt conformance fixtures', () => {
  const validate = new Ajv2020({ strict: false, allErrors: true }).compile(schema);

  it('ships a valid JSON Schema for the receipt', () => {
    expect(new Ajv2020({ strict: false }).validateSchema(schema)).toBe(true);
  });

  for (const [name, want] of Object.entries(expected.receipts)) {
    it(`${name}: ${want.valid ? 'verifies' : `is refused (${want.problem})`}`, async () => {
      const receipt = read(`fixtures/qgp/receipts/${name}`);
      const check = await verifyQgpReceipt(receipt, { html });
      expect(check.ok, check.problems.join('; ')).toBe(want.valid);
      if (want.problem !== undefined) expect(check.problems.join(' ')).toContain(want.problem);
      // The schema refuses what is malformed; a forged or inconsistent receipt
      // is well-formed, so only verification catches it.
      const shapeOk = validateQgpReceipt(receipt).ok;
      expect(validate(receipt), JSON.stringify(validate.errors)).toBe(shapeOk);
    });
  }

  it('matches what this build issues today, so a stale fixture fails here first', async () => {
    const today = (await auditUi(spec, { qgp: { invocation: 'observe' } })).qgp?.receipt;
    expect(today).toEqual(read('fixtures/qgp/receipts/valid-observe.json'));
  });

  it('keeps the explicit opt-out fixture off', async () => {
    const report = await auditUi(spec, {
      qgp: {
        project: read('fixtures/qgp/policies/project-opt-out.json'),
        invocation: 'publication',
      },
    });
    expect(report).not.toHaveProperty('qgp');
  });
});
