import { describe, expect, it } from 'vitest';
import { carryDeckIds } from '../../src/deck/agent/carry-ids.js';
import { composeDeckOutline } from '../../src/deck/agent/outline-compose.js';
import { ReportTooCostly } from '../../src/deck/agent/report-limits.js';
import { readReport } from '../../src/deck/agent/report-tree.js';

// biome-ignore lint/suspicious/noExplicitAny: replies and specs are read loosely.
type Any = any;

const texts = (report: string) =>
  readReport(report)
    .blocks.filter((block) => block.level === 0)
    .map((block) => block.text);
const labels = (report: string) =>
  readReport(report)
    .blocks.filter((block) => block.level === 0)
    .map((block) => [block.label, block.text]);
const compose = (report: string): Any => composeDeckOutline({ report, listOmitted: true });

/** Reports from a seed: the same seed is the same report. */
function random(seed: number) {
  let state = seed >>> 0 || 1;
  return (below: number) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % below;
  };
}

/** What one block writes and what its reader sees of it, as words in order. */
interface Block {
  source: string;
  seen: string[];
  /** Words a reader does not see, which must reach no passage. */
  unseen: string[];
}

function generated(seed: number) {
  const pick = random(seed);
  let count = 0;
  const word = () => {
    count += 1;
    return `w${seed}x${count}`;
  };
  const plain = (source: string, seen: string[], unseen: string[] = []): Block => ({
    source,
    seen,
    unseen,
  });
  const SIGNS = [
    '2026.',
    '> 500',
    '- 5',
    '+ 12%',
    '# 1',
    '```',
    '2025.',
    '>90%',
    '* 3',
    '1) 7',
    '$4',
  ];
  const signed = () => {
    const sign = SIGNS[pick(SIGNS.length)] as string;
    const w = word();
    return { text: `${sign} ${w}`, tokens: [...sign.split(' '), w] };
  };
  const hostile = [
    () => {
      const w = word();
      return plain(`The <s> tag ${w}.`, ['The', '<s>', 'tag', `${w}.`]);
    },
    () => {
      const [a, b] = [word(), word()];
      return plain(`Keep <del> ${a}.\n\n\`</del>\` ${b}`, ['Keep', '<del>', `${a}.`, '</del>', b]);
    },
    () => {
      const [a, b] = [word(), word()];
      return plain(`~~${a}~~ ${b}`, [b], [a]);
    },
    () => {
      const [a, b] = [word(), word()];
      return plain(`<s>${a}</s> ${b}`, [b], [a]);
    },
    () => {
      const [a, b] = [word(), word()];
      return plain(`<p><strike>${a}</strike> ${b}</p>`, [b], [a]);
    },
    () => {
      const [a, b] = [word(), word()];
      // A name no passage mentions, so no earlier mention pairs with its closer.
      return plain(`<div>\n<strike> ${a}\n</div>\n\n<div>\n${b} </strike>\n</div>`, [a, b]);
    },
  ];
  hostile.push(
    () => plain('| a |\n|---|\n| use <template> here |', []),
    () => plain('| a |\n|---|\n| <script> |', []),
    () => {
      const mark = word();
      return plain(`See.[^${mark}]\n\n[^${mark}]: an <svg> icon`, ['See.']);
    },
  );
  const kinds = [
    () => {
      const w = word();
      return plain(`The ${w} shipped.`, ['The', w, 'shipped.']);
    },
    () => {
      const line = signed();
      return plain(`<p>${line.text}</p>`, line.tokens);
    },
    () => {
      const lines = Array.from({ length: 1 + pick(3) }, signed);
      return plain(
        `<div>\n${lines.map((line) => line.text).join('\n')}\n</div>`,
        lines.flatMap((line) => line.tokens),
      );
    },
    () => {
      const [a, b] = [signed(), signed()];
      return plain(`<table><tr><td>${a.text}</td><td>${b.text}</td></tr></table>`, [
        ...a.tokens,
        ...b.tokens,
      ]);
    },
    () => {
      const [a, b] = [word(), word()];
      return plain(`<div>\n- ${a}\n- *${b}*\n</div>`, ['-', a, '-', `*${b}*`]);
    },
    () => {
      const [a, b] = [word(), word()];
      return plain(`<div>\n${a} is\n\u00a0\n- ${b}\n</div>`, [a, 'is', '\u00a0', '-', b]);
    },
    ...hostile,
  ];
  const sections = Array.from({ length: 1 + pick(5) }, () => {
    const struck = pick(5) === 0;
    const title = word();
    const blocks = Array.from({ length: 1 + pick(4) }, () =>
      (kinds[pick(kinds.length)] as () => Block)(),
    );
    return { title, struck, blocks };
  });
  const source = sections
    .map(({ title, struck, blocks }) =>
      [`## ${struck ? `~~${title}~~` : title}`, ...blocks.map((block) => block.source)].join(
        '\n\n',
      ),
    )
    .join('\n\n');
  return { source, sections };
}

