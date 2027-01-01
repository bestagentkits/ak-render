import { describe, expect, it } from 'vitest';
import { compile, validate } from '../../src/index.js';
import { pageIndex } from '../../src/render/page-index.js';
import { normalize } from '../../src/spec/normalize.js';

const doc = (signals: unknown, locale = 'en') => ({
  version: 1,
  meta: { title: 'Signals', locale },
  blocks: [{ type: 'story', id: 'a-story', title: 'A story', signals }],
});

const SIGNALS = [
  { source: 'Hacker News', value: 554, unit: 'points', basis: 'reported' },
  { source: 'X', value: 581_000, unit: 'views', basis: 'inferred' },
  { source: 'Vendor', value: 85.5, unit: '%', basis: 'reported' },
];

const body = (html: string) =>
  html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gu, '');

describe('story signals', () => {
  it('lists each count with its source and how it is known', () => {
    const html = body(compile(doc(SIGNALS)).html);
    expect(html).toContain('<ul class="ak-signals" aria-label="Signals">');
    expect(html).toContain(
      '<li><span class="ak-signal-source">Hacker News</span> <strong>554 points</strong> <span class="ak-signal-basis">reported</span></li>',
    );
    expect(html).toContain('<strong>≈581,000 views</strong>');
    expect(html).toContain('<strong>85.5%</strong>');
    expect(html.indexOf('ak-signals')).toBeLessThan(html.indexOf('</article>'));
  });

  it('writes the words and figures in the page language', () => {
    const html = body(compile(doc(SIGNALS, 'vi')).html);
    expect(html).toContain('aria-label="Tín hiệu"');
    // A signal's source may be anyone, so the word must not name a platform.
    expect(html).toContain('<span class="ak-signal-basis">nguồn công bố</span>');
    expect(html).not.toContain('nền tảng');
    expect(html).toContain('ước tính');
    expect(html).toContain('<strong>85,5%</strong>');
  });

  it.each([
    [1554, '1,554', '1.554'],
    [1_250_000, '1,250,000', '1.250.000'],
    [0.000000005, '0.000000005', '0,000000005'],
    [-0.75, '-0.75', '-0,75'],
    // Too long to print whole: a large number is compacted, a small one rounded.
    [1_234_567_890_123, '1.2T', '1,2T'],
    [0.30000000000000004, '0.3', '0,3'],
    [-0.000012345678901, '-0.0000123', '-0,0000123'],
    [1e-15, '1e-15', '1e-15'],
    [1.5e-300, '1.5e-300', '1,5e-300'],
  ])('prints %s as written, and never as zero', (value, english, vietnamese) => {
    const signals = [{ source: 'X', value, basis: 'reported' }];
    expect(body(compile(doc(signals)).html)).toContain(`<strong>${english}</strong>`);
    expect(body(compile(doc(signals, 'vi')).html)).toContain(`<strong>${vietnamese}</strong>`);
  });

  it('adds its sheet only when a story has signals', () => {
    expect(compile(doc(undefined)).html).not.toContain('.ak-signals');
    expect(compile(doc(SIGNALS)).html).toContain('.ak-signals{');
  });

  it('takes up to four, each saying how it is known', () => {
    const paths = (signals: unknown) =>
      validate(doc(signals))
        .diagnostics.filter((item) => item.severity === 'error')
        .map((item) => item.path);
    expect(paths(Array.from({ length: 5 }, () => SIGNALS[0]))).toEqual(['$.blocks[0].signals']);
    expect(paths([{ source: 'X', value: 1 }])).toEqual(['$.blocks[0].signals[0].basis']);
  });

  it('reaches the page index', () => {
    expect(pageIndex(normalize(doc(SIGNALS))).entries[0]?.signals).toEqual(SIGNALS);
  });
});
