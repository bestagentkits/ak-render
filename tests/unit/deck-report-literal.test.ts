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
const compose = (report: string): Any => composeDeckOutline({ report, listOmitted: true });
const maybeStruck = (result: Any) =>
  result.diagnostics.filter((d: Any) => d.details?.rule === 'deck/maybe-struck');

describe('text inside an HTML block is literal', () => {
  it.each([
    ['<p>The area is 2*3*4 = 24 and a*b*c stays.</p>', 'The area is 2*3*4 = 24 and a*b*c stays.'],
    ['<p>Override __init__ and __name__.</p>', 'Override __init__ and __name__.'],
    ['<p>src/**/*.ts and docs/**/*.md</p>', 'src/**/*.ts and docs/**/*.md'],
    ['<p>C:\\_temp\\*.log or \\\\server\\share</p>', 'C:\\_temp\\*.log or \\\\server\\share'],
    ['<p>array[0](x) and `tick` ~~no~~</p>', 'array[0](x) and `tick` ~~no~~'],
    ['<p>![chart](q3.png) and **bold**</p>', '![chart](q3.png) and **bold**'],
    ['<p>&lt;b&gt; &amp; &#8364;5 &#x41;</p>', '<b> & €5 A'],
    ['<div>\n+ cheaper\n+ faster\n</div>', '+ cheaper + faster'],
    ['<div>\n- [X] Ship API\n- [ ] Billing\n</div>', '- [X] Ship API - [ ] Billing'],
  ])('%j', (source, text) => {
    expect(texts(source)).toEqual([text]);
  });

  it('keeps the lines and signs of preformatted text', () => {
    const diff = '<pre>\n- timeout = 30\n+ timeout = 60\nx = a*b*c `tick`\n</pre>';
    expect(texts(diff)).toEqual(['- timeout = 30', '+ timeout = 60', 'x = a*b*c `tick`']);
  });

  it('splits at block elements, list items and line breaks', () => {
    expect(texts('<ul>\n<li>one</li><li>two</li>\n</ul>\n<p>three<br>four</p>')).toEqual([
      'one',
      'two',
      'three',
      'four',
    ]);
  });

  it('leaves Markdown after a blank line as Markdown', () => {
    expect(texts('<div>\n\n**bold** and a*b\n\n</div>')).toEqual(['bold and a*b']);
  });

  it('counts lines past tags that stand on their own', () => {
    const uri = 'data:image/png;base64,AAAAAAAAAAAAAAAAAAAAAAAA';
    const read = readReport(`## A\n\n<div>\n<span>\nfirst ${uri}\n</span>\n</div>`);
    expect(read.parts.find((part) => part.kind === 'image')?.line).toBe(5);
  });
});

