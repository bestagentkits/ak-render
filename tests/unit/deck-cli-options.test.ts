import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { quote } from '../../src/shell-quote.js';

const dir = mkdtempSync(join(tmpdir(), 'deck-options-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const deck = join(dir, 'deck.yaml');
writeFileSync(
  deck,
  'kind: deck\nversion: 1\nmeta: { title: Options, lang: en }\ntheme: editorial\nslides:\n  - id: a\n    layout: cover\n    objects:\n      - { type: text, text: Hello }\n',
);

async function cli(...args: string[]) {
  let out = '';
  let err = '';
  const code = await run(args, {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}

const LONG =
  'What customers told us about the way their weekly reports reach the people who decide, and why that takes so long today';
/** A 12-item agenda is likely cut with common fonts but not certainly. */
const likely = join(dir, 'likely.json');
writeFileSync(
  likely,
  JSON.stringify({
    kind: 'deck',
    version: 1,
    meta: { title: 'Agenda', lang: 'en' },
    slides: [
      {
        id: 'a',
        layout: 'agenda',
        objects: [
          { type: 'text', slot: 'title', text: 'Agenda' },
          { type: 'text', slot: 'body', items: Array.from({ length: 12 }, () => LONG) },
        ],
      },
    ],
  }),
);
/** Far more than any face fits. */
const over = join(dir, 'over.json');
writeFileSync(
  over,
  readFileSync(likely, 'utf8').replace(
    /"items":\[[^\]]*\]/u,
    () => `"items":${JSON.stringify(Array.from({ length: 12 }, () => `${LONG} ${LONG} ${LONG}`))}`,
  ),
);
const page = join(dir, 'page.yaml');
writeFileSync(
  page,
  'version: 1\nmeta: { title: Page }\nblocks:\n  - { type: markdown, content: Hello }\n',
);

describe('--strict and --allow-overflow through the entry point', () => {
  it.each([
    ['compile', []],
    ['compile', ['--json']],
    ['validate', []],
    ['validate', ['--json']],
  ])('%s %j refuses a likely cut deck with --strict and writes nothing', async (command, json) => {
    const out = join(dir, `strict-${command}${json.length}.html`);
    const args = command === 'compile' ? [likely, '--out', out] : ['validate', likely];
    expect((await cli(...args, ...json)).code).toBe(0);
    rmSync(out, { force: true });
    const strict = await cli(...args, '--strict', ...json);
    expect(strict.code).toBe(1);
    expect(strict.out + strict.err).toContain('likely');
    expect(strict.err).not.toContain('only applies');
    expect(existsSync(out)).toBe(false);
  });

  it('writes a clipped deck only with --allow-overflow, when compiling and when validating', async () => {
    const out = join(dir, 'over.html');
    expect((await cli(over, '--out', out)).code).toBe(1);
    expect(existsSync(out)).toBe(false);
    expect((await cli('validate', over)).code).toBe(1);
    expect((await cli('validate', over, '--allow-overflow')).code).toBe(0);
    expect((await cli(over, '--out', out, '--allow-overflow')).code).toBe(0);
    expect(existsSync(out)).toBe(true);
  });

  it.each([
    ['compile', [page, '--out', join(dir, 'page.html')]],
    ['validate', ['validate', page]],
    ['compose', ['compose', page]],
    ['repair', ['repair', page]],
  ])('still refuses --strict for %s of anything but a deck', async (_, args) => {
    const result = await cli(...args, '--strict');
    expect(result.code).toBe(2);
    expect(result.err).toContain('--strict only applies to');
    expect(existsSync(join(dir, 'page.html'))).toBe(false);
    const json = await cli(...args, '--strict', '--json');
    expect(JSON.parse(json.out)).toMatchObject({ ok: false, code: 'usage' });
  });
});

describe('control characters in deck text', () => {
  const ESC = '\u001b';
  // Sets the window title, clears the screen, and a one-byte C1 introducer.
  const nasty = `${ESC}]0;owned\u0007${ESC}[2J\u009b\r`;
  const chart = {
    type: 'chart',
    slot: 'chart',
    chart: 'column',
    categories: Array.from({ length: 12 }, (_, i) => `${nasty}c${i}`),
    series: ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({
      name: `${nasty}${name}`,
      values: Array.from({ length: 12 }, (_, i) => 1000 + i),
    })),
  };
  const file = join(dir, 'nasty.json');
  writeFileSync(
    file,
    JSON.stringify({
      kind: 'deck',
      version: 1,
      meta: { title: `${nasty}Title`, lang: 'en' },
      slides: [{ id: 's', layout: 'chart', objects: [chart] }],
    }),
  );
  const raw = /(?![\n\t])\p{Cc}/u;

  it.each([
    ['compile', [file, '--out', join(dir, 'nasty.html')]],
    ['validate', ['validate', file]],
    ['export', ['export', file, '--format', 'pptx', '--out', join(dir, 'nasty.pptx')]],
  ])('are escaped in what %s prints', async (_, args) => {
    const result = await cli(...args);
    expect(result.err).toContain('\\u001b]0;owned');
    expect(result.err).not.toMatch(raw);
    expect(result.out).not.toMatch(raw);
  });

  it('are escaped in the title validate prints for a page', async () => {
    const page = join(dir, 'nasty-page.json');
    writeFileSync(
      page,
      JSON.stringify({
        version: 1,
        meta: { title: `${nasty}Title` },
        blocks: [{ type: 'text', text: 'a' }],
      }),
    );
    const result = await cli('validate', page);
    expect(result.code, result.err).toBe(0);
    expect(result.out).toContain('title: \\u001b]0;owned');
    expect(result.out).not.toMatch(raw);
  });
});

describe('command line options on a deck', () => {
  it('draws the deck in the preset --theme names', async () => {
    const own = join(dir, 'own.html');
    const other = join(dir, 'other.html');
    expect((await cli(deck, '--out', own)).code).toBe(0);
    expect((await cli(deck, '--out', other, '--theme', 'terminal-mono')).code).toBe(0);
    expect(readFileSync(other, 'utf8')).not.toBe(readFileSync(own, 'utf8'));
  });

  it('refuses a preset that does not exist, when compiling and when validating', async () => {
    const out = join(dir, 'unknown.html');
    const compiled = await cli(deck, '--out', out, '--theme', 'no-such-preset');
    expect(compiled.code).toBe(2);
    expect(compiled.err).toContain('no-such-preset');
    expect(compiled.err).toContain('ak-render themes');
    expect(existsSync(out)).toBe(false);
    const validated = await cli('validate', deck, '--theme', 'no-such-preset');
    expect(validated.code).toBe(2);
  });

  it('refuses --editable when validating, which writes no file', async () => {
    const result = await cli('validate', deck, '--editable');
    expect(result.code).toBe(2);
    expect(result.err).toContain('editable');
  });

  it.each(['pdf', 'png'])('names the deck and the way out for %s export', async (format) => {
    const result = await cli('export', deck, '--format', format, '--out', join(dir, `x.${format}`));
    expect(result.code).toBe(2);
    expect(result.err).toContain('deck');
    expect(result.err).toContain(`--out ${quote(join(dir, 'deck.html'))}`);
    expect(result.err).toContain('--format pptx');
    expect(result.err).not.toContain('unknown meta field');
  });

  it('refuses --theme-file by name, when compiling and when validating', async () => {
    const out = join(dir, 'themed.html');
    for (const args of [
      [deck, '--out', out],
      ['validate', deck],
    ]) {
      const result = await cli(...args, '--theme-file', join(dir, 'nothing.json'));
      expect(result.code).toBe(2);
      expect(result.err).toContain('--theme-file');
    }
    expect(existsSync(out)).toBe(false);
  });

  it.each([
    ['repair', 'ak-render validate'],
    ['motion audit', 'ak-render audit-ui'],
  ])('says that %s does not work on a deck and writes nothing', async (command, check) => {
    const words = command.split(' ');
    const out = join(dir, `${words.join('-')}.yaml`);
    const result = await cli(...words, deck, ...(command === 'repair' ? ['--out', out] : []));
    expect(result.code).toBe(2);
    expect(result.out).toBe('');
    expect(result.err).toContain('does not work on a deck');
    for (const next of [check, `--out ${quote(join(dir, 'deck.html'))}`, '--format pptx']) {
      expect(result.err).toContain(next);
    }
    expect(existsSync(out)).toBe(false);
    const json = await cli(...words, deck, '--json');
    expect(JSON.parse(json.out)).toMatchObject({ ok: false, code: 'usage' });
  });
});
