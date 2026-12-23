/**
 * The line breaking class table against the Unicode data its header names, as
 * Perl carries it. `REGENERATE=1` rewrites the table. Skipped where Perl is
 * absent or has another Unicode version.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const FILE = 'src/canvas/text/line-break-classes.ts';
const perl = (script: string, ...args: string[]): string | undefined => {
  try {
    return execFileSync('perl', ['-MUnicode::UCD', '-e', script, ...args], {
      encoding: 'utf8',
    });
  } catch {
    return undefined;
  }
};

const TABLES: Array<[name: string, doc: string, pattern: string]> = [
  [
    'CLOSING',
    'CL, CP, EX and SY: no break before them.',
    '[\\p{lb=CL}\\p{lb=CP}\\p{lb=EX}\\p{lb=SY}]',
  ],
  [
    'NOT_BEFORE',
    'IS, NS, CJ, IN, BA, HY and PO: no break before them.',
    '[\\p{lb=IS}\\p{lb=NS}\\p{lb=CJ}\\p{lb=IN}\\p{lb=BA}\\p{lb=HY}\\p{lb=PO}]',
  ],
  ['OPENING', 'OP: no break after it.', '\\p{lb=OP}'],
  ['NOT_AFTER', 'BB and PR: no break after them.', '[\\p{lb=BB}\\p{lb=PR}]'],
  ['QUOTE', 'QU: quotation marks of either direction.', '\\p{lb=QU}'],
  ['OPENING_QUOTE', 'Initial quotation marks.', '(?=\\p{lb=QU})\\p{gc=Pi}'],
  ['CLOSING_QUOTE', 'Final quotation marks.', '(?=\\p{lb=QU})\\p{gc=Pf}'],
];

/** One line per pattern argument: the code points it matches, as a regex class body. */
const PROGRAM = `
  no warnings;
  my @patterns = map { qr/$_/ } @ARGV;
  my @found = map { [] } @patterns;
  # Controls are left out: a tab never reaches these classes.
  for my $c (0x20 .. 0xD7FF, 0xE000 .. 0x10FFFF) {
    my $char = chr $c;
    for my $i (0 .. $#patterns) {
      next unless $char =~ $patterns[$i];
      my $ranges = $found[$i];
      if (@$ranges && $ranges->[-1][1] == $c - 1) { $ranges->[-1][1] = $c }
      else { push @$ranges, [$c, $c] }
    }
  }
  for my $ranges (@found) {
    for (@$ranges) {
      my ($a, $b) = @$_;
      printf '\\u{%x}', $a;
      print '-' if $b > $a + 1;
      printf '\\u{%x}', $b if $b > $a;
    }
    print "\\n";
  }
`;

function generate(): string {
  const classes = (perl(PROGRAM, ...TABLES.map(([, , pattern]) => pattern)) ?? '').split('\n');
  const header = `/**
 * Line breaking classes of UAX #14 that forbid a break next to a wide character.
 * Listed from the Unicode 15.0 data, so the answer does not follow the runtime.
 * Data © Unicode, Inc., under the Unicode License v3 (THIRD_PARTY_NOTICES.md).
 * Checked and rewritten by tests/unit/canvas-text-line-breaks.test.ts.
 */`;
  const tables = TABLES.map(
    ([name, doc], i) => `/** ${doc} */\nexport const ${name} =\n  /[${classes[i]}]/u;`,
  );
  return `${header}\n\n${tables.join('\n\n')}\n`;
}

const version = perl('print Unicode::UCD::UnicodeVersion()');

it.skipIf(!version?.startsWith('15.0.'))(
  'matches the Unicode 15.0 data',
  () => {
    const expected = generate();
    if (process.env.REGENERATE === '1') writeFileSync(FILE, expected);
    // The formatter may join or split a declaration line.
    const flat = (source: string) => source.replace(/=\s+\//g, '= /');
    expect(flat(readFileSync(FILE, 'utf8'))).toBe(flat(expected));
  },
  60_000,
);
