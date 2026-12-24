import { rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseSnapshot } from '../../src/canvas/bridge/snapshot.js';
import { prepareFrame } from '../../src/canvas/io/export-frame.js';
import { frameSvg } from '../../src/canvas/io/export-svg.js';
import { compile } from '../../src/index.js';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('art.akdesign', designText());
});
afterEach(() => dir.remove());

const embed = () =>
  dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('page.yaml'),
    dir.at('art.akdesign'),
    '--frame',
    'board',
    '--alt',
    'The plan at a glance',
  );

const spec = () => parse(dir.read('page.yaml'));
const html = () => compile(spec()).html;
const pinnedText = () =>
  Buffer.from((Object.values(spec().assets)[0] as { data: string }).data, 'base64').toString();

/** The text between two marks. */
const between = (value: string, from: string, to: string): string => {
  const start = value.indexOf(from);
  expect(start).toBeGreaterThan(-1);
  return value.slice(start + from.length, value.indexOf(to, start + from.length));
};

describe('a design frame pinned in a page', () => {
  it('adds one block and its copy, and keeps what the author wrote', () => {
    const done = embed();
    expect(done.err).toBe('');
    expect(done.code).toBe(0);
    expect(dir.read('page.yaml')).toContain('# this comment must survive');
    expect(spec().blocks.at(-1)).toMatchObject({
      type: 'canvas-frame',
      id: 'design-board',
      source: { document: 'art.akdesign', frame: 'board', documentId: 'made-for-a-test' },
    });
  });

  it('carries the frame and the definitions it uses with their ids, and nothing else', () => {
    embed();
    const { document, frameId } = parseSnapshot(pinnedText());
    expect(frameId).toBe('board');
    expect(document.children).toEqual(['board', 'dot']);
    expect(Object.keys(document.nodes).sort()).toEqual([
      'board',
      'dot',
      'dot-1',
      'dot-shape',
      'headline',
      'more',
      'numbers',
    ]);
  });

  it('draws from the copy what the design itself exports', () => {
    embed();
    const copy = parseSnapshot(pinnedText()).document;
    expect(frameSvg(prepareFrame(copy, 'board', 'svg'))).toBe(
      frameSvg(prepareFrame(full(), 'board', 'svg')),
    );
  });

  it('builds the same bytes without the design file', () => {
    embed();
    const first = html();
    rmSync(dir.at('art.akdesign'));
    expect(html()).toBe(first);
  });

  it('is an image with a text alternative that reads the drawing in order', () => {
    embed();
    const page = html();
    const figure = between(page, '<figure class="ak-block ak-canvas"', '</figure>');
    const svg = between(figure, '<svg', '>');
    expect(svg).toContain('aria-label="The plan at a glance"');
    expect(svg).toContain('role="img"');
    // The faces the drawing is set in travel with the page, under its policy.
    expect(page).toContain('@font-face{font-family:"AK Geist"');
    expect(page).toContain('font-src data:');
    const words = between(figure, '<ul class="ak-sr">', '</ul>');
    expect(words.indexOf('Quarterly plan')).toBeGreaterThan(-1);
    expect(words.indexOf('Quarterly plan')).toBeLessThan(words.indexOf('Read the report'));
    expect(figure).toContain('href="https://example.com/report"');
    for (const secret of ['SECRET-LAYER-NAME', 'art.akdesign', 'made-for-a-test'])
      expect(page).not.toContain(secret);
  });

  it('keeps a hidden layer of the frame out of the page', () => {
    const design = JSON.parse(designText());
    design.nodes.headline = { ...design.nodes.headline, text: 'NOT-FOR-READERS', hidden: true };
    dir.write('art.akdesign', JSON.stringify(design));
    expect(embed().err).toBe('');
    const page = html();
    expect(page).toContain('Read the report');
    expect(page).not.toContain('NOT-FOR-READERS');
  });

  it('reads an unmapped widget layer as the block it refers to, not by its layer name', () => {
    const design = JSON.parse(designText());
    design.nodes.numbers = { ...design.nodes.numbers, name: 'SECRET-WIDGET-NAME' };
    dir.write('art.akdesign', JSON.stringify(design));
    expect(embed().err).toBe('');
    const page = html();
    expect(page).toContain('<li>revenue</li>');
    expect(page).not.toContain('SECRET-WIDGET-NAME');
    expect(page).not.toContain('page-spec');
  });

  it('names a widget layer after the block it stands for and links to it', () => {
    embed();
    const page = spec();
    page.blocks.at(-1).widgets = [{ layer: 'numbers', block: 'revenue' }];
    const out = compile(page).html;
    expect(out).toContain('<li>Revenue</li>');
    expect(out).toContain('<a href="#ak-sec-revenue" rel="noreferrer noopener">Revenue</a>');
    expect(out).not.toContain('page-spec');
  });

  it('names a widget drawn by an instance of a definition, too', () => {
    const design = JSON.parse(designText());
    const { numbers } = design.nodes;
    design.nodes.card = {
      id: 'card',
      type: 'component',
      x: 500,
      y: 100,
      width: 180,
      height: 70,
      children: ['numbers'],
    };
    design.nodes.numbers = { ...numbers, x: 0, y: 0 };
    design.nodes['card-1'] = {
      id: 'card-1',
      type: 'instance',
      x: numbers.x,
      y: numbers.y,
      width: 180,
      height: 70,
      component: 'card',
    };
    design.nodes.board.children = design.nodes.board.children.map((id: string) =>
      id === 'numbers' ? 'card-1' : id,
    );
    design.children.push('card');
    dir.write('art.akdesign', JSON.stringify(design));
    expect(embed().err).toBe('');
    const page = spec();
    page.blocks.at(-1).widgets = [{ layer: 'numbers', block: 'revenue' }];
    const out = compile(page).html;
    expect(out).toContain('<li>Revenue</li>');
    expect(out).toContain('href="#ak-sec-revenue"');
  });

  it('says which mapping is wrong', () => {
    embed();
    const page = spec();
    page.blocks.at(-1).widgets = [{ layer: 'headline', block: 'revenue' }];
    expect(() => compile(page)).toThrow('no widget layer "headline"');
    page.blocks.at(-1).widgets = [{ layer: 'numbers', block: 'nowhere' }];
    expect(() => compile(page)).toThrow('no other block with the id "nowhere"');
  });

  it('keeps drawing ids apart when a page shows two frames', () => {
    embed();
    expect(embed().code).toBe(0);
    const page = html();
    const ids = page
      .split(' id="')
      .slice(1)
      .map((part) => part.slice(0, part.indexOf('"')));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('refuses a changed copy with the command that repairs it', () => {
    embed();
    const page = spec();
    const id = Object.keys(page.assets)[0] as string;
    page.assets[id].data = Buffer.from('{}').toString('base64');
    delete page.assets[id].sha256;
    expect(() => compile(page)).toThrow('canvas frame refresh');
    delete page.assets[id];
    expect(() => compile(page)).toThrow();
  });

  it('puts nothing of the bridge into a page without a frame', () => {
    const plain = compile(parse(PAGE)).html;
    expect(plain).not.toContain('ak-canvas');
    expect(plain).not.toContain('AK Geist');
  });
});

describe('what a page says about a pinned frame', () => {
  const messages = () => {
    try {
      compile(spec());
    } catch (error) {
      return (error as Error).message;
    }
    return '';
  };
  const rewrite = (change: (page: ReturnType<typeof spec>) => void) => {
    const page = spec();
    change(page);
    dir.write('page.yaml', JSON.stringify(page));
  };

  it('gives a command that works for a copy that cannot be read', () => {
    embed();
    rewrite((page) => {
      const asset = Object.values(page.assets)[0] as { data: string; sha256?: string };
      delete asset.sha256;
      asset.data = Buffer.from('{}').toString('base64');
    });
    expect(messages()).toContain('--block design-board --source <design.akdesign>');
  });

  it('says what to do when a mapped block has been deleted', () => {
    embed();
    rewrite((page) => {
      page.blocks.at(-1).widgets = [{ layer: 'numbers', block: 'nowhere' }];
    });
    expect(messages()).toMatch(/restore that block[\s\S]*remove[\s\S]*widgets/);
  });

  it('names a mapped block without a title by its id', () => {
    embed();
    rewrite((page) => {
      page.blocks.unshift({ type: 'text', id: 'plain-words', text: 'Up.' });
      page.blocks.at(-1).widgets = [{ layer: 'numbers', block: 'plain-words' }];
    });
    expect(html()).toContain('<li>plain-words</li>');
  });

  it('sets its caption like the captions beside it', () => {
    embed();
    expect(html()).toMatch(/\.ak-canvas figcaption\{[^}]*font-size:\.84rem/);
  });
});
