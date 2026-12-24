import { renameSync, rmSync, symlinkSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { compile } from '../../src/index.js';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('art.akdesign', designText());
  for (const name of ['one.yaml', 'two.yaml']) {
    dir.write(name, PAGE);
    const done = dir.cli(
      'canvas',
      'frame',
      'embed',
      dir.at(name),
      dir.at('art.akdesign'),
      '--frame',
      'board',
      '--alt',
      'Plan',
    );
    expect(done.err).toBe('');
  }
});
afterEach(() => dir.remove());

const frame = (verb: string, spec: string, ...more: string[]) =>
  dir.cli('canvas', 'frame', verb, dir.at(spec), ...more);
const status = (spec: string, ...more: string[]) => {
  const done = frame('status', spec, '--json', ...more);
  return { code: done.code, frames: JSON.parse(done.out).frames };
};
const html = (spec: string) => compile(parse(dir.read(spec))).html;

describe('refreshing a pinned frame', () => {
  it('changes only the page it is asked to', () => {
    const before = dir.read('one.yaml');
    const otherText = dir.read('two.yaml');
    const otherPage = html('two.yaml');
    dir.write('art.akdesign', designText(full('Annual plan')));
    // Editing the design alone changes no page.
    expect(html('one.yaml')).toContain('Quarterly plan');
    expect(status('one.yaml').frames[0]).toMatchObject({ status: 'changed' });
    expect(dir.read('one.yaml')).toBe(before);

    const done = frame('refresh', 'one.yaml');
    expect(done.err).toBe('');
    expect(done.out).toContain('headline');
    expect(html('one.yaml')).toContain('Annual plan');
    expect(dir.read('one.yaml')).toContain('# this comment must survive');
    expect(Object.keys(parse(dir.read('one.yaml')).assets)).toHaveLength(1);
    expect(dir.read('two.yaml')).toBe(otherText);
    expect(html('two.yaml')).toBe(otherPage);
    expect(status('one.yaml').frames[0]).toMatchObject({ status: 'current' });
  });

  it('keeps a copy that another block of the page still shows', () => {
    const page = parse(dir.read('one.yaml'));
    page.blocks.push({ ...page.blocks.at(-1), id: 'again' });
    dir.write('one.yaml', stringify(page));
    dir.write('art.akdesign', designText(full('Annual plan')));
    expect(frame('refresh', 'one.yaml', '--block', 'again').code).toBe(0);
    expect(Object.keys(parse(dir.read('one.yaml')).assets)).toHaveLength(2);
    expect(html('one.yaml')).toContain('Quarterly plan');
    expect(html('one.yaml')).toContain('Annual plan');
  });

  it('writes nothing on a dry run', () => {
    const before = dir.read('one.yaml');
    dir.write('art.akdesign', designText(full('Annual plan')));
    expect(frame('refresh', 'one.yaml', '--dry-run').out).toContain('Would refresh');
    expect(dir.read('one.yaml')).toBe(before);
  });

  it.each([
    ['content', { content: true }],
    ['geometry', { geometry: true }],
  ])('obeys a %s lock on the block', (name, locks) => {
    const page = parse(dir.read('one.yaml'));
    page.blocks.at(-1).locks = locks;
    dir.write('one.yaml', stringify(page));
    const before = dir.read('one.yaml');
    dir.write('art.akdesign', designText(full('Annual plan', { width: 400, height: 200 })));
    const done = frame('refresh', 'one.yaml');
    expect(done.code).toBe(1);
    expect(done.err).toContain(`locks.${name}`);
    expect(dir.read('one.yaml')).toBe(before);
  });

  it('reports a deleted source, keeps the page building, and gets the design back', () => {
    const before = html('one.yaml');
    rmSync(dir.at('art.akdesign'));
    const gone = status('one.yaml');
    expect(gone.code).toBe(1);
    expect(gone.frames[0]).toMatchObject({ status: 'source-missing' });
    expect(gone.frames[0].next).toContain('canvas frame recover');
    expect(frame('refresh', 'one.yaml').err).toContain('--source');
    expect(html('one.yaml')).toBe(before);

    const back = dir.at('back.akdesign');
    expect(frame('recover', 'one.yaml', '--out', back).err).toBe('');
    expect(status('one.yaml', '--source', back).frames[0]).toMatchObject({ status: 'current' });
    expect(frame('refresh', 'one.yaml', '--source', back).code).toBe(0);
    expect(status('one.yaml').frames[0]).toMatchObject({ status: 'current' });
    // Recovery never writes over a file.
    expect(frame('recover', 'one.yaml', '--out', back).code).toBe(1);
  });

  it('follows a moved source when told where it went', () => {
    renameSync(dir.at('art.akdesign'), dir.at('moved.akdesign'));
    expect(frame('refresh', 'one.yaml', '--source', dir.at('moved.akdesign')).code).toBe(0);
    expect(parse(dir.read('one.yaml')).blocks.at(-1).source.document).toBe('moved.akdesign');
  });

  it.each([
    ['source-unreadable', () => dir.write('art.akdesign', 'not a design')],
    [
      'source-mismatch',
      () => dir.write('art.akdesign', designText({ ...full(), id: 'other-one' })),
    ],
    [
      'frame-gone',
      () => {
        const doc = full();
        doc.children = doc.children.filter((id) => id !== 'board');
        for (const id of ['board', 'headline', 'more', 'dot-1', 'numbers']) delete doc.nodes[id];
        dir.write('art.akdesign', designText(doc));
      },
    ],
  ])('says %s and changes nothing', (expected, breakIt) => {
    const before = dir.read('one.yaml');
    breakIt();
    expect(status('one.yaml').frames[0]).toMatchObject({ status: expected });
    const done = frame('refresh', 'one.yaml');
    expect(done.code).toBe(1);
    expect(done.err).toContain('Next:');
    expect(dir.read('one.yaml')).toBe(before);
  });

  it('does not read a recorded path that leaves the folder of the page', () => {
    const page = parse(dir.read('one.yaml'));
    page.blocks.at(-1).source.document = '../art.akdesign';
    dir.write('one.yaml', stringify(page));
    expect(status('one.yaml').frames[0].message).toContain("leaves the spec's folder");
  });

  it.skipIf(process.platform === 'win32')('does not follow a link out of the folder', () => {
    const outside = folder();
    outside.write('art.akdesign', designText());
    rmSync(dir.at('art.akdesign'));
    symlinkSync(outside.at('art.akdesign'), dir.at('art.akdesign'));
    expect(status('one.yaml').frames[0]).toMatchObject({ status: 'source-unreadable' });
    outside.remove();
  });

  it('explains how it was asked wrongly', () => {
    expect(frame('embed', 'one.yaml').code).toBe(2);
    expect(frame('refresh', 'one.yaml', '--nope').err).toContain('canvas frame refresh <spec>');
  });
});
