import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repair } from '../../src/spec/repair.js';
import { repairSpecFile } from '../../src/spec/repair-file.js';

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
