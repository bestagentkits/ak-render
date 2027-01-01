import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { compile, composeSpec, validate } from '../../src/index.js';

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/compose/${name}`, import.meta.url)), 'utf8');

// One news and one non-news input that use the fields an older composer did
// not offer, each pinned to the spec it expands to.
describe.each(['news-digest-annotated', 'investment-report-summary'])('compose: %s', (name) => {
  it('expands to the checked-in spec, which compiles with no warnings', () => {
    const composed = composeSpec(fixture(`${name}.input.yaml`));
    expect(composed.diagnostics).toEqual([]);
    expect(composed.spec).toEqual(parse(fixture(`${name}.spec.yaml`)));
    expect(validate(composed.spec).diagnostics).toEqual([]);
    expect(compile(composed.spec).warnings).toEqual([]);
  });
});
