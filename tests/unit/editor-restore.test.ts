import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error The editor runtime is plain JavaScript bundled into the page.
import { createRestorer } from '../../src/editor/runtime/restore.js';

function editor(content: string) {
  const state = { content, locked: [] as boolean[], loaded: null as string | null };
  const restorer = createRestorer({
    current: () => ({ text: state.content }),
    load: (spec: { text: string }) => {
      state.loaded = spec.text;
    },
    lock: (on: boolean) => state.locked.push(on),
  });
  return { state, restorer };
}

describe('replacing the open content', () => {
  it('keeps what appeared since before loading over it', async () => {
    const { state, restorer } = editor('typed since');
    const keep = vi.fn(async () => true);
    expect(await restorer.load({ text: 'old' }, { text: 'kept' }, keep)).toBe(true);
    expect(keep).toHaveBeenCalledWith({ text: 'typed since' });
    expect(state.loaded).toBe('old');
  });

  it('replaces nothing when the newer content cannot be kept', async () => {
    const { state, restorer } = editor('typed since');
    expect(await restorer.load({ text: 'old' }, { text: 'kept' }, async () => false)).toBe(false);
    expect(state.loaded).toBeNull();
  });

  it('runs one restore at a time and resumes editing when it fails', async () => {
    const { state, restorer } = editor('x');
    let release = () => {};
    const first = restorer.run(
      () =>
        new Promise<void>((_done, fail) => {
          release = () => fail(new Error('storage'));
        }),
    );
    expect(await restorer.run(async () => 'second')).toBeNull();
    release();
    await expect(first).rejects.toThrow('storage');
    expect(state.locked).toEqual([true, false]);
  });
});
