import { describe, expect, it } from 'vitest';
import { readDiagramGraph } from '../../src/diagram/semantic-graph.js';
import { chainOrder, renderDiagramFallback } from '../../src/render/diagram-fallback.js';
import { compile } from '../../src/render/render.js';

const untyped = (nodes: object[], connections: object[]) =>
  readDiagramGraph({ nodes, connections } as never);

const nodes = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Beta' },
  { id: 'c', label: 'Gamma' },
];

describe('diagram fallback', () => {
  it('orders a simple chain by its edges, not by declaration order', () => {
    const ordered = chainOrder(nodes, [
      { from: 'b', to: 'c', label: '' },
      { from: 'a', to: 'b', label: '' },
    ]);
    expect(ordered?.map((node) => node.id)).toEqual(['a', 'b', 'c']);
  });

  it('refuses branches, cycles and dangling edges', () => {
    expect(
      chainOrder(nodes, [
        { from: 'a', to: 'b', label: '' },
        { from: 'a', to: 'c', label: '' },
      ]),
    ).toBeUndefined();
    expect(chainOrder(nodes.slice(0, 2), [{ from: 'a', to: 'z', label: '' }])).toBeUndefined();
    expect(chainOrder(nodes, [])).toBeUndefined();
  });

  it('draws a chain as a flow with labelled connectors', () => {
    const html = renderDiagramFallback(
      untyped(nodes, [
        { from: 'a', to: 'b', label: 'parsed' },
        { from: 'b', to: 'c', label: '<escaped>' },
      ]),
    );
    expect(html.startsWith('<ol class="ak-flow">')).toBe(true);
    expect(html.match(/class="ak-flow-edge"/gu)).toHaveLength(2);
    expect(html).toContain('&lt;escaped&gt;');
  });

  it('falls back to nodes plus an explicit connection list for any other graph', () => {
    const html = renderDiagramFallback(untyped(nodes, [{ from: 'a', to: 'c', label: 'skip' }]));
    expect(html).toContain('<ul class="ak-flow-nodes">');
    expect(html).toContain('<ul class="ak-flow-links ak-flow-map">');
    expect(html).not.toContain('ak-flow-edge');
  });

  const row = (from: string, to: string, label = '', flags = '') =>
    `<li${flags}><span class="ak-flow-from"><span class="ak-flow-name">${from}</span></span><span class="ak-flow-arrow" aria-hidden="true">\u2192</span><span class="ak-sr">to</span><span class="ak-flow-to"><span class="ak-flow-name">${to}</span></span>${
      label === '' ? '' : `<span class="ak-flow-link-label">${label}</span>`
    }</li>`;

  it('gathers the connections under the node they leave, named by label', () => {
    const html = renderDiagramFallback(
      untyped(nodes, [
        { from: 'a', to: 'b', label: 'one' },
        { from: 'b', to: 'c' },
        { from: 'a', to: 'c' },
      ]),
    );
    expect(html).toBe(
      `<ul class="ak-flow-links ak-flow-map">${row('Alpha', 'Beta', 'one', ' data-ak-more')}${row(
        'Alpha',
        'Gamma',
        '',
        ' data-ak-cont',
      )}${row('Beta', 'Gamma')}</ul>`,
    );
  });

  it('shows an id only where a label cannot name the node', () => {
    const twins = renderDiagramFallback(
      untyped(
        [
          { id: 'eu', label: 'Cache' },
          { id: 'us', label: 'Cache' },
          { id: 'api', label: 'API' },
        ],
        [{ from: 'api', to: 'eu' }],
      ),
    );
    expect(twins).toContain('<span class="ak-flow-name">Cache</span><code>eu</code>');
    expect(twins).toContain('<span class="ak-flow-name">Cache</span><code>us</code>');
    expect(twins).not.toContain('<code>api</code>');
    const dangling = renderDiagramFallback(untyped(nodes, [{ from: 'a', to: 'ghost' }]));
    expect(dangling).toContain('<span class="ak-flow-to"><code>ghost</code></span>');
  });

  it('runs a chain longer than four nodes top to bottom', () => {
    const long = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, label: id.toUpperCase() }));
    const edges = long.slice(1).map((node, index) => ({ from: long[index]?.id, to: node.id }));
    expect(renderDiagramFallback(untyped(long, edges as object[]))).toContain(
      '<ol class="ak-flow ak-flow-tall">',
    );
    expect(
      renderDiagramFallback(untyped(long.slice(0, 4), edges.slice(0, 3) as object[])),
    ).toContain('<ol class="ak-flow">');
  });

  it("drops the drawing's own title only when the heading already says it", () => {
    const page = (title: string | undefined) =>
      compile(
        JSON.stringify({
          version: 1,
          meta: { title: 'Page' },
          blocks: [
            {
              type: 'diagram-panel',
              ...(title === undefined ? {} : { title }),
              spec: { meta: { title: 'Publish pipeline' }, nodes },
            },
          ],
        }),
      ).html;
    const own = '<p class="ak-diagram-title">Publish pipeline</p>';
    expect(page('Publish  Pipeline')).not.toContain(own);
    expect(page('How a page ships')).toContain(own);
    expect(page(undefined)).toContain(own);
  });

  it('prints no caption that only repeats the block heading', () => {
    const page = (caption: string, title?: string) =>
      compile(
        JSON.stringify({
          version: 1,
          meta: { title: 'Page' },
          blocks: [
            {
              type: 'diagram-panel',
              ...(title === undefined ? {} : { title }),
              caption,
              spec: { meta: { title: 'Publish pipeline' }, nodes },
            },
          ],
        }),
      ).html;
    const figcaption = (text: string) => `<figcaption>${text}</figcaption>`;
    expect(page('Trust boundary', 'Trust boundary')).not.toContain('<figcaption');
    // With no block heading, the drawing's own title is the line already printed.
    expect(page('publish  pipeline')).not.toContain('<figcaption');
    expect(page('Who trusts whom', 'Trust boundary')).toContain(figcaption('Who trusts whom'));
  });
});
