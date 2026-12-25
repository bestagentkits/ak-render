import { describe, expect, it } from 'vitest';
import { compileDeck } from '../../src/deck/html/compile.js';

const HOSTILE = 'a <img src=https://evil.test/x> <script> b';

function deck(slides: unknown[], title = 'p'): Parameters<typeof compileDeck>[0] {
  return { kind: 'deck', version: 1, meta: { title }, slides } as never;
}

const slide = (id: string, ...objects: unknown[]) => ({ id, layout: 'title-content', objects });

describe('hostile and awkward deck content', () => {
  it('renders tag-like meta and widget titles as text', () => {
    const block = { type: 'timeline', items: [{ when: 'Q1', title: HOSTILE, text: HOSTILE }] };
    const { html } = compileDeck(deck([slide('a', { type: 'block', block })], HOSTILE));
    expect(html).not.toMatch(/<img[^>]+evil\.test/u);
    expect(html).toContain('&lt;img');
  });

  it('gives a block object the text alternative it asks for', () => {
    const block = { type: 'progress', label: 'Done', value: 40 };
    const { html } = compileDeck(
      deck([slide('a', { type: 'block', block, alt: 'Forty "percent" done' })]),
    );
    expect(html).toContain('role="group" aria-label="Forty &quot;percent&quot; done"');
  });

  it('drops a link to a hidden slide and never names it', () => {
    const link = { type: 'text', text: [{ text: 'see the appendix', href: '#s-secret-notes' }] };
    const result = compileDeck(
      deck([
        slide('a', link),
        { ...slide('secret-notes', { type: 'text', text: 'x' }), hidden: true },
      ]),
    );
    expect(result.html).toContain('see the appendix');
    expect(result.html).not.toContain('secret-notes');
    expect(result.diagnostics.map((d) => d.details?.rule)).toContain('deck/dead-link');
  });

  it('keeps a link to a slide that is shown', () => {
    const link = { type: 'text', text: [{ text: 'next', href: '#s-b' }] };
    const { html } = compileDeck(deck([slide('a', link), slide('b', { type: 'text', text: 'x' })]));
    expect(html).toContain('href="#s-b"');
  });

  it('refuses a link with a leading space', () => {
    const link = { type: 'text', text: [{ text: 'x', href: ' javascript:alert(1)' }] };
    expect(() => compileDeck(deck([slide('a', link)]))).toThrow(/.+/u);
  });

  it('shows every answer of an accordion, so a captured slide is complete', () => {
    const block = {
      type: 'accordion',
      items: [
        { title: 'One', blocks: [{ type: 'text', text: 'first answer' }] },
        { title: 'Two', blocks: [{ type: 'text', text: 'second answer' }] },
      ],
    };
    const { html } = compileDeck(deck([slide('a', { type: 'block', block })]));
    expect(html.match(/<details [^>]*open/gu)).toHaveLength(2);
  });
});
