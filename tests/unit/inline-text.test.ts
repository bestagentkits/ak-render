import { describe, expect, it } from 'vitest';
import { compile, validate } from '../../src/index.js';
import { inlinePlainText } from '../../src/inline-text.js';
import { escapeInlineText, inlineHtml, inlineParagraphs } from '../../src/render/escape.js';

function page(block: Record<string, unknown>): Record<string, unknown> {
  return { version: 1, meta: { title: 'Spans' }, blocks: [block] };
}

describe('typed inline spans: rendering', () => {
  it('renders a string exactly as escapeInlineText does', () => {
    for (const value of ['plain', 'a `code` and **bold** [x](y)', '<script>', '']) {
      expect(inlineHtml(value)).toBe(escapeInlineText(value));
    }
  });

  it('nests marks in a fixed order and wraps a link around them', () => {
    expect(
      inlineHtml([
        { text: 'Read ' },
        { text: 'the guide', marks: ['code', 'strong', 'em'], href: 'docs/guide.html' },
      ]),
    ).toBe(
      'Read <a href="docs/guide.html" rel="noreferrer noopener"><strong><em><code>the guide</code></em></strong></a>',
    );
    // Mark order in the spec does not change the bytes.
    expect(inlineHtml([{ text: 'x', marks: ['em', 'strong'] }])).toBe(
      inlineHtml([{ text: 'x', marks: ['strong', 'em'] }]),
    );
  });

  it('keeps span text literal: no markup, no HTML', () => {
    expect(inlineHtml([{ text: '**not bold** `not code` <b>' }])).toBe(
      '**not bold** `not code` &lt;b&gt;',
    );
  });

  it('drops links when the text sits inside another link', () => {
    expect(
      inlineHtml([{ text: 'x', href: 'https://example.test', marks: ['em'] }], { links: false }),
    ).toBe('<em>x</em>');
  });

  it('splits span paragraphs at blank lines, keeping marks on each piece', () => {
    expect(inlineParagraphs([{ text: 'One ' }, { text: 'two\n\nthree', marks: ['em'] }])).toEqual([
      'One <em>two</em>',
      '<em>three</em>',
    ]);
    expect(inlineParagraphs('a\n\n  b\nc  ')).toEqual(['a', 'b c']);
  });

  it('projects spans to plain text', () => {
    expect(inlinePlainText([{ text: 'a' }, { text: 'b', marks: ['em'] }])).toBe('ab');
    expect(inlinePlainText('s')).toBe('s');
    expect(inlinePlainText([{ text: 'a', done: true }] as never)).toBeUndefined();
  });
});

describe('typed inline spans: compile', () => {
  it('renders spans in a text block, a list item and a caption', () => {
    const html = compile({
      version: 1,
      meta: { title: 'Spans' },
      blocks: [
        { type: 'text', text: [{ text: 'See ' }, { text: 'the docs', href: '#docs' }] },
        { type: 'list', items: [{ text: [{ text: 'Done', marks: ['strong'] }] }] },
        {
          type: 'image',
          src: 'shot.png',
          alt: 'Shot',
          caption: [{ text: 'cap', marks: ['em'] }],
        },
      ],
    }).html;
    expect(html).toContain('See <a href="#docs" rel="noreferrer noopener">the docs</a>');
    expect(html).toContain('<strong>Done</strong>');
    expect(html).toContain('<figcaption><em>cap</em></figcaption>');
  });

  it('renders rich-text and story bodies as paragraphs', () => {
    const html = compile(
      page({ type: 'rich-text', text: [{ text: 'First' }, { text: '\n\nSecond', marks: ['em'] }] }),
    ).html;
    expect(html).toContain('<p>First</p><p><em>Second</em></p>');
  });

  it('lets an accordion section hold span text', () => {
    const result = validate(
      page({
        type: 'accordion',
        items: [
          { title: 'A', text: [{ text: 'one' }] },
          { title: 'B', text: 'two' },
        ],
      }),
    );
    expect(result.ok).toBe(true);
  });

  it('compiles the same bytes for the same spans', () => {
    const spec = page({ type: 'text', text: [{ text: 'x', marks: ['strong'] }] });
    expect(compile(spec).html).toBe(compile(spec).html);
  });
});

