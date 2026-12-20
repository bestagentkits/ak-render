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
