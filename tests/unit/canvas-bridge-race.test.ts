/** A page that someone else edits while a frame is being prepared for it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

const meanwhile: { run?: (() => void) | undefined } = {};
vi.mock('../../src/canvas/bridge/snapshot.js', async (original) => {
  const real = await original<typeof import('../../src/canvas/bridge/snapshot.js')>();
  return {
    ...real,
    extractSnapshot: (...args: Parameters<typeof real.extractSnapshot>) => {
      const made = real.extractSnapshot(...args);
      const run = meanwhile.run;
      meanwhile.run = undefined;
      run?.();
      return made;
    },
  };
});

let dir: Folder;
const embed = (block: string) =>
  dir.cli(
    'canvas',
    'frame',
    'embed',
    dir.at('page.yaml'),
    dir.at('art.akdesign'),
    '--frame',
    'board',
    '--alt',
    'Plan',
    '--block',
    block,
  );
beforeEach(() => {
  dir = folder();
  dir.write('art.akdesign', designText());
  dir.write('page.yaml', PAGE);
  embed('first');
  embed('second');
  dir.write('art.akdesign', designText(full('Annual plan')));
});
afterEach(() => dir.remove());

type Blocks = Array<Record<string, unknown>>;
const change = (edit: (blocks: Blocks) => void) => {
  const spec = parse(dir.read('page.yaml'));
  edit(spec.blocks);
  dir.write('page.yaml', stringify(spec));
  return dir.read('page.yaml');
};
const at = (blocks: Blocks, id: string) => blocks.findIndex((b) => b.id === id);

describe('a page edited while its frame is prepared', () => {
  it.each([
    ['the block is deleted', (b: Blocks) => void b.splice(at(b, 'first'), 1)],
    [
      'the block gains a lock',
      (b: Blocks) => void Object.assign(b[at(b, 'first')] as object, { locks: { content: true } }),
    ],
  ])('is left as it is when %s', (_name, edit) => {
    let theirs = '';
    meanwhile.run = () => {
      theirs = change(edit);
    };
    const done = dir.cli('canvas', 'frame', 'refresh', dir.at('page.yaml'), '--block', 'first');
    expect(done.code).toBe(1);
    expect(done.err).toMatch(/changed while[\s\S]*nothing was written[\s\S]*again/);
    expect(dir.read('page.yaml')).toBe(theirs);
  });

  it('gets no block added from a stale reading', () => {
    let theirs = '';
    meanwhile.run = () => {
      theirs = change((b) => void b.push({ type: 'text', id: 'third', text: 'New.' }));
    };
    const done = embed('third');
    expect(done.code).toBe(1);
    expect(done.err).toMatch(/changed while[\s\S]*nothing was written/);
    expect(dir.read('page.yaml')).toBe(theirs);
  });
});
