import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { designText, type Folder, folder, full, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
beforeEach(() => {
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('art.akdesign', designText());
  const done = dir.cli(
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
  expect(done.err).toBe('');
});
afterEach(() => dir.remove());

// biome-ignore lint/suspicious/noExplicitAny: answers are asserted field by field.
const call = (args: Record<string, unknown>): Promise<any> =>
  createDocumentWorkspace({ root: dir.at('.'), actor: { kind: 'agent' } }).run(args);
const frameBlock = () => parse(dir.read('page.yaml')).blocks.at(-1);
const pinned = () => Object.keys(parse(dir.read('page.yaml')).assets);

describe('a pinned frame in a local document', () => {
  it('keeps its block id and copy through a refresh made beside the document service', async () => {
    const before = await call({ action: 'get', documentId: 'page.yaml' });
    const id = frameBlock().id;
    const first = pinned();

    dir.write('art.akdesign', designText(full('A new headline')));
    expect(dir.cli('canvas', 'frame', 'refresh', dir.at('page.yaml')).err).toBe('');

    const after = await call({ action: 'get', documentId: 'page.yaml' });
    expect(after.revision.revision).toBe(before.revision.revision + 1);
    expect(frameBlock().id).toBe(id);
    expect(pinned()).toHaveLength(1);
    expect(pinned()).not.toEqual(first);

    const edited = await call({
      action: 'patch',
      documentId: 'page.yaml',
      baseRevision: after.revision.revision,
      ops: [{ op: 'replace', path: `/blocks/@${id}/alt`, value: 'The new plan' }],
    });
    expect(edited.revision.revision).toBe(after.revision.revision + 1);
    expect(frameBlock()).toMatchObject({ id, alt: 'The new plan' });
    expect(pinned()).toHaveLength(1);
  });

  it('refuses a patch made on the revision before the refresh', async () => {
    const before = await call({ action: 'get', documentId: 'page.yaml' });
    dir.write('art.akdesign', designText(full('A new headline')));
    dir.cli('canvas', 'frame', 'refresh', dir.at('page.yaml'));
    const stale = await call({
      action: 'patch',
      documentId: 'page.yaml',
      baseRevision: before.revision.revision,
      ops: [{ op: 'replace', path: `/blocks/@${frameBlock().id}/alt`, value: 'Stale' }],
    }).catch((error: Error) => error);
    expect(JSON.stringify(stale) + String(stale)).toContain('DOC_');
    expect(frameBlock().alt).toBe('The plan at a glance');
  });
});
