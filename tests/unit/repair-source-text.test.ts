import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run as runCli } from '../../src/cli.js';
import { parseSpec } from '../../src/spec/parse.js';
import { repair } from '../../src/spec/repair.js';
import { repairSpecFile } from '../../src/spec/repair-file.js';
import { spliceRepair } from '../../src/spec/repair-text.js';

const LONG = `${'a long plain line that no repair asked to fold '.repeat(4)}end`;

const YAML = `version: 1
meta:  { title: Digits }   # spaced as written
blocks:
  - type: text
    id: note
    text: ${LONG}
  - type: table
    columns: [Code, Count]
    rows:
      - [007, 0x1F]
  - {type: badge, text: Hi,   tone: INFO}
  - type: list
    items:
      text: Only item   # keep me
`;

describe('repair keeps the source of what it does not change', () => {
  it('splices YAML fixes and nothing else', () => {
    const result = repair(YAML);
    expect(result.ok).toBe(true);
    expect(result.text).toBe(
      YAML.replace('[007, 0x1F]', '["007", "0x1F"]')
        .replace('tone: INFO', 'tone: info')
        .replace('items:\n      text:', 'items:\n      - text:'),
    );
  });

  it('renames, wraps and re-indents in place, CRLF included', () => {
    const input = [
      'version: 1',
      'meta: Plain title',
      'blocks:',
      '  - type: card',
      '    title: Kept',
      "    description: 'Quoted'",
      '  - type: grid',
      '    blocks:',
      '      type: card   # the only one',
      '      title: Solo',
      '  - {type: list, items: {text: One}}',
      '',
    ].join('\r\n');
    const result = repair(input);
    expect(result.ok).toBe(true);
    expect(result.text).toBe(
      input
        .replace('meta: Plain title', 'meta: { title: Plain title }')
        .replace('description:', 'text:')
        .replace('      type: card   #', '      - type: card   #')
        .replace('      title: Solo', '        title: Solo')
        .replace('items: {text: One}', 'items: [{text: One}]'),
    );
  });

  it('leaves big integers and layout of a JSON file alone', () => {
    const room = mkdtempSync(join(tmpdir(), 'ak-repair-text-'));
    try {
      const file = join(room, 'page.json');
      const input = `{"version":1,"meta":{"title":"Big"},
  "data": {"ids": {"kind":"inline","value":[12345678901234567890]}},
  "blocks":[ {"type":"badge","text":7, "tone":"INFO"} ]}`;
      writeFileSync(file, input);
      expect(repairSpecFile(file).written).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(
        input.replace('"text":7', '"text":"7"').replace('"INFO"', '"info"'),
      );
    } finally {
      rmSync(room, { recursive: true, force: true });
    }
  });
});

function repairInFile(name: string, input: string) {
  const room = mkdtempSync(join(tmpdir(), 'ak-repair-text-'));
  try {
    const file = join(room, name);
    writeFileSync(file, input);
    return { ...repairSpecFile(file), after: readFileSync(file, 'utf8') };
  } finally {
    rmSync(room, { recursive: true, force: true });
  }
}

const BLOCKS = `version: 1
# keep the header
data:
  ids: {kind: inline, value: [12345678901234567890]}   # keep me
blocks:
  - type: list
    items:
      - >-
        Ship it

      - text: Second   # keep too
`;

describe('repair of block scalars and tagged values stays in place', () => {
  it('wraps a folded list item without touching the rest of the file', () => {
    const input = `meta: { title: Kept }\n${BLOCKS}`;
    const result = repairInFile('page.yaml', input);
    expect(result.ok).toBe(true);
    expect(result.written).toBe(true);
    expect(result.after).toBe(input.replace('>-\n        Ship it\n\n', '{ text: "Ship it" }\n\n'));
  });

  it.each([
    ['meta: >-', 'meta: >-\n  Plain title\n', 'meta: { title: "Plain title" }\n'],
    ['meta: |', 'meta: |\n  Plain title\n', 'meta: { title: "Plain title\\n" }\n'],
    ['meta: !!str', 'meta: !!str Plain title\n', 'meta: { title: "Plain title" }\n'],
    [
      'meta: >- # note',
      'meta: >- # note\n  Plain title\n',
      'meta: { title: "Plain title" } # note\n',
    ],
  ])('rewrites only the value of %s', (_name, written, fixed) => {
    const input = `version: 1\n# keep\n${written}blocks:\n  - {type: badge, text: Hi}\n`;
    const result = repairInFile('page.yaml', input);
    expect(result.written).toBe(true);
    expect(result.after).toBe(input.replace(written, fixed));
  });

  it.each([
    ['theme: >-', 'theme: >-\n  editorial\n', 'theme: { preset: "editorial" }\n'],
    ['text: !!int', '  - {type: badge, text: !!int 7}\n', '  - {type: badge, text: "7"}\n'],
    [
      'items: !!map',
      '  - {type: list, items: !!map {text: One}}\n',
      '  - {type: list, items: [{text: One}]}\n',
    ],
    [
      'items: !!map (block)',
      '  - type: list\n    items: !!map\n      text: One\n',
      '  - type: list\n    items:\n      - text: One\n',
    ],
  ])('replaces %s where it stands', (_name, written, fixed) => {
    const head = 'version: 1\n# keep\nmeta: {title: T}\n';
    const input = written.startsWith('theme')
      ? `${head}${written}blocks:\n  - {type: badge, text: Hi}\n`
      : `${head}blocks:\n${written}`;
    const result = repairInFile('page.yaml', input);
    expect(result.written).toBe(true);
    expect(result.after).toBe(input.replace(written, fixed));
    expect(() => parseSpec(result.after)).not.toThrow();
  });
});

