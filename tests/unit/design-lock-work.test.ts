// biome-ignore-all lint/suspicious/noExplicitAny: the fixture is edited in place.
/** How much a lock check serialises, counted in characters rather than seconds. */
import { describe, expect, it, vi } from 'vitest';
import { applyCommands, parseDesign } from '../../src/design/index.js';
import { card } from './design-fixture.js';

const work = vi.hoisted(() => ({ characters: 0 }));
vi.mock('../../src/json.js', async (original) => {
  const actual = await original<typeof import('../../src/json.js')>();
  return {
    ...actual,
    canonicalStringify: (value: Parameters<typeof actual.canonicalStringify>[0]) => {
      const text = actual.canonicalStringify(value);
      work.characters += text.length;
      return text;
    },
  };
});

const TEXT = 20_000;

/** `count` locked instances of one long text layer, each overriding its opacity. */
function crowd(count: number, override: object) {
  const doc = card() as any;
  doc.nodes.label.text = 'x'.repeat(TEXT);
  doc.nodes.label.runs = Array.from({ length: 200 }, (_, i) => ({
    start: i,
    end: i + 1,
    textStyle: { fontWeight: 700 },
  }));
  for (let i = 0; i < count; i += 1) {
    doc.nodes[`i${i}`] = {
      id: `i${i}`,
      type: 'instance',
      x: i,
      y: 0,
      width: 80,
      height: 28,
      component: 'badge',
      overrides: { label: override },
      locks: { content: true, style: true },
    };
    doc.children.push(`i${i}`);
  }
  const parsed = parseDesign(JSON.stringify(doc));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return parsed.document;
}

const cost = (count: number) => {
  const doc = crowd(count, { opacity: 0.5 });
  work.characters = 0;
  const result = applyCommands(doc, [{ type: 'set', id: 'label', props: { x: 3 } }]);
  expect(result.ok).toBe(true);
  return work.characters;
};

describe('locked instances of one definition', () => {
  it('serialise what no override changes once, however many there are', () => {
    // Each further instance costs far less than the text it shows.
    expect((cost(101) - cost(1)) / 100).toBeLessThan(TEXT / 10);
  });

  it('still see a change to the layer they share and to what they override', () => {
    const doc = crowd(3, { opacity: 0.5 });
    for (const props of [{ text: 'y', runs: null }, { fills: [] }, { runs: null }])
      expect(
        applyCommands(doc, [{ type: 'set', id: 'label', props: props as any }]),
        JSON.stringify(props),
      ).toMatchObject('fills' in props ? { ok: true } : { ok: false, code: 'LOCKED' });
    expect(
      applyCommands(doc, [{ type: 'set', id: 'i1', props: { overrides: null } }]),
    ).toMatchObject({ ok: false, code: 'LOCKED' });
  });
});