describe('backticks in an HTML block', () => {
  // The closing run of a pair that quotes nothing opens nothing either.
  it.each([
    '<p>Kiểu `Vec<u8>` <del>`We ship in March.`</del> đã bỏ.</p>',
    '<p>The type `Vec<T>` <s>`We ship in March.`</s> is gone.</p>',
    '<p>Điều kiện `a<b c="">` <del>`We ship in March.`</del> đã bỏ.</p>',
  ])('leave struck code struck after a generic: %j', (source) => {
    const read = readReport(`## A\n\n${source}`);
    expect(JSON.stringify(read.blocks)).not.toContain('March');
    expect(read.parts.map((part) => part.kind)).toContain('struck text');
  });

  it.each([
    '<p>The ` key opens it.</p>\n<p><del>We ship in March.</del></p>\n<p>We ship in June. Press ` again.</p>',
    '<p>The ` key opens it.</p><p><del>We ship in March.</del></p><p>We ship in June. Press ` again.</p>',
    '<ul>\n<li>Press ` once</li>\n<li><s>We ship in March.</s></li>\n<li>then ` twice</li>\n</ul>',
    '<div>\nThe ` key.\n<del>We ship in March.</del>\nPress ` again.\n</div>',
    '<div>a ` b<br><del>We ship in March.</del><br>c ` d</div>',
    '<p>Phím <code>`</code> mở bảng lệnh. <del>We ship in March.</del> Nhấn <code>`</code> lần nữa.</p>',
    '<p>Phím <kbd>`</kbd> mở. <s>We ship in March.</s> Nhấn <kbd>`</kbd>.</p>',
    '<p><span>a `</span> <del>We ship in March.</del> <span>` b</span></p>',
  ])('quote nothing across lines or elements: %j', (source) => {
    const read = readReport(`## A\n\n${source}`);
    expect(JSON.stringify(read.blocks)).not.toContain('March');
    expect(read.parts.map((part) => part.kind)).toContain('struck text');
  });

  // A lone backtick before a tag leaves the runs after it paired one off.
  it.each([
    '<p>Phím <kbd>`</kbd> mở console. Hàm `init` <del>`old()`</del> đã bỏ.</p>',
    '<p>Phím ` mở console.<br>Hàm `init` <del>`old()`</del> đã bỏ.</p>',
    '<ul><li>Phím ` mở console</li><li>Hàm `init` <del>`old()`</del> đã bỏ</li></ul>',
    '<p><b>Lưu ý:</b> dùng dấu ` <i>một lần</i>. Hàm `init` <del>`old()`</del> đã bỏ.</p>',
    '<p>Phím <kbd>`</kbd> mở. Hàm `init`<del>`old()`</del> đã bỏ.</p>',
    '<p>Phím <kbd>`</kbd> mở. Gọi `f()`<del>`old()`</del> đã bỏ.</p>',
    '<p>Phím <kbd>`</kbd> mở. Gọi `f()` <del> `old()` </del> đã bỏ.</p>',
    '<p>a ` <i>x</i> `init`<del>`old()`</del> và `</p>',
  ])('leave struck code struck after a lone backtick: %j', (source) => {
    const read = readReport(`## A\n\n${source}`);
    expect(JSON.stringify(read.blocks)).not.toContain('old()');
    expect(read.parts.map((part) => part.kind)).toContain('struck text');
  });

  // A backtick a `<kbd>` or `<code>` holds, or one a longer span holds, is
  // read and pairs with nothing; a lone one leaves a clean mention alone.
  it.each([
    '<p>Phím <kbd>`</kbd> mở. Gọi `f()`<del>`old()`</del> đã bỏ. Nhấn <kbd>`</kbd>.</p>',
    '<p>Phím <kbd>`</kbd> mở. Gọi `f()` <del> `old()` </del> Nhấn <kbd>`</kbd>.</p>',
  ])('leave struck code struck between two backtick keys: %j', (source) => {
    const read = readReport(`## A\n\n${source}`);
    expect(JSON.stringify(read.blocks)).not.toContain('old()');
    expect(read.parts.map((part) => part.kind)).toContain('struck text');
  });

  it.each([
    "<ul>\n<li>Don't use `<s>`; prefer `<del>`. The key ` is reserved.</li>\n</ul>",
    '<p>Dùng `` ` `` cho mã, `<del>` cho chữ bị gạch.</p>',
  ])('keep a tag that is only mentioned: %j', (source) => {
    const read = readReport(`## A\n\n${source}`);
    expect(JSON.stringify(read.blocks)).toContain('<del>');
    expect(read.mayBeStruck).toEqual([]);
  });

  it.each([
    ['<p>Use the `<s>` token.</p>', 'Use the `<s>` token.'],
    ['<p>Write `<del>` or `<strike>` here.</p>', 'Write `<del>` or `<strike>` here.'],
    ['<p>Type ` <del> ` or `<s>` as is.</p>', 'Type ` <del> ` or `<s>` as is.'],
  ])('quote a tag within one run of text: %j', (source, text) => {
    expect(texts(source)).toEqual([text]);
  });
});

