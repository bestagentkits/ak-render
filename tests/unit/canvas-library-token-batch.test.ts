/** Many token changes in one batch copy the token map once, not once each. */
import { describe, expect, it, vi } from 'vitest';
import { applyCommands } from '../../src/design/commands/apply.js';
import { createDesignSession } from '../../src/design/commands/session.js';
import type { Command } from '../../src/design/commands/types.js';
import { serializeDesign, type Token } from '../../src/design/index.js';
import { design } from './canvas-library-fixture.js';

const names = Array.from({ length: 300 }, (_, i) => `t${i}`);
const color = (value: string): Token => ({ type: 'color', value });
const tokens = Object.fromEntries(names.map((name) => [name, color('#000000')]));

describe('a batch of token changes', () => {
  it('copies the map a fixed number of times, however many tokens change', () => {
    const before = design([], [], { tokens });
    const commands: Command[] = names.map((name) => ({
      type: 'setToken',
      name,
      token: color('#ffffff'),
    }));
    const define = vi.spyOn(Object, 'defineProperty');
    const result = applyCommands(before, commands);
    const maps = new Set(
      define.mock.calls.filter(([, key]) => /^t\d+$/.test(String(key))).map(([map]) => map),
    );
    define.mockRestore();
    expect(result.ok).toBe(true);
    // The batch's own copy, and at most one more for the document handed back.
    expect(maps.size).toBeLessThanOrEqual(2);
    expect(before.tokens?.t0).toEqual(color('#000000'));
  });

  it('leaves no empty section, and undo restores what was there', () => {
    const before = design([], [], { tokens });
    const session = createDesignSession(before);
    const removed = session.apply(names.map((name) => ({ type: 'setToken', name, token: null })));
    expect(removed.ok).toBe(true);
    expect(session.document.tokens).toBeUndefined();
    session.undo();
    expect(serializeDesign(session.document)).toBe(serializeDesign(before));
  });
});