/** Each visible word of a generated report, in order, under its own heading. */
function check(seed: number): void {
  const { source, sections } = generated(seed);
  const read = readReport(source);
  const got: { title: string; words: string[] }[] = [];
  for (const block of read.blocks) {
    if (block.level > 0) got.push({ title: block.text, words: [] });
    else got.at(-1)?.words.push(...block.text.split(' '));
  }
  const expected = sections.map(({ title, struck, blocks }) => ({
    title: struck ? '' : title,
    words: blocks.flatMap((block) => block.seen),
  }));
  expect(got, source).toEqual(expected);
  const unseen = sections.flatMap((s) => [
    ...(s.struck ? [s.title] : []),
    ...s.blocks.flatMap((block) => block.unseen),
  ]);
  const shown = new Set(got.flatMap((s) => [s.title, ...s.words]));
  expect(
    unseen.filter((w) => shown.has(w)),
    source,
  ).toEqual([]);
  if (unseen.length > 0) expect(read.parts.map((part) => part.kind)).toContain('struck text');
}

/** A larger run: `DECK_REPORT_SEEDS=20000`. */
const SEEDS = Number(process.env.DECK_REPORT_SEEDS ?? 600);

describe('generated reports that mix Markdown and HTML', () => {
  it('keep every visible word in order under its own heading', { timeout: 600_000 }, () => {
    for (let seed = 1; seed <= SEEDS; seed += 1) check(seed);
  });
});

const BOUND = 12_000;
const LIMIT = 100_000;
const cpu = (run: () => void) => {
  const start = process.cpuUsage();
  try {
    run();
  } catch (error) {
    if (!(error instanceof ReportTooCostly)) throw error;
  }
  const spent = process.cpuUsage(start);
  return (spent.user + spent.system) / 1000;
};
const filled = (head: string, unit: string, tail: string) =>
  head + unit.repeat(Math.floor((LIMIT - head.length - tail.length) / unit.length)) + tail;

describe('anything read is read in bounded time', () => {
  // Patterns that backtrack once per character take many seconds at this size.
  it.each([
    ['a run of underscores', filled('a', '_', 'a')],
    ['tildes in code in struck text', filled('~~`', '~', 'x`~~')],
    ['tildes in struck text in HTML', filled('<div>\n~~`', '~', 'x`~~\n</div>')],
    ['spaces in a row under a header', filled('a|b\n:-', ' ', 'x|')],
    ['a line separator after a tilde fence', filled('~~~', '~', '\u2028x')],
    ['one line of list markers', filled('', '- ', 'x')],
    ['one line of quote markers', filled('', '> ', 'x')],
  ])('%s', { timeout: 60_000 }, (_, source) => {
    expect(cpu(() => readReport(source))).toBeLessThan(2_000);
  });

  it.each([
    ['blank-looking lines', filled('', `${']'.repeat(3900)}\n\u00a0\n`, '')],
    ['form feed lines', filled('', `${']'.repeat(3900)}\n\f\n`, '')],
    ['a fence in an HTML block', filled('<div>\n```\n', ']', '\n```\n</div>')],
    ['fences in an HTML block', filled('<div>\n```\n', '![a', '\n```\n</div>')],
    ['indented text in an HTML block', filled('<div>\n', `    ${'<!a'.repeat(40)}\n`, '</div>')],
    ['list lines in HTML', filled('<div>\n', '- a\n', '</div>')],
    ['no-break space indents', filled('a\n', `\u00a0\u00a0\u00a0\u00a0${'*a '.repeat(30)}\n`, '')],
  ])('%s', { timeout: 60_000 }, (_, source) => {
    expect(cpu(() => readReport(source))).toBeLessThan(BOUND);
  });

  it('refuses a passage that only looks split by blank lines', () => {
    const source = `${']'.repeat(3900)}\n\u00a0\n`.repeat(3);
    expect(() => readReport(source)).toThrow(ReportTooCostly);
  });
});

