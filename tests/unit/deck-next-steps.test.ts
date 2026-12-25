import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { createDocumentWorkspace } from '../../src/document/document-workspace.js';
import { DOCS_STUDIO_JS } from '../../src/studio/docs/docs-studio-client.js';
import { type DocsStudio, startDocsStudio } from '../../src/studio/docs/docs-studio-server.js';

let root: string;
let studio: DocsStudio | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ak-render-deck-next-'));
});
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  rmSync(root, { recursive: true, force: true });
});

const deck = {
  kind: 'deck',
  version: 1,
  meta: { title: 'Talk' },
  slides: [{ layout: 'title-content', objects: [{ type: 'text', slot: 'title', text: 'One' }] }],
};
const page = { version: 1, meta: { title: 'Page' }, blocks: [{ type: 'text', text: 'One' }] };

const run = (args: Record<string, unknown>) =>
  createDocumentWorkspace({ root, actor: { kind: 'agent' } }).run(args) as Promise<
    Record<string, any>
  >;
const entries = async (): Promise<Record<string, any>[]> =>
  (await run({ action: 'list' })).documents;

describe('what a refusal or a listing says about a deck', () => {
  it('names the next step for one that no longer validates, and leaves a page entry as it was', async () => {
    writeFileSync(join(root, 'talk.yaml'), stringify(deck));
    writeFileSync(join(root, 'page.yaml'), stringify(page));
    await entries();
    writeFileSync(join(root, 'talk.yaml'), stringify({ ...deck, slides: 'none' }));
    writeFileSync(join(root, 'page.yaml'), stringify({ ...page, blocks: 'none' }));
    const listed = await entries();
    const of = (path: string) => listed.find((entry) => entry.path === path);
    expect(of('talk.yaml')).toMatchObject({ status: 'invalid' });
    expect(of('talk.yaml')?.note).toContain(`get ${of('talk.yaml')?.documentId}`);
    expect(of('page.yaml')).toMatchObject({ status: 'invalid' });
    expect(of('page.yaml')).not.toHaveProperty('note');
  });

  it('names the next call when an export would write over a deck', async () => {
    writeFileSync(join(root, 'talk.yaml'), stringify(deck));
    writeFileSync(join(root, 'page.yaml'), stringify(page));
    const [first, second] = await entries();
    const onto = async (from: string, out: string) =>
      run({ action: 'export', documentId: from, out });
    const ids = [first, second].map((entry) => entry?.documentId as string);
    const overDeck = await onto(ids[0] as string, 'talk.yaml');
    expect(overDeck).toMatchObject({ code: 'DOC_FORBIDDEN', next: { action: 'list' } });
    const overPage = await onto(ids[0] as string, 'page.yaml');
    expect(overPage).toMatchObject({ code: 'DOC_FORBIDDEN' });
    expect(overPage).not.toHaveProperty('next');
  });

  it('has Docs Studio say what edits a deck instead of building a page from it', async () => {
    writeFileSync(join(root, 'talk.yaml'), stringify(deck));
    studio = await startDocsStudio({ root });
    const get = (path: string) => fetch(new URL(path, studio?.url));
    const { documents } = (await (await get('api/documents')).json()) as Record<string, any>;
    expect(documents).toMatchObject([{ path: 'talk.yaml', deck: true }]);
    const id = documents[0].id as string;
    const refused = await get(`api/view?id=${encodeURIComponent(id)}`);
    expect(refused.status).toBe(409);
    const answer = (await refused.json()) as Record<string, string>;
    expect(answer.code).toBe('DECK_DOCUMENT');
    expect(answer.message).toContain('ak-render document patch');
    // The app shows its own words for it, and opens no editor for a deck.
    expect(DOCS_STUDIO_JS).toContain("DECK_DOCUMENT: 'deckOnly'");
    expect(DOCS_STUDIO_JS).toContain('!info.deck');
  });
});
