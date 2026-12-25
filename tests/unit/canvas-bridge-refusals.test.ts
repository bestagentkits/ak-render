/** A refusal says what is wrong, where, and what to do next. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('design.akdesign', designText());
});
afterEach(() => dir.remove());

const frame = (verb: string, ...args: string[]) => dir.cli('canvas', 'frame', verb, ...args);
const embed = (page = 'page.yaml', design = 'design.akdesign', id = 'board', ...more: string[]) =>
  frame('embed', dir.at(page), dir.at(design), '--frame', id, '--alt', 'A board', ...more);
const block = () => parse(dir.read('page.yaml')).blocks[1];

/** A design whose headline is set in a font cut short after its first bytes. */
function brokenFont() {
  const bytes = readFileSync(
    fileURLToPath(new URL('../../assets/fonts/geist/latin.woff2', import.meta.url)),
  ).subarray(0, 200);
  const design = JSON.parse(designText());
  design.nodes.headline.textStyle = { fontFamily: 'Brand' };
  design.assets = {
    'brand-font': {
      mime: 'font/woff2',
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length,
      data: bytes.toString('base64'),
      family: 'Brand',
      weight: [100, 900],
      fontStyle: 'normal',
    },
  };
  return JSON.stringify(design);
}

describe('a design with a damaged font', () => {
  it('is named, with the font, by embed, refresh and status, beside healthy frames', () => {
    dir.write('other.akdesign', designText());
    expect(embed().err).toBe('');
    expect(embed('page.yaml', 'other.akdesign', 'board', '--block', 'second').err).toBe('');
    dir.write('design.akdesign', brokenFont());

    const status = frame('status', dir.at('page.yaml'), '--json');
    const states = JSON.parse(status.out).frames;
    expect(states.map((s: { status: string }) => s.status)).toEqual([
      'source-unreadable',
      'current',
    ]);
    expect(states[0].message).toContain('font asset "brand-font"');
    expect(states[0].next).toContain('repair');

    const refresh = frame('refresh', dir.at('page.yaml'), '--block', 'design-board');
    expect(refresh.err).toContain('design.akdesign');
    expect(refresh.err).toContain('font asset "brand-font"');

    const again = embed('page.yaml', 'design.akdesign', 'board', '--block', 'third');
    expect(again.err).toContain('design.akdesign');
    expect(again.err).toContain('font asset "brand-font"');
  });
});

describe('the first embed', () => {
  it('says to create a missing page', () => {
    expect(embed('new.yaml').err).toMatch(/new\.yaml.*create the page first/u);
  });

  it('lists the frames the design has', () => {
    const { err } = embed('page.yaml', 'design.akdesign', 'nope');
    expect(err).toContain('"nope"');
    expect(err).toContain('its frames are board, other');
  });

  it('says to check the path of a missing design', () => {
    const { err } = embed('page.yaml', 'nowhere.akdesign');
    expect(err).toMatch(/no design file at .*nowhere\.akdesign.*check the path/u);
    expect(err).not.toContain('ENOENT');
  });

  it('says the whole page is full, without naming a patch operation', () => {
    const spec = parse(PAGE);
    spec.assets = {
      held: { type: 'image/png', data: Buffer.alloc(3 * 1024 * 1024 - 1000).toString('base64') },
    };
    spec.blocks.push({ type: 'image', src: 'asset:held', alt: 'Held' });
    dir.write('page.yaml', stringify(spec));
    const { err } = embed();
    expect(err).toContain('4 MiB in all');
    expect(err).not.toContain('ops[');
  });
});

describe('a recovered copy', () => {
  it('is only written to a name that can be read back', () => {
    expect(embed().err).toBe('');
    const refused = frame('recover', dir.at('page.yaml'), '--out', dir.at('copy.txt'));
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('.akdesign, .json or .yaml');
    expect(existsSync(dir.at('copy.txt'))).toBe(false);
    for (const name of ['copy.akdesign', 'copy.json', 'copy.yaml']) {
      expect(frame('recover', dir.at('page.yaml'), '--out', dir.at(name)).err).toBe('');
      const read = frame('status', dir.at('page.yaml'), '--source', dir.at(name), '--json');
      expect(JSON.parse(read.out).frames[0].status, name).toBe('current');
    }
  });
});

describe('a block with both locks', () => {
  it('names each lock that would refuse the refresh', () => {
    expect(embed().err).toBe('');
    dir.write(
      'page.yaml',
      dir
        .read('page.yaml')
        .replace(/^( *)snapshot:/mu, '$1locks: {content: true, geometry: true}\n$1snapshot:'),
    );
    dir.write('design.akdesign', designText(full('Quarterly plan', { width: 400, height: 200 })));
    const next = JSON.parse(frame('status', dir.at('page.yaml'), '--json').out).frames[0].next;
    expect(next).toContain('locks.content and locks.geometry');
    const { err } = frame('refresh', dir.at('page.yaml'));
    expect(err).toContain('locks.content and locks.geometry');
  });
});

describe('a pinned copy that cannot be read, on a block with no id', () => {
  for (const nested of [false, true])
    it(`names the ${nested ? 'nested ' : ''}block by a pointer that refresh takes`, () => {
      expect(embed().err).toBe('');
      const spec = parse(dir.read('page.yaml'));
      const { id: _id, ...drawing } = block();
      const [asset] = Object.keys(spec.assets);
      const bad = Buffer.from('{}');
      spec.assets[asset as string] = {
        ...spec.assets[asset as string],
        data: bad.toString('base64'),
        sha256: createHash('sha256').update(bad).digest('hex'),
      };
      if (nested) {
        spec.blocks[0].blocks.push(drawing);
        spec.blocks.pop();
      } else spec.blocks[1] = drawing;
      dir.write('page.yaml', stringify(spec));

      const validate = dir.cli('validate', dir.at('page.yaml'));
      const pointer = /refresh <spec> --block (\S+) --source/u.exec(
        validate.out + validate.err,
      )?.[1] as string;
      expect(pointer).toBe(nested ? '/blocks/0/blocks/1' : '/blocks/1');
      const done = frame(
        'refresh',
        dir.at('page.yaml'),
        '--block',
        pointer,
        '--source',
        dir.at('design.akdesign'),
      );
      expect(done.err).toBe('');
      expect(dir.cli('validate', dir.at('page.yaml')).code).toBe(0);
    });
});