describe('text of raw HTML is kept as written', () => {
  it.each([
    ['<p>2026. Revenue doubled.</p>', '2026. Revenue doubled.'],
    ['<table><tr><td>> 500 ms</td></tr></table>', '> 500 ms'],
    ['<table><tr><td>- 5 degrees</td></tr></table>', '- 5 degrees'],
    ['<table><tr><td>2025.</td></tr></table>', '2025.'],
    ['<div>\n+ 12%\n</div>', '+ 12%'],
    ['<div>\n>90% of users churn\n</div>', '>90% of users churn'],
    ['<p># 1 priority</p>', '# 1 priority'],
    ['<p>``` marks a fence</p>', '``` marks a fence'],
  ])('%j', (source, text) => {
    expect(texts(source)).toEqual([text]);
  });

  it('keeps the backticks that name a fence', () => {
    expect(texts('<div>\n``` opens\n``` closes\n</div>')).toEqual(['``` opens ``` closes']);
  });

  it('keeps signs and numbers over several lines', () => {
    expect(texts('<div>\n- 5\n- 3\n</div>')).toEqual(['- 5 - 3']);
    expect(texts('<pre>\n- 5\n- 3\n</pre>')).toEqual(['- 5', '- 3']);
  });
});

describe('a struck element ends with its block', () => {
  it.each([
    'Use <s> for it.\n\nRollout is `</s>` Friday.',
    'Use <del> for it.\n\n```\n</del>\n```\n\nRollout is Friday.',
    'Use <strike> for it. `</strike>` Rollout is Friday.',
    '<div>\n<s> Use it.\n</div>\n\nRollout is Friday. </s>',
    '<div>\n<s> Use it. <!-- </s> --> Rollout is Friday.\n</div>',
    '<div>\n<s> Use it. `</s>` Rollout is Friday.\n</div>',
  ])('%j', (source) => {
    expect(texts(source).join(' ')).toContain('Friday.');
  });

  it('is not closed early by a closer inside a script', () => {
    const source = '<div><s><script>"</s>"</script>secret</s> shown</div>';
    expect(texts(source)).toEqual(['shown']);
  });
});

describe('content under a struck heading', () => {
  it('has a section of its own', () => {
    const result = compose('## Done\n\nShipped.\n\n## ~~Dropped~~\n\nStill open.');
    const slides = result.spec.slides.filter((slide: Any) => slide.section);
    const holder = slides.find((slide: Any) => JSON.stringify(slide).includes('Still open.'));
    expect(holder.section).not.toBe('Done');
    expect(JSON.stringify(result.spec)).not.toContain('Dropped');
  });
});

describe('labels', () => {
  it('come from the source text only', () => {
    expect(labels('- `[x]` marks done')).toEqual([[undefined, '[x] marks done']]);
    expect(labels('- \\[x] marks done')).toEqual([[undefined, '[x] marks done']]);
    expect(labels('<ul><li>[x] marks done</li></ul>')).toEqual([[undefined, '[x] marks done']]);
    expect(labels('> `[!NOTE]` marks a note')).toEqual([[undefined, '[!NOTE] marks a note']]);
  });

  it('pass from a tag alone to the next passage of its quote', () => {
    expect(labels('> [!WARNING]\n>\n> Back up.\n\nAfter.')).toEqual([
      ['warning', 'Back up.'],
      [undefined, 'After.'],
    ]);
    expect(labels('> [!CAUTION]\n> - Back up.\n> - Test.')).toEqual([
      ['caution', 'Back up.'],
      [undefined, 'Test.'],
    ]);
    expect(labels('> [!NOTE]\n\nAfter.')).toEqual([[undefined, 'After.']]);
  });
});

