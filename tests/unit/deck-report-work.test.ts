/**
 * What the whole of a block says is worked out once for it, not again for each
 * tag in it. Counted, since a time would depend on the machine.
 */

import { describe, expect, it, vi } from 'vitest';
import { loneTick } from '../../src/deck/agent/report-html.js';
import { readReport } from '../../src/deck/agent/report-tree.js';

vi.mock('../../src/deck/agent/report-html.js', async (original) => {
  const actual = await original<typeof import('../../src/deck/agent/report-html.js')>();
  return { ...actual, loneTick: vi.fn(actual.loneTick) };
});

describe('a block with a great many tags read as quoted', () => {
  it.each([
    ['each next to its own element', '`<s>` <b></b>'.repeat(7689)],
    ['all before the elements', '`<s>` '.repeat(8000) + '<b></b>'.repeat(7400)],
  ])('is looked over once: %s', (_, inside) => {
    vi.mocked(loneTick).mockClear();
    const read = readReport(`# T\n\n## S\n\nWe ship in May.\n\n<div>\n${inside}\n</div>\n`);
    expect(vi.mocked(loneTick).mock.calls.length).toBeLessThanOrEqual(1);
    expect(read.blocks.length).toBeGreaterThan(0);
  });
});
