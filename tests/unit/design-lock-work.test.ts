// biome-ignore-all lint/suspicious/noExplicitAny: the fixture is edited in place.
/** How much a lock check serialises, counted in characters rather than seconds. */
import { describe, expect, it, vi } from 'vitest';
import { applyCommands, parseDesign } from '../../src/design/index.js';
import { card } from './design-fixture.js';

const work = vi.hoisted(() => ({ characters: 0, resolved: 0 }));
vi.mock('../../src/design/resolve.js', async (original) => {
  const actual = await original<typeof import('../../src/design/resolve.js')>();
  return {
    ...actual,
    resolveTokens: (...args: Parameters<typeof actual.resolveTokens>) => {
      work.resolved += 1;
      return actual.resolveTokens(...args);
    },
  };
});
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
function crowd(
  count: number,
  override: object,
  run = (_: number): object => ({ fontWeight: 700 }),
) {
  const doc = card() as any;
  doc.nodes.label.text = 'x'.repeat(TEXT);
  doc.nodes.label.runs = Array.from({ length: 200 }, (_, i) => ({
    start: i,
    end: i + 1,
    textStyle: run(i),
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

  it('resolve the families of shared runs once, whatever each overrides', () => {
    const resolved = (count: number) => {
      const doc = crowd(count, { textStyle: { fontSize: 20 } }, (i) => ({ fontSize: 10 + i }));
      work.resolved = 0;
      expect(applyCommands(doc, [{ type: 'set', id: 'label', props: { x: 3 } }]).ok).toBe(true);
      return work.resolved;
    };
    // The 200 runs are not resolved again for each instance.
    expect((resolved(101) - resolved(1)) / 100).toBeLessThan(20);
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

/** As `crowd`, with runs that stay distinct, links, and both locks on every instance. */
function styledCrowd(count: number) {
  const doc = card() as any;
  doc.nodes.label.text = `bold ${'a'.repeat(1000)}`;
  doc.nodes.label.runs = [
    { start: 0, end: 4, textStyle: { fontWeight: 700 } },
    ...Array.from({ length: 200 }, (_, i) => ({
      start: 5 + i,
      end: 6 + i,
      textStyle: i % 2 ? {} : { italic: false },
      href: i % 2 ? '#a' : '#b',
    })),
  ];
  for (let i = 0; i < count; i += 1) {
    doc.nodes[`i${i}`] = {
      id: `i${i}`,
      type: 'instance',
      x: i,
      y: 0,
      width: 80,
      height: 28,
      component: 'badge',
      // Equal overrides that are separate objects, as a read file has them.
      overrides: { label: { opacity: 0.5 } },
      locks: { content: true, style: true },
    };
    doc.children.push(`i${i}`);
  }
  const parsed = parseDesign(JSON.stringify(doc));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return parsed.document;
}

describe('a text edit of a definition that many locked instances show', () => {
  /** Plain text stays plain and links stay where they are; only letters change. */
  const rewrite = { text: `bold ${'b'.repeat(1000)}` };
  const styleOnly = (count: number) => {
    const doc = styledCrowd(count) as any;
    for (const node of Object.values(doc.nodes) as any[])
      if (node.type === 'instance') node.locks = { style: true };
    return doc;
  };

  it('compares the two texts once, however many instances there are', () => {
    const cost = (count: number) => {
      const doc = styleOnly(count);
      work.characters = 0;
      expect(applyCommands(doc, [{ type: 'set', id: 'label', props: rewrite }]).ok).toBe(true);
      return work.characters;
    };
    // An instance adds its own few numbers, not the text or its runs.
    expect((cost(101) - cost(1)) / 100).toBeLessThan(1000);
  });

  it('gives the same verdict for one instance and for forty', () => {
    for (const count of [1, 10, 40])
      expect(
        applyCommands(styleOnly(count), [{ type: 'set', id: 'label', props: rewrite }]).ok,
        `${count} instances`,
      ).toBe(true);
  });
});
