/**
 * Reports whose cost comes from a number of one thing times the length of
 * another: refused or composed in a few seconds, and ordinary long reports with
 * the same things in them composed.
 */

import { describe, expect, it } from 'vitest';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { definitionLines } from '../../src/deck/agent/report-definitions.js';
import { readingBudget } from '../../src/deck/agent/report-limits.js';
import { readReport } from '../../src/deck/agent/report-tree.js';

// biome-ignore lint/suspicious/noExplicitAny: results are read loosely.
type Any = any;

const HEAD = '# T\n\n## S\n\nWe ship in May.\n\n';
const compose = (report: string) => composeDeckOutline({ report, durationMinutes: 5 }) as Any;
const problems = (result: Any): string =>
  result.ok ? '' : result.diagnostics.map((d: Any) => d.message).join('; ');
/** The answer, and the processor milliseconds it took. */
function timed(report: string) {
  const from = process.cpuUsage();
  const result = compose(report);
  const used = process.cpuUsage(from);
  return { said: problems(result), ms: (used.user + used.system) / 1000 };
}

describe('markers one after another on a line', () => {
  it.each([
    ['a footnote and bullets', `[^a]: ${'- '.repeat(8000)}x`],
    ['a quote, a footnote and bullets', `> [^a]: ${'- '.repeat(8000)}x`],
    ['footnotes and bullets by turns', `${'[^a]: - '.repeat(3000)}x`],
    ['bullets, then a footnote and more', `- - [^a]:${'- '.repeat(8000)}x`],
  ])(
    'are refused before the parser has the line: %s',
    (_, line) => {
      const { said, ms } = timed(`${HEAD}${line}\n`);
      expect(said).toContain('nests quotes or lists too deeply at line 7');
      expect(ms).toBeLessThan(2000);
    },
    120_000,
  );

  // Guards: these were refused quickly before.
  it.each([
    ['quotes after a footnote', `[^a]: ${'> '.repeat(49_000)}x`],
    ['tabs between bullets', `-\t${'-\t'.repeat(40_000)}x`],
    ['numbers and bullets', `${'1. - '.repeat(10_000)}x`],
    ['after a byte order mark', `\ufeff${'- '.repeat(8000)}x`],
  ])('are refused in every mix: %s', (_, line) => {
    expect(timed(`${line}\n`).said).toContain('too deeply at line 1');
  });

  it.each(['- - - - - - - - -', `> ${'* '.repeat(200)}`, `[^a]: ${'- '.repeat(200)}`])(
    'are not counted in a rule: %j',
    (line) => {
      expect(timed(`${HEAD}${line.trim()}\n`).said).not.toContain('too deeply at line 7\n');
    },
  );
});

describe('a footnote label with a line or paragraph separator escaped in it', () => {
  it.each(['\u2028', '\u2029'])(
    'does not hide the markers after it: %j',
    (separator) => {
      const line = `[^a\\${separator}]: ${'- '.repeat(49_900)}x`;
      expect(timed(`${HEAD}${line}\n`).said).toContain(
        'nests quotes or lists too deeply at line 7',
      );
    },
    120_000,
  );
});

describe('a large table followed by a long list', () => {
  const table = (columns: number, rows: number) =>
    `|${'Col|'.repeat(columns)}\n|${'-|'.repeat(columns)}\n${`|${'12|'.repeat(columns)}\n`.repeat(rows)}`;
  it.each([
    [12, 700, 2500],
    [10, 900, 1879],
  ])(
    'is composed: %i columns, %i rows, %i bullets',
    (columns, rows, bullets) => {
      const list = '- Fixed an export error\n'.repeat(bullets);
      const report = `# T\n\n## Data\n\n${table(columns, rows)}\n## Changes\n\n${list}`;
      expect(report.length).toBeLessThan(100_000);
      expect(timed(report).said).toBe('');
    },
    120_000,
  );
});