describe('the label of a quoted alert', () => {
  it.each([
    ['a table', '| x |\n> |---|\n> | y |'],
    ['a footnote', '[^a]: A note.'],
    ['a table and a footnote', '| x |\n> |---|\n> | y |\n>\n> [^a]: A note.'],
  ])('passes over %s, which is only listed', (_, between) => {
    const report = `## A\n\n> [!WARNING]\n>\n> ${between}\n>\n> Do not deploy on Friday.`;
    expect(texts(report)).toEqual(['Do not deploy on Friday.']);
    expect(readReport(report).blocks.find((block) => block.level === 0)?.label).toBe('warning');
  });
});

describe('struck text that its block does not close', () => {
  it.each([
    ['<del>\nPhase 1: March.\n\nPhase 2: April.\n</del>\n\nNew plan: June.', '3-7'],
    ['<div><del>We ship in March.</div>\n\nWe ship in June.', '3'],
    ['<p><s>We ship in March.</p>', '3'],
    ['<table><tr><td><strike>Price $5</td></tr></table>', '3'],
    ['Budget is <del>$5,000\n\n$7,000</del> $9,000.', '3-5'],
    ['We ship.\n<del>\nin March.', '4-5'],
    ['<del>\n\nWe ship in March.\n\n</del>\n\nWe ship in June.', '3-7'],
  ])('is said to be possibly struck: %j', (body, lines) => {
    const result = compose(`## Plan\n\n${body}`);
    const [warning, ...more] = maybeStruck(result);
    expect(more).toEqual([]);
    expect(warning?.message).toMatch(new RegExp(`lines? ${lines}\\b.*may be struck`, 'u'));
    expect(JSON.stringify(result.spec)).not.toMatch(/<(?:del|s|strike)>/u);
  });

  it.each([
    'Use the <s> token.',
    'Use the <del> element.\n\n`</del>` closes it.',
    'Use `<del>` here.\n\n```\n<del>\n```',
    '<del>one</del> and <s>two</s> and three.',
    'Use the <s> token.\n\n<s>old</s> new.',
    '<div>\nUse `<s>` here.\n</div>',
  ])('stays quiet: %j', (body) => {
    expect(maybeStruck(compose(`## Plan\n\n${body}`))).toEqual([]);
  });
});

describe('a tag read as quoted that may be a real one', () => {
  const press = (held: string) =>
    `<p>Press ${held} to open. Call \`f()\`<del>\`old()\`</del> gone. Press ${held}.</p>`;
  it.each([
    press('<kbd>Ctrl+`</kbd>'),
    press('<b>`</b>'),
    '<ul><li>Key: `<del>`:root is loaded</del></li></ul>',
    '<p><kbd>Ctrl+`</kbd> f `a()`<del>`old()`</del>`b` <kbd>Alt+`</kbd></p>',
  ])('is said to be possibly struck: %j', (body) => {
    expect(maybeStruck(compose(`## Plan\n\n${body}`))).toHaveLength(1);
  });

  it.each([
    '<p>Use `<del>` to strike text.</p>',
    '<p>Use `<del>` and `</del>` around it.</p>',
    '<p>Press <kbd>`</kbd>, then use `<del>` to strike.</p>',
    '<p>Use `<del>` here, as in <del>old</del> this.</p>',
    '<p><b>`ls`</b> and `<del>` are both mentioned.</p>',
  ])('stays quiet for a mention: %j', (body) => {
    expect(maybeStruck(compose(`## Plan\n\n${body}`))).toEqual([]);
  });
});

const BOUND = 2_000;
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

/** Backtick runs of each length from 1, up to about `size` characters. */
function ticks(size: number): string {
  let out = '';
  for (let n = 1; out.length + n + 1 < size; n += 1) out += `${'`'.repeat(n)}a`;
  return out;
}

