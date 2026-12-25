import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { run } from '../../src/cli.js';
import { compileDeck } from '../../src/deck/html/compile.js';
import { compilePresenterDeck } from '../../src/deck/presenter/compile-presenter.js';
import { PRIVATE_SENTINELS, rehearsalDeck } from '../helpers/presenter-deck.js';

const dir = mkdtempSync(join(tmpdir(), 'deck-presenter-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const deck = join(dir, 'deck.json');
writeFileSync(deck, JSON.stringify(rehearsalDeck()));
const page = join(dir, 'page.yaml');
writeFileSync(
  page,
  'version: 1\nmeta: { title: Page }\nblocks:\n  - { type: markdown, content: Hi }\n',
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

/** The data of one of the presenter file's inert elements. */
function embedded<T>(html: string, id: string): T {
  const open = `<script type="application/json" id="${id}">`;
  const from = html.indexOf(open) + open.length;
  return JSON.parse(html.slice(from, html.indexOf('</script>', from))) as T;
}

describe('compilePresenterDeck', () => {
  const published = compileDeck(rehearsalDeck()).html;
  const { html } = compilePresenterDeck(rehearsalDeck());
  const inner = embedded<{ preview: string; audience: string }>(html, 'ak-presenter-deck');

  it('embeds the published bytes, and adds only the listener for the audience window', () => {
    expect(inner.preview).toBe(published);
    const added = inner.audience.length - published.length;
    expect(added).toBeGreaterThan(0);
    const at = published.indexOf('}());</script>') + '}());'.length;
    expect(inner.audience.slice(0, at) + inner.audience.slice(at + added)).toBe(published);
    for (const sentinel of PRIVATE_SENTINELS) {
      expect(published).not.toContain(sentinel);
      expect(inner.audience).not.toContain(sentinel);
    }
  });

  it('keeps notes and timing of visible slides only', () => {
    const data = embedded<{ slides: object[] }>(html, 'ak-presenter-notes');
    expect(data.slides.map((s) => Object.keys(s).sort())).toEqual([
      ['duration', 'id', 'notes', 'section'],
      ['duration', 'id', 'notes', 'section'],
      ['duration', 'id'],
    ]);
    for (const absent of ['HIDDEN-OBJECT', 'HIDDEN-SLIDE', 'HIDDEN-NOTES', 'SOURCE']) {
      expect(html).not.toContain(`SENTINEL-${absent}`);
    }
    // Notes are data: markup in them cannot end the element that holds them.
    expect(html).not.toContain('</script><img');
  });

  it('is deterministic and reaches no network', () => {
    expect(compilePresenterDeck(rehearsalDeck()).html).toBe(html);
    expect(html).toContain('connect-src &#39;none&#39;');
    expect(html).not.toMatch(/\b(?:src|href)="https?:/u);
  });

  it('is written by --presenter, which says the file is private', async () => {
    const out = join(dir, 'presenter.html');
    const result = await cli(deck, '--presenter', '--out', out);
    expect(result.code).toBe(0);
    expect(result.err).toContain('speaker notes');
    expect(readFileSync(out, 'utf8')).toContain('SENTINEL-NOTES-ONE');
    const json = await cli(deck, '--presenter', '--out', out, '--json');
    expect(JSON.parse(json.out)).toMatchObject({ presenter: true, private: true, slides: 3 });
  });

  it.each([
    [[deck, '--presenter', '--editable'], 'two different files'],
    [[page, '--presenter'], 'only applies to a deck'],
    [['validate', deck, '--presenter'], 'no effect on a deck'],
  ])('refuses %#', async (args, message) => {
    const result = await cli(...args);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain(message);
  });
});
