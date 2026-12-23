/** A step that throws part way must leave the session as it was. */
import { describe, expect, it, vi } from 'vitest';
import { createDesignSession, serializeDesign } from '../../src/design/index.js';
import { card } from './design-fixture.js';

const fail = vi.hoisted(() => ({ hash: false }));
vi.mock('../../src/design/serialize.js', async (original) => {
  const actual = await original<typeof import('../../src/design/serialize.js')>();
  return {
    ...actual,
    designHash: (doc: Parameters<typeof actual.designHash>[0]) => {
      if (fail.hash) throw new Error('cannot hash');
      return actual.designHash(doc);
    },
  };
});

describe('a session step that fails', () => {
  it('changes neither the document nor the history', () => {
    const session = createDesignSession(card());
    session.apply([{ type: 'setName', name: 'one' }]);
    session.apply([{ type: 'setName', name: 'two' }]);
    session.undo();
    const state = () => [
      serializeDesign(session.document),
      session.undoStack.length,
      session.redoStack.length,
    ];
    const before = state();
    fail.hash = true;
    for (const attempt of [
      () => session.undo(),
      () => session.redo(),
      () => session.apply([{ type: 'setName', name: 'three' }]),
    ]) {
      expect(attempt).toThrow('cannot hash');
      expect(state()).toEqual(before);
    }
    fail.hash = false;
    expect(session.redo()).toMatchObject({ ok: true });
    expect(session.document.name).toBe('two');
  });
});
