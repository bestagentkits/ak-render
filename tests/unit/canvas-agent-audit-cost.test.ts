/** The work of matching literal values against tokens does not multiply layers by tokens. */
import { describe, expect, it, vi } from 'vitest';
import { auditDesign } from '../../src/canvas/agent/audit.js';
import { sceneOf } from '../../src/canvas/agent/net-effect.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';

const work = vi.hoisted(() => ({ parsed: 0 }));
vi.mock('../../src/audit/color-contrast.js', async (actual) => {
  const real = await actual<typeof import('../../src/audit/color-contrast.js')>();
  return {
    ...real,
    hexChannels: (value: string) => {
      work.parsed += 1;
      return real.hexChannels(value);
    },
  };
});

const TOKENS = 100;

/** `count` shapes of a few literal colours, over many colour tokens. */
function shapes(count: number): DesignDocument {
  const ids = Array.from({ length: count }, (_, at) => `s${at}`);
  const nodes = ids.map(
    (id, at) =>
      ({
        id,
        type: 'shape',
        shape: 'rectangle',
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        fills: [{ kind: 'solid', color: `#00000${at % 4}` }],
      }) as DesignNode,
  );
  return {
    format: 'akdesign',
    version: 1,
    id: 'design-cost',
    name: 'Cost',
    children: ids,
    nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    tokens: Object.fromEntries(
      Array.from({ length: TOKENS }, (_, at) => [
        `t${at}`,
        { type: 'color', value: `#0000${(at + 16).toString(16)}` },
      ]),
    ),
  };
}

function cost(count: number) {
  const document = shapes(count);
  const scene = sceneOf(document);
  let listed = 0;
  document.tokens = new Proxy(document.tokens as object, {
    ownKeys: (target) => {
      listed += 1;
      return Reflect.ownKeys(target);
    },
  }) as NonNullable<DesignDocument['tokens']>;
  work.parsed = 0;
  const { findings } = auditDesign(document, () => true, scene);
  return { listed, parsed: work.parsed, findings };
}

describe('token drift', () => {
  it('reads the tokens once, and each value once, however many layers there are', () => {
    const few = cost(8);
    const many = cost(400);
    expect(many.listed).toBe(1);
    expect(many.parsed).toBe(few.parsed);
    expect(many.parsed).toBeLessThanOrEqual(TOKENS + 4);
    expect(many.findings).toHaveLength(400);
    expect(many.findings[1]).toMatchObject({
      objectId: 's1',
      expected: { token: 't0', value: '#000010' },
    });
  });
});
