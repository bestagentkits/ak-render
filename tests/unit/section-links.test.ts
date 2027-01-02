import { describe, expect, it } from 'vitest';
import { auditUiQuick } from '../../src/audit/ui-audit-quick.js';
import { compile } from '../../src/render/render.js';

const SPEC = `version: 1
meta:
  title: Links
policy:
  network: deny
blocks:
  - type: publication-header
    name: The Chronicle
    sections:
      - { label: Models, href: '#models' }
      - { label: Archive, href: '#archive' }
  - type: section
    id: models
    title: Models
    blocks:
      - type: text
        text: [{ text: 'Back to the top', href: '#top' }, { text: ' and on', href: '#models' }]
`;

const broken = (input: string) =>
  auditUiQuick(input).findings.filter((finding) => finding.rule === 'ui/broken-anchor');

describe('in-page links to sections', () => {
  it('points `#<section id>` at the section element, wherever the link is', () => {
    const { html } = compile(SPEC);
    expect(html).toContain('id="ak-sec-models"');
    expect(html.match(/href="#ak-sec-models"/gu)?.length).toBe(2);
    expect(html).not.toContain('href="#models"');
    // An id that names no section is left as the author wrote it.
    expect(html).toContain('href="#archive"');
  });

  it('marks the sections a link points at, and no other', () => {
    const { html } = compile(`${SPEC}  - type: section
    id: quiet
    title: Quiet
    blocks:
      - type: text
        text: Nothing links here.
`);
    expect(html).toMatch(/<section [^>]*id="ak-sec-models" data-ak-linked>/u);
    expect(html).toMatch(/<section [^>]*id="ak-sec-quiet">/u);
  });

  it('leaves a citation anchor alone when a section shares its name', () => {
    const { html } = compile(`version: 1
meta:
  title: Links
policy:
  network: deny
blocks:
  - type: section
    id: ref-1
    title: Method
    blocks:
      - type: text
        text: [{ text: 'See the source', href: '#ref-1' }]
  - type: references
    items:
      - { id: '1', title: A source, href: 'https://example.test/a' }
`);
    expect(html).toContain('href="#ref-1"');
    expect(html).not.toContain('href="#ak-sec-ref-1"');
  });

  it('does not take an id shown as page text for an element', () => {
    const shows = (id: string) => `version: 1
meta:
  title: Links
policy:
  network: deny
blocks:
  - type: section
    id: ${id}
    title: Method
    blocks:
      - type: text
        text: 'Write \`<section id="models">\` around it.'
      - type: text
        text: [{ text: 'See the models', href: '#models' }]
`;
    expect(compile(shows('models')).html).toContain('href="#ak-sec-models"');
    expect(broken(shows('other')).map((finding) => finding.message)).toEqual([
      '1 link(s) to "#models" match no element on this page',
    ]);
  });

  it('reports only a link that matches no element', () => {
    const findings = broken(SPEC);
    expect(findings.map((finding) => finding.message)).toEqual([
      '1 link(s) to "#archive" match no element on this page',
    ]);
    expect(findings[0]?.severity).toBe('warning');
  });

  it('reads compiled markup as a browser does', () => {
    const html = (href: string) =>
      `<!doctype html><html><body><a href="${href}">go</a><h2 id="café &amp; more">x</h2><script>const s = '<a href="#nowhere">';</script></body></html>`;
    expect(broken(html('#caf%C3%A9%20&amp;%20more'))).toEqual([]);
    expect(broken(html('#'))).toEqual([]);
    expect(broken(html('#Top'))).toEqual([]);
    expect(broken(html('#nowhere'))).toHaveLength(1);
  });

  it('accepts a deck link that names a slide', () => {
    const deck =
      '<!doctype html><html><body><a href="#plan">plan</a><section class="ak-slide ak-l-title" id="s-plan"></section></body></html>';
    expect(broken(deck)).toEqual([]);
  });
});

const ENTRIES = `version: 1
meta:
  title: Links
policy:
  network: deny
blocks:
  - type: text
    text:
      - { text: 'The story', href: '#gemma' }
      - { text: ' the card', href: '#numbers' }
      - { text: ' its heading', href: '#prices-title' }
  - type: story
    id: gemma
    title: Gemma ships
    summary: A smaller model.
  - type: card
    id: numbers
    title: Numbers
    icon: chart-bar
    blocks:
      - type: card
        title: Inner
  - type: card
    id: prices
    title: Prices
  - type: card
    id: quiet
    title: Nobody links here
`;

describe('in-page links to stories and cards', () => {
  it('points `#<id>` at the headline of the story or card', () => {
    const { html } = compile(ENTRIES);
    expect(html).toContain('href="#gemma-title"');
    expect(html).toContain('href="#numbers-title"');
    expect(html).toContain('<h3 id="numbers-title">Numbers</h3>');
    expect(html).toContain('<h3 id="prices-title">Prices</h3>');
    expect(broken(ENTRIES)).toEqual([]);
  });

  it('gives a card heading an id only when something links to it', () => {
    const { html } = compile(ENTRIES);
    expect(html).toContain('<h3>Nobody links here</h3>');
    expect(html).not.toContain('quiet-title');
    // A card inside a linked card keeps its heading as it was.
    expect(html).toContain('<h3>Inner</h3>');
  });

  it('keeps a target that already owns the name', () => {
    const { html } = compile(`version: 1
meta:
  title: Links
policy:
  network: deny
blocks:
  - type: text
    text: [{ text: 'See the source', href: '#ref-1' }]
  - type: card
    id: ref-1
    title: A card with the name of a citation
  - type: references
    items:
      - { id: '1', title: A source, href: 'https://example.test/a' }
`);
    expect(html).toContain('href="#ref-1"');
    expect(html).not.toContain('ref-1-title');
  });
});