describe('what the parser goes back over', () => {
  it.each([
    ['underlines after a long body', `${'a\n\n'.repeat(30_000)}${'a\n=\n'.repeat(999)}`],
    [
      'underlines in raw HTML that hides them',
      `<div hidden>\n\n${'a\n\n'.repeat(30_000)}${'a\n=\n'.repeat(999)}`,
    ],
    ['quotes after a long body', `${'a\n\n'.repeat(20_000)}${'> a\n\n'.repeat(2900)}`],
    [
      'underlines after a wide table',
      `${'a|'.repeat(500)}\n${'-|'.repeat(500)}\n${`${'c|'.repeat(500)}\n`.repeat(90)}\n${'a\n=\n'.repeat(900)}`,
    ],
    [
      'underlines after many link definitions',
      `<div hidden>\n\n${'[a]:<b> "c"\n'.repeat(7833)}\n${'a\n=\n'.repeat(999)}`,
    ],
    ['underlines after short definitions', `${'[a]:b\n'.repeat(15_600)}\n${'a\n=\n'.repeat(560)}`],
    ...['[^ ]', '[^]', '[^a b]'].map((label) => [
      `underlines after definitions labelled ${label}`,
      `<div hidden>\n\n${`${label}:<b> "c"\n`.repeat(6000)}\n${'a\n=\n'.repeat(999)}`,
    ]),
    [
      'underlines after definitions that go on to a second line',
      `${'[^ ]:\nb\n'.repeat(9000)}\n${'a\n=\n'.repeat(999)}`,
    ],
    ...(
      [
        ['whose label closes below, with the address below it', '[a\n]:\n<b> "c"\n'],
        ['with an escaped bracket in the label', '[a\n\\]\n]:<b> "c"\n'],
        ['with a lone marker in the label', '[a\n* \n]:<b> "c"\n'],
      ] as const
    ).map(([name, definition]) => [
      `underlines after definitions ${name}`,
      `<div hidden>\n\n${definition.repeat(Math.floor(90_000 / definition.length))}\n${'a\n=\n'.repeat(465)}\n</div>\n`,
    ]),
    [
      'underlines after definitions behind a fence that is HTML',
      `<br>\n\`\`\`\n\n${'[a]:<b> "c"\n'.repeat(7000)}\n\`\`\`\n\n${'a\n=\n'.repeat(999)}`,
    ],
    [
      'underlines after definitions behind an HTML line and a fence',
      `<span>\n\`\`\`\na\n\`\`\`\n\n${'[a]:<b> "c"\n'.repeat(7000)}\n${'a\n=\n'.repeat(999)}`,
    ],
  ])(
    'is bounded: %s',
    (_, body) => {
      const { said, ms } = timed(`${HEAD}${body}`);
      expect(said).toContain('after this much text at line');
      expect(ms).toBeLessThan(5000);
    },
    120_000,
  );
});

describe('markup left open to the end of its passage', () => {
  it.each([
    ['comments', `x ${'<!-- '.repeat(999)}${`\n${'a'.repeat(60)}`.repeat(1500)}`],
    ['instructions', `x ${'<? '.repeat(999)}${`\n${'a'.repeat(40)}`.repeat(1998)}`],
    ['character data', `x ${'<![CDATA[ '.repeat(999)}${`\n${'a'.repeat(40)}`.repeat(1900)}`],
    ['comments in a cell', `a|b\n-|-\nx ${'<!-- '.repeat(999)}${'a'.repeat(90_000)}|y`],
    ['comments over many passages', `x ${'<!-- '.repeat(500)}${'a'.repeat(12_000)}\n\n`.repeat(6)],
  ])(
    'is bounded by the number times the length: %s',
    (_, body) => {
      const { said, ms } = timed(`${HEAD}${body}\n`);
      expect(said).toContain('`<!` and `<?` in passages this long');
      expect(ms).toBeLessThan(3000);
    },
    120_000,
  );
});

describe('lines read again under a table with outer bars', () => {
  it('are not refused for the length the report does not have', () => {
    expect(timed(`${HEAD}|a|\n|-|\n${'a\n'.repeat(35_000)}`).said).toBe('');
  }, 120_000);

  it.each([1, 4, 1200])('are named by their own line in the report: %i down', (down) => {
    const long = '**x** y | '.repeat(300);
    const lines = `| a | b |\n|---|---|\n| 1 | 2 |\n${'Một *câu*.\n'.repeat(down)}${long}\n`;
    expect(timed(lines).said).toContain(`at line ${4 + down};`);
  });
});

// Guard: a line of plain words is carried without being parsed again.
describe('a line under a table with outer bars', () => {
  it('reads as it does on its own, in order with the others', () => {
    const rows = [
      'Một câu thường, có (ngoặc) và 3.5%!',
      'A **bold** one',
      'Then "quoted" - plain; see a/b?  ',
      'one | two',
      'http://a.b www.c.d a@b.co',
      'x+y=z #1 @me $5',
      'a &amp; b',
    ];
    const carried = (report: string) => readReport(report).blocks.map((block) => block.text);
    expect(carried(`|a|\n|-|\n${rows.join('\n')}\n`)).toEqual(carried(rows.join('\n\n')));
  });
});

/** Sections of an ordinary report, until it is near the size limit. */
function long(section: (i: number) => string): string {
  let out = '# Quarterly review\n\nSummary of the work.\n\n';
  for (let i = 0; out.length + section(i).length < 99_000; i += 1) out += section(i);
  return out;
}