describe('repair never re-emits a file it cannot edit in place', () => {
  const ALIASED = `version: 1
meta: {title: T}
# keep
data:
  ids: {kind: inline, value: [12345678901234567890]}
  base: {kind: inline, value: &tag {type: badge, text: Hi, tone: INFO}}
blocks:
  - *tag
`;
  const DUPLICATE = `{"version":1,"meta":{"title":"Old","title":"Big"},
  "data": {"ids": {"kind":"inline","value":[12345678901234567890]}},
  "blocks":[ {"type":"badge","text":7} ]}`;

  it.each([
    ['page.yaml', ALIASED],
    ['page.json', DUPLICATE],
  ])('leaves %s as it was and says why', (name, input) => {
    const result = repairInFile(name, input);
    expect(result.after).toBe(input);
    expect(result.written).toBe(false);
    expect(result.changed).toBe(false);
    expect(result.changes).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((item) => item.message).join('\n')).toContain('not repaired');
  });

  it('does not log a repair the CLI could not write', async () => {
    const room = mkdtempSync(join(tmpdir(), 'ak-repair-cli-'));
    try {
      const file = join(room, 'page.json');
      const out = join(room, 'fixed.json');
      writeFileSync(file, DUPLICATE);
      let log = '';
      const code = await runCli(['repair', file, '--out', out], {
        stdout: (chunk) => {
          log += String(chunk);
        },
        stderr: (chunk) => {
          log += String(chunk);
        },
      });
      expect(code).toBe(1);
      expect(readFileSync(out, 'utf8')).toBe(DUPLICATE);
      expect(log).toContain('not repaired');
      expect(log).not.toMatch(/^repaired: /mu);
    } finally {
      rmSync(room, { recursive: true, force: true });
    }
  });

  it('reports an input whose big integers cannot be kept as not repaired', () => {
    const result = repair(DUPLICATE);
    expect(result).toMatchObject({ ok: false, changed: false, changes: [] });
    expect(result.text).toBeUndefined();
    expect(result.diagnostics.map((item) => item.message).join('\n')).toContain('not repaired');
  });
});

describe('repair of a flow collection with an alias or a comment', () => {
  const head = 'version: 1\nmeta: {title: &t T}\nblocks:\n';

  it('wraps it around its own source, keeping both', () => {
    const items = '{text: *t,  # keep this\n      }';
    const input = `${head}  - type: checklist\n    items: ${items}\n`;
    const result = repairInFile('page.yaml', input);
    expect(result.written).toBe(true);
    expect(result.after).toBe(input.replace(items, `[${items}]`));
  });

  it('wraps an aliased item under its key, keeping the alias', () => {
    const input = `${head}  - type: list\n    items: [*t]\n`;
    const result = repairInFile('page.yaml', input);
    expect(result.written).toBe(true);
    expect(result.after).toBe(input.replace('[*t]', '[{ text: *t }]'));
  });

  it('leaves a file alone when an aliased value itself has to change', () => {
    const input = `version: 1\nmeta: {title: T}\ndata:\n  ids: {kind: inline, value: [&n 7]}\nblocks:\n  - {type: badge, text: *n}\n`;
    const result = repairInFile('page.yaml', input);
    expect(result.after).toBe(input);
    expect(result.written).toBe(false);
    expect(result.diagnostics.map((item) => item.message).join('\n')).toContain('not repaired');
  });

  it('refuses to write a commented flow collection anew', () => {
    const input = 'a: {x: 1,  # keep this\n  }\n';
    expect(spliceRepair(input, [{ op: 'replace', path: '/a', value: { y: 2 } }], 'yaml')).toBe(
      undefined,
    );
  });

  it('does not rewrite the input over itself through the CLI', async () => {
    const room = mkdtempSync(join(tmpdir(), 'ak-repair-self-'));
    try {
      const file = join(room, 'page.yaml');
      const input = `# keep\nversion: 1\nmeta: {title: T}\ndata:\n  base: {kind: inline, value: &tag {type: badge, text: Hi, tone: INFO}}\nblocks:\n  - *tag\n`;
      writeFileSync(file, input);
      let log = '';
      const write = (chunk: unknown) => {
        log += String(chunk);
      };
      await runCli(['repair', file, '--out', file], { stdout: write, stderr: write });
      expect(readFileSync(file, 'utf8')).toBe(input);
      expect(log).toContain('not repaired');
    } finally {
      rmSync(room, { recursive: true, force: true });
    }
  });
});