describe('costly shapes near the size limit', () => {
  const brackets = `${']'.repeat(3900)}\n`.repeat(25);
  const emphasis = `${'a*'.repeat(499)}\n`.repeat(98);
  it.each([
    ['lines after an indented line under a table', `a|b\n-|-\n    x\n${brackets}`],
    ['lines after a list item that ends a table', `a|b\n-|-\n2. x\n${emphasis}`],
    ['lines after a star that ends a table', `a|b\n-|-\n*\n${emphasis}`],
    ['lines under an indented delimiter', `a|b\n    :-|-\n${brackets.slice(0, 40_000)}`],
    ['many empty fences', '```\n```\n'.repeat(12_400)],
    ['many fences before many blank lines', `${'```\n```\n'.repeat(3000)}${'\n'.repeat(70_000)}x`],
    ['many list lines in HTML', `<div>\n${'- a\n'.repeat(24_900)}`],
    ['many paragraphs in HTML', `<div>\n${'<p>a</p>\n'.repeat(11_000)}`],
    ['backtick runs of many lengths', ticks(97_000)],
    [
      'many tags that cannot be read',
      Array.from({ length: 4000 }, (_, i) => `<q${i} a="\n\n`).join(''),
    ],
    ['many comments among blank lines', `<div>\n${' \n<!---->'.repeat(9000)}`],
    ['many struck names', 'a <s> '.repeat(16_000)],
    [
      'many struck openers and later closers',
      `${'<p><s>a</p>\n'.repeat(4000)}\n${'b</s>\n\n'.repeat(4000)}`,
    ],
    ['many lone struck tags', 'a\n<del>\n'.repeat(11_000)],
    ['many tags after words', `<div>\n${'a<b>'.repeat(24_000)}`],
    ['many references', `<div>\n${'&amp;&#1;&bogus;'.repeat(6000)}`],
    ['many preformatted lines', `<pre>\n${'a\n'.repeat(49_000)}</pre>`],
  ])('%s', { timeout: 120_000 }, (_, body) => {
    expect(cpu(() => readReport(`## A\n\n${body}`))).toBeLessThan(BOUND);
  });
});

describe('a slide with no objects', () => {
  const empty = (id?: string, notes?: string) => ({
    ...(id === undefined ? {} : { id }),
    ...(notes === undefined ? {} : { notes }),
    objects: [],
  });
  const plan = (id?: string) => ({
    ...(id === undefined ? {} : { id }),
    objects: [{ type: 'text', slot: 'title', text: 'Plan' }],
  });
  const carried = (before: Any[], after: Any[]) => {
    const next: Any = { slides: after };
    carryDeckIds(next, { slides: before } as Any, new Set());
    return next.slides.map((slide: Any) => slide.id);
  };

  it('keeps its id when only its notes change', () => {
    expect(carried([empty('a', 'a'), plan('p')], [empty(undefined, 'b'), plan()])).toEqual([
      'a',
      'p',
    ]);
    expect(carried([plan('p'), empty('a')], [plan(), empty(undefined, 'new')])).toEqual(['p', 'a']);
    expect(
      carried(
        [empty('a', '1'), empty('b', '2'), plan('p')],
        [empty(undefined, '3'), empty(undefined, '4'), plan()],
      ),
    ).toEqual(['a', 'b', 'p']);
  });

  it('is new when its place or number differs', () => {
    expect(carried([empty('a', '1'), plan('p')], [plan(), empty(undefined, '2')])).toEqual([
      'p',
      undefined,
    ]);
    expect(
      carried([empty('a', '1'), plan('p')], [empty(undefined, '2'), empty(undefined, '3'), plan()]),
    ).toEqual([undefined, undefined, 'p']);
  });
});

describe('the warning about text that may be struck', () => {
  it('names each place once, and how to write a mention', () => {
    const result = composeDeckOutline({
      report: '# T\n\n## S\n\n<div><del>We ship in May. <s>Or June.</div>\n',
    });
    const said = result.diagnostics.find((d) => d.details?.rule === 'deck/maybe-struck');
    expect(said?.message).toContain('text at line 5 may be struck');
    expect(said?.message).toContain('written as &lt;del&gt;');
  });
});
