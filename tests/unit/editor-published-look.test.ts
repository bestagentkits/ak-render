import { describe, expect, it } from 'vitest';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { longWord } from '../../src/editor/runtime/published-look.js';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { stringsFor } from '../../src/editor/runtime/strings.js';
import { compile } from '../../src/render/render.js';

// Edit mode draws these around the editable text itself, so they have to say
// what the compiler writes into the published page.
const compiled = (block: Record<string, unknown>, locale = 'en'): string =>
  compile({ version: 1, meta: { title: 'Parity', locale }, blocks: [block] }, {}).html;

describe('the published look Edit mode repeats', () => {
  it('sizes a long hero word the way the compiler does', () => {
    for (const title of [
      'Short one',
      'Quarterly report',
      'Observability',
      'MMMM WWWW',
      'ĐỊNH HƯỚNG chiến-lược',
      'Antidisestablishmentarianism-and-then-some-more',
    ]) {
      const written = /<h1(?: data-ak-word="(\d+)")?>/u.exec(compiled({ type: 'hero', title }));
      expect(written, title).not.toBeNull();
      expect(longWord(title), title).toBe(written?.[1] ?? null);
    }
  });

  it('writes the same word above a callout of each tone, in the page language', () => {
    for (const locale of ['en', 'vi']) {
      const words = stringsFor(locale).tones as Record<string, string>;
      for (const tone of ['info', 'success', 'warning', 'danger']) {
        const written = /<p class="ak-label">(?:<svg[\s\S]*?<\/svg>)?([^<]*)<\/p>/u.exec(
          compiled({ type: 'callout', tone, title: 'Title', text: 'Body.' }, locale),
        );
        expect(words[tone], `${locale} ${tone}`).toBe(written?.[1]);
      }
    }
  });

  it('speaks Vietnamese for every way a Vietnamese locale is written', () => {
    for (const locale of ['vi', 'VI', 'vi-VN', 'vi_VN', 'vi-Latn-VN']) {
      expect(stringsFor(locale), locale).toBe(stringsFor('vi'));
    }
    for (const locale of ['en', 'vie', 'video', undefined]) {
      expect(stringsFor(locale), String(locale)).toBe(stringsFor('en'));
    }
  });
});
