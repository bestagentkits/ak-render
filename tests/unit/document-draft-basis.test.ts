/** A draft remembers what its words were typed on, and where Cloud drafts live. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDraftController } from '../../src/document/draft-controller.js';
import {
  createMemoryBackend,
  decodeDraft,
  encodeDraft,
  readDraft,
} from '../../src/document/local-history.js';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { historyStringsFor } from '../../src/editor/runtime/history-strings.js';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { connectHost } from '../../src/editor/runtime/host.js';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { openIndexedDbBackend } from '../../src/editor/runtime/idb-backend.js';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { saveStringsFor } from '../../src/editor/runtime/save-strings.js';
import { specHash } from '../../src/spec/spec-hash.js';

const spec = (text: string) => ({ version: 1, blocks: [{ type: 'text', id: 'a', text }] });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the basis of a draft', () => {
  const controller = () => {
    const backend = createMemoryBackend();
    const drafts = createDraftController({
      backend,
      documentId: 'doc-a',
      location: '/drafts/cloud/page/doc-a',
      session: 's1',
      baseHash: specHash(spec('revision two')),
      base: '2',
    });
    const stored = async () => {
      await drafts.flush();
      const found = await readDraft(backend, await backend.get('drafts', drafts.key));
      if (!found.ok) throw new Error('no draft');
      return found.draft;
    };
    return { drafts, stored };
  };

  it('keeps an older basis for restored words until the next save', async () => {
    const { drafts, stored } = controller();
    drafts.change(spec('typed'));
    expect(await stored()).toMatchObject({ base: '2' });
    drafts.builtOn({ baseHash: specHash(spec('revision one')), base: '1' });
    drafts.change(spec('typed on one'));
    expect(await stored()).toMatchObject({ base: '1', baseHash: specHash(spec('revision one')) });
    drafts.rebase(specHash(spec('revision three')), '3');
    drafts.change(spec('more'));
    expect(await stored()).toMatchObject({ base: '3' });
  });

  it('still reads drafts written without a revision', () => {
    const record = encodeDraft({
      documentId: 'doc-a',
      location: '/notes.html',
      session: 's1',
      baseHash: specHash(spec('one')),
      spec: spec('typed'),
      savedAt: '2026-12-20T10:00:00.000Z',
    });
    expect(record).not.toHaveProperty('base');
    expect(decodeDraft(record).ok).toBe(true);
  });
});

describe('the page under a service', () => {
  function hosted(marker: object) {
    const sent: { base?: string }[] = [];
    const parent = { postMessage: (message: { base?: string }) => sent.push(message) };
    vi.stubGlobal('window', { parent, addEventListener: () => {} });
    vi.stubGlobal('document', {
      getElementById: () => ({ textContent: JSON.stringify(marker) }),
    });
    const host = connectHost();
    if (host === null) throw new Error('no host');
    return { host, sent };
  }

  it('names the revision the words were typed on when it saves', () => {
    const { host, sent } = hosted({ origin: 'http://127.0.0.1:1', base: '2', remote: true });
    host.from('1');
    void host.save(spec('typed'), {});
    host.from();
    void host.save(spec('typed'), {});
    expect(sent.map((message) => message.base)).toEqual(['1', '2']);
    expect(host.revision()).toBe('2');
  });

  it('waits for a person to name a copy, however long that takes', async () => {
    vi.useFakeTimers();
    const { host } = hosted({ origin: 'http://127.0.0.1:1', base: '2', remote: true });
    let answered = false;
    void host.saveCopy(spec('typed')).then(() => {
      answered = true;
    });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(answered).toBe(false);
  });

  it('keeps one account apart from another', () => {
    const { host } = hosted({ origin: 'http://127.0.0.1:1', base: '2', scope: 'abc' });
    expect(host.scope).toBe('abc');
    const opened: string[] = [];
    const factory = {
      open: (name: string) => {
        opened.push(name);
        throw new Error('refused');
      },
    };
    void openIndexedDbBackend(factory as never, 'ak-render-cloud-abc');
    expect(opened).toEqual(['ak-render-cloud-abc']);
  });
});

describe('what the page says about a Cloud document', () => {
  it('never calls it a file', () => {
    const keys = [
      'saveTip',
      'exportEditableHelp',
      'notSaved',
      'draftHelp',
      'storageFailed',
      'fileEntry',
      'fileEntryHelp',
      'restoreNotKept',
      'restoreRefused',
      'saveDraftAsNew',
    ];
    for (const [lang, word] of [
      ['en', /\bfile\b/i],
      ['vi', /tệp/i],
    ] as const) {
      const save = saveStringsFor(lang);
      const history = historyStringsFor(lang);
      const said = [
        { ...save, ...save.remote },
        { ...history, ...history.remote },
      ].flatMap((strings) =>
        keys.flatMap((key) => (strings as Record<string, unknown>)[key] ?? []),
      );
      expect(said.length).toBeGreaterThan(8);
      for (const text of said) expect(text).not.toMatch(word);
    }
  });
});