// Guards: the limits above must not touch these.
describe('an ordinary long report', () => {
  const table = (head: string, row: string) => `${head}\n|---|---|---|\n${`${row}\n`.repeat(60)}\n`;
  const english = (i: number) =>
    `Area ${i}\n------\n\n${'We moved the `Vec<u8>` buffers to `Arc<Mutex<T>>` and kept latency under 20 ms <!-- checked -->.\n\n'.repeat(12)}` +
    `The sources are listed.[^n${i}]\n\n` +
    table('| Field | Type | Note |', '| user_id | `Option<u64>` | **required** |') +
    `- Shipped the export\n  - with retries\n  - and alerts\n- Next: billing\n\n[^n${i}]: Sources:\n    - dashboards\n    - on-call notes\n\n> [!NOTE]\n> Keep an eye on it.\n\n---\n\n`;
  const vietnamese = (i: number) =>
    `Mảng ${i}\n======\n\n${'Chúng tôi chuyển bộ đệm `Vec<u8>` sang `Arc<Mutex<T>>`, giữ độ trễ dưới 20 ms và điều kiện `i<n` không đổi.\n\n'.repeat(12)}` +
    `Nguồn ở cuối.[^n${i}]\n\n` +
    table('| Trường | Kiểu | Bắt buộc |', '| mã_người_dùng | `Option<u64>` | **có** |') +
    `1. Phát hành bản xuất\n2. Bổ sung cảnh báo\n   - cho thanh toán\n\n[^n${i}]: Nguồn:\n    - bảng số liệu\n    - ghi chú trực\n\n> Theo dõi thêm.\n\n***\n\n`;

  it.each([
    ['in English', english],
    ['in Vietnamese', vietnamese],
  ])(
    'composes %s',
    (_, section) => {
      const report = long(section);
      expect(report.length).toBeGreaterThan(90_000);
      const { said } = timed(report);
      expect(said).toBe('');
    },
    120_000,
  );
});

describe('a long run of space after the colon of a definition', () => {
  it.each([' ', '\t'])('is passed over once: %j', (space) => {
    const line = `[a]:${space.repeat(99_000)}<`;
    const from = process.cpuUsage();
    expect(definitionLines([line])).toEqual([false]);
    const used = process.cpuUsage(from);
    expect((used.user + used.system) / 1000).toBeLessThan(500);
  });
});

describe('a line that only looks like a link definition', () => {
  it.each([
    ['a scoped changelog', '- [cli]: fix crash\n'.repeat(2500)],
    ['bold scopes', '- **[cli]:** fix crash\n'.repeat(2500)],
    ['Vietnamese scopes', '- [Sửa lỗi]: xuất tệp PDF\n'.repeat(2500)],
    ['brackets in prose', '- see arr[0]: fix crash\n'.repeat(2500)],
    [
      'a log block before a long list',
      `\`\`\`\n${'[12:00:01]: ok\n'.repeat(1300)}\`\`\`\n\n${'- done the job\n'.repeat(2400)}`,
    ],
    [
      'an info log before a long list',
      `\`\`\`\n${'[INFO]: ok\n'.repeat(1000)}\`\`\`\n\n${'- done the job\n'.repeat(2500)}`,
    ],
    ...(
      [
        ['a fence under a numbered step', '1. Run it:\n\n   ```\n   make\n   ```\n\n'],
        ['a fence after an HTML line', '<br>\n```\nmake\n```\n\n'],
        ['a fence set in by two', '  ```\n  make\n  ```\n\n'],
        ['a tilde fence in a quote', '> ~~~\n> make\n> ~~~\n\n'],
      ] as const
    ).map(([name, before]) => [
      `a log block and a long list after ${name}`,
      `${before}\`\`\`\n${'[12:00:01]: ok\n'.repeat(1300)}\`\`\`\n\n${'- done the job\n'.repeat(2400)}`,
    ]),
    [
      'a log block inside a list item before a long list',
      `- Log:\n\n  \`\`\`\n${'  [12:00:01]: ok\n'.repeat(1200)}  \`\`\`\n\n${'- done the job\n'.repeat(2400)}`,
    ],
    ...(
      [
        ['set in by four', '    ', 1300, 2400],
        ['set in by a tab', '\t', 1300, 2400],
        ['set in within a quote', '>     ', 1400, 1500],
      ] as const
    ).map(([name, indent, logged, listed]) => [
      `an indented log ${name} before a long list`,
      `Log:\n\n${`${indent}[12:00:01]: ok\n`.repeat(logged)}\n${'- done the job\n'.repeat(listed)}`,
    ]),
  ])('is read: %s', (_, body) => {
    expect(() => readingBudget()(`# Changelog\n\n## 2.0\n\n${body}`)).not.toThrow();
  });
});