describe('typed inline spans: validation', () => {
  function errors(text: unknown, type = 'text'): { path: string; message: string }[] {
    return validate(page({ type, text }))
      .diagnostics.filter((entry) => entry.severity === 'error')
      .map(({ path, message }) => ({ path, message }));
  }

  it('refuses an unknown mark at its path', () => {
    const [error] = errors([{ text: 'x', marks: ['underline'] }]);
    expect(error?.path).toBe('$.blocks[0].text[0].marks[0]');
    expect(error?.message).toContain('strong, em, code');
  });

  it('refuses an unknown key, and raw HTML as a forbidden key', () => {
    const [unknown] = errors([{ text: 'x', link: 'https://example.test' }]);
    expect(unknown?.path).toBe('$.blocks[0].text[0].link');
    expect(unknown?.message).toContain('unknown span property');
    const [html] = errors([{ text: 'x', html: '<b>x</b>' }]);
    expect(html?.path).toBe('$.blocks[0].text[0].html');
  });

  it('refuses a javascript: or data: link', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x']) {
      const [error] = errors([{ text: 'x', href }]);
      expect(error?.path).toBe('$.blocks[0].text[0].href');
    }
  });

  // Every C0 (U+0000–U+001F) and C1 (U+007F–U+009F) control, at the start,
  // in the middle and at the end of an otherwise valid or relative link.
  const CONTROLS = [
    ...Array.from({ length: 0x20 }, (_, code) => code),
    ...Array.from({ length: 0x21 }, (_, offset) => 0x7f + offset),
  ].map((code) => String.fromCharCode(code));

  it('refuses a span link with a control character anywhere', () => {
    expect(CONTROLS).toHaveLength(65);
    for (const control of CONTROLS) {
      for (const [href, index] of [
        [`${control}javascript:alert(1)`, 0],
        [`https://exa${control}mple.test/a`, 11],
        [`docs/a.html${control}`, 11],
      ] as const) {
        const result = validate(page({ type: 'text', text: [{ text: 'x', href }] }));
        const found = result.diagnostics.filter((entry) => entry.severity === 'error');
        const codePoint = `U+${control.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
        expect(found).toEqual([
          {
            code: 'SPEC_VALIDATION_ERROR',
            severity: 'error',
            path: '$.blocks[0].text[0].href',
            message: `URL contains the control character ${codePoint} at position ${index}; remove it, or percent-encode it if the target really needs it`,
            details: { codePoint, index },
          },
        ]);
      }
    }
  });

  it('refuses a control character in every URL prop that shares the link policy', () => {
    const control = '\u0001';
    const cases: [Record<string, unknown>, string][] = [
      [{ type: 'story', title: 'S', href: `${control}javascript:alert(1)` }, '$.blocks[0].href'],
      [
        {
          type: 'button',
          label: 'Go',
          on: { click: { action: 'open-url', url: `https://a.test/${control}` } },
        },
        '$.blocks[0].on.click.url',
      ],
      [
        {
          type: 'pricing',
          plans: [{ name: 'P', price: '1', cta: { label: 'Buy', href: `/buy${'\u009f'}` } }],
        },
        '$.blocks[0].plans[0].cta.href',
      ],
    ];
    for (const [block, path] of cases) {
      const found = validate(page(block)).diagnostics.filter(
        (entry) =>
          entry.code === 'SPEC_VALIDATION_ERROR' && entry.message.includes('control character'),
      );
      expect(found.map((entry) => entry.path)).toEqual([path]);
    }
  });

  it('still accepts a percent-encoded control character', () => {
    expect(errors([{ text: 'x', href: 'https://a.test/%01' }])).toEqual([]);
    expect(errors([{ text: 'x', href: 'docs/%7Fa.html' }])).toEqual([]);
  });

  it('accepts relative, anchor, https and mailto links', () => {
    for (const href of ['docs/a.html', '#top', 'https://example.test', 'mailto:a@example.test']) {
      expect(errors([{ text: 'x', href }])).toEqual([]);
    }
  });

  it('refuses an empty list, empty text, a repeated mark and a non-object span', () => {
    expect(errors([])[0]?.path).toBe('$.blocks[0].text');
    expect(errors([{ text: '' }])[0]?.path).toBe('$.blocks[0].text[0].text');
    expect(errors([{ text: 'x', marks: ['em', 'em'] }])[0]?.path).toBe(
      '$.blocks[0].text[0].marks[1]',
    );
    expect(errors(['x'])[0]?.path).toBe('$.blocks[0].text[0]');
  });

  it('counts the text of all spans against the length limit', () => {
    const [error] = errors([{ text: 'a'.repeat(30_000) }, { text: 'b'.repeat(30_000) }]);
    expect(error?.message).toContain('limit is 50000');
  });

  it('refuses spans where the text is verbatim', () => {
    const result = validate(page({ type: 'code', text: [{ text: 'x' }] }));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.path).toBe('$.blocks[0].text');
  });
});