describe('ids carried onto a whole replacement', () => {
  const slide = (title: string, id?: string, notes?: string) => ({
    ...(id === undefined ? {} : { id }),
    ...(notes === undefined ? {} : { notes }),
    objects: [{ type: 'text', slot: 'title', text: title }],
  });
  const carried = (before: Any[], after: Any[]) => {
    const next: Any = { slides: after };
    carryDeckIds(next, { slides: before } as Any, new Set());
    return next.slides.map((s: Any) => s.id);
  };

  it('pair equal looks in order when there are as many on both sides', () => {
    const before = [slide('Demo', 'a', 'one'), slide('Demo', 'b', 'two')];
    const after = [slide('Demo', undefined, 'uno'), slide('Demo', undefined, 'dos')];
    expect(carried(before, after)).toEqual(['a', 'b']);
  });

  it('never follow a note alone to a slide with another title', () => {
    const before = [
      slide('Risks', 'r1'),
      slide('Risks', 'r2', 'the note'),
      slide('Plan', 'p1'),
      slide('Plan', 'p2'),
    ];
    const after = [
      slide('Risks'),
      slide('Risks'),
      slide('Plan', undefined, 'the note'),
      slide('Plan'),
    ];
    expect(carried(before, after)[2]).not.toBe('r2');
  });
});

describe('passages at their limit, many of them', () => {
  const full = (unit: string, per: number, before = '', after = '\n\n') => {
    const passage = `${before}${unit.repeat(per)}${after}`;
    return passage.repeat(Math.floor((LIMIT - 20) / passage.length));
  };
  it.each([
    ['brackets', full(']', 3900)],
    ['link ends', full('](', 1900)],
    ['brackets in list lines of HTML', `<div>\n${full(']', 3900, '- ', '\n')}</div>`],
    ['angles in list lines of HTML', `<div>\n${full('a<!a', 990, '- ', '\n')}</div>`],
    ['emphasis in list lines of HTML', `<div>\n${full('*a ', 499, '- ', '\n')}</div>`],
  ])('%s', { timeout: 120_000 }, (_, source) => {
    expect(cpu(() => readReport(source))).toBeLessThan(BOUND);
  });
});

/** Pieces that cost the parser, or a pattern, something to read. */
const UNITS = [
  'a|b\n-|-\n',
  '    x\n',
  '2. x\n',
  '*\n',
  '```\n```\n',
  '<s>',
  '</s>\n\n',
  '&',
  '&amp;',
  '<br>',
  '<li>',
  '`a',
  '``a',
  '<q a="',
  '<del>\n',
  ']',
  '](',
  '![a',
  'a<!a',
  '<a ',
  '<',
  '*a ',
  '_',
  '~',
  '`',
  '```',
  '- ',
  '> ',
  '1. ',
  '|',
  ':-',
  ' ',
  '\u00a0',
  '\f',
  '\u2028',
  '\n',
  '\n\n',
  '    ',
  '#',
  '=',
  '<div>',
  '</div>',
  '<pre>',
  '<s>',
  '</s>',
  '<!--',
  '-->',
  '[^1]',
  'a',
  '.',
  '"',
  "'",
  '=',
  '&amp;',
  '\\',
];

/** A larger run: `DECK_COST_SEEDS=2000`. */
const COSTS = Number(process.env.DECK_COST_SEEDS ?? 30);

describe('seeded mixtures of costly pieces', () => {
  it('are read or refused in bounded time', { timeout: 3_600_000 }, () => {
    for (let seed = 1; seed <= COSTS; seed += 1) {
      const pick = random(seed * 7919);
      const chosen = Array.from({ length: 1 + pick(4) }, () => UNITS[pick(UNITS.length)] as string);
      const repeats = 1 + pick(2) * pick(3000);
      const unit = chosen.map((piece) => piece.repeat(1 + (pick(3) === 0 ? repeats : 0))).join('');
      const head = ['', '<div>\n', '<p>', '- ', '> ', '## ', '|a|\n|-|\n|'][pick(7)] as string;
      const source = filled(head, unit.slice(0, 50_000), '');
      expect(
        cpu(() => readReport(source)),
        JSON.stringify([seed, head, chosen, repeats]),
      ).toBeLessThan(BOUND);
    }
  });
});
