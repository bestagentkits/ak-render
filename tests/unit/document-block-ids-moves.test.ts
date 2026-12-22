import { describe, expect, it } from 'vitest';
import { assignBlockIds } from '../../src/document/block-ids.js';
import { canonicalStringify, type JsonValue } from '../../src/json.js';
import { blockSites } from '../../src/spec/block-identity.js';

type Block = { type: string; id?: string; [key: string]: unknown };

const text = (value: string): Block => ({ type: 'text', text: value });
const section = (title: string, ...blocks: Block[]): Block => ({ type: 'section', title, blocks });
const tabs = (...items: [string, Block[]][]): Block => ({
  type: 'tabs',
  items: items.map(([title, blocks]) => ({ title, blocks })),
});
const spec = (...blocks: Block[]) =>
  ({ version: 1, meta: { title: 'T' }, blocks }) as unknown as JsonValue;

/** The id at a pointer, or of the block itself. */
const idAt = (input: JsonValue, pointer: string) =>
  blockSites(input).find((site) => site.pointer === pointer)?.id;
const allIds = (input: JsonValue) => blockSites(input).map((site) => site.id);

/** `next` with ids carried from `previous`. */
function carry(previous: JsonValue, next: JsonValue) {
  const before = assignBlockIds(previous);
  return { before, after: assignBlockIds(next, before) };
}

describe('a typo fixed by hand', () => {
  const kept = (from: string, to: string) => {
    const { before, after } = carry(
      spec(text('Intro'), text(from), text('End')),
      spec(text('Intro'), text(to), text('End')),
    );
    return idAt(after, '/blocks/1') === idAt(before, '/blocks/1');
  };

  it('keeps the id', () => {
    expect(kept('The quarterly reveune grew again', 'The quarterly revenue grew again')).toBe(true);
    expect(kept('We will recieve the parts soon', 'We will receive the parts soon')).toBe(true);
    expect(kept('Doanh thu quý này tăng manh', 'Doanh thu quý này tăng mạnh')).toBe(true);
  });

  it('does not take a swapped word, number or short text for a typo', () => {
    expect(kept('Revenue for region North grew', 'Revenue for region South grew')).toBe(false);
    expect(kept('The plan for year 2025 stands', 'The plan for year 2026 stands')).toBe(false);
    expect(kept('Old pricing', 'Legal disclaimer')).toBe(false);
    expect(kept('Old pricing', 'Old pricng')).toBe(false);
  });

  it('keeps nothing when the block also moved among others that changed', () => {
    const { before, after } = carry(
      spec(text('The quarterly reveune grew again'), text('one'), text('two')),
      spec(text('three'), text('four'), text('The quarterly revenue grew again'), text('five')),
    );
    expect(idAt(after, '/blocks/2')).not.toBe(idAt(before, '/blocks/0'));
  });
});

describe('ids inside containers', () => {
  it('does not give a removed section child to another section', () => {
    const { before, after } = carry(
      spec(section('Alpha', text('TBD')), section('Beta', text('TBD'))),
      spec(section('Beta', text('TBD'))),
    );
    expect(idAt(after, '/blocks/0')).toBe(idAt(before, '/blocks/1'));
    expect(idAt(after, '/blocks/0/blocks/0')).toBe(idAt(before, '/blocks/1/blocks/0'));
  });

  it('keeps a child with its section when another is inserted before it', () => {
    const { before, after } = carry(
      spec(section('Beta', text('TBD'))),
      spec(section('Alpha', text('TBD')), section('Beta', text('TBD'))),
    );
    expect(idAt(after, '/blocks/1/blocks/0')).toBe(idAt(before, '/blocks/0/blocks/0'));
    expect(allIds(before)).not.toContain(idAt(after, '/blocks/0/blocks/0'));
  });

  it('gives an unrelated replacement a new id', () => {
    for (const [from, to] of [
      [text('Old pricing'), text('Legal disclaimer')],
      [section('Old pricing', text('TBD')), section('Legal disclaimer', text('TBD'))],
      [text('Quarterly revenue for region North'), text('Quarterly revenue for region South')],
      [tabs(['Old pricing', [text('TBD')]]), tabs(['Legal disclaimer', [text('TBD')]])],
    ] as [Block, Block][]) {
      const { before, after } = carry(spec(from), spec(to));
      const inner = allIds(before).slice(-1);
      expect(allIds(after)).not.toEqual(expect.arrayContaining(inner));
    }
  });

  it('gives new ids when identical candidates cannot be told apart', () => {
    const { before, after } = carry(
      spec(text('TBD'), text('TBD'), text('End')),
      spec(text('TBD'), text('End')),
    );
    expect(allIds(before).slice(0, 2)).not.toContain(idAt(after, '/blocks/0'));
    expect(idAt(after, '/blocks/1')).toBe(idAt(before, '/blocks/2'));
  });
});

function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 48_271) >>> 0) % 2_147_483_647;
    return state % below;
  };
}

describe('after random outside edits', () => {
  it('no old id ever names other content', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const pick = random(seed);
      let fresh = 0;
      /** Which logical block each object is. */
      const origin = new Map<object, number>();
      let logical = 0;
      const born = <T extends Block>(block: T): T => {
        logical += 1;
        origin.set(block, logical);
        return block;
      };
      const unique = () => {
        fresh += 1;
        return `w${seed}x${fresh}`;
      };
      const regions = ['north', 'south', 'coastal', 'highland', 'delta', 'capital', 'island'];
      let region = pick(regions.length);
      const templated = () => {
        region += 1;
        return born(text(`revenue for region ${regions[region % regions.length]}${seed} grew`));
      };
      const leaf = () => born(text(pick(3) === 0 ? 'TBD' : `${unique()} ${unique()} ${unique()}`));
      const container = () =>
        born(section(pick(3) === 0 ? 'Notes' : unique(), ...Array.from({ length: pick(3) }, leaf)));
      const root = Array.from({ length: 2 + pick(4) }, () =>
        pick(2) ? container() : pick(2) ? leaf() : templated(),
      );
      const json = () => JSON.parse(JSON.stringify(spec(...root))) as JsonValue;
      const lists = () => [root, ...root.flatMap((b) => (b.blocks ? [b.blocks as Block[]] : []))];
      const located = (input: JsonValue) => {
        const found = new Map<string, { logical: number; content: string; block: Block }>();
        const walk = (list: Block[], pointer: string) =>
          list.forEach((block, index) => {
            const at = `${pointer}/${index}`;
            const id = idAt(input, at) as string;
            const { blocks: _children, ...own } = block;
            found.set(id, {
              logical: origin.get(block) as number,
              content: canonicalStringify(own as unknown as JsonValue),
              block,
            });
            if (block.blocks) walk(block.blocks as Block[], `${at}/blocks`);
          });
        walk(root, '/blocks');
        return found;
      };

      const before = assignBlockIds(json());
      const old = located(before);
      for (let edit = 1 + pick(4); edit > 0; edit -= 1) {
        const list = lists()[pick(lists().length)] as Block[];
        const at = pick(list.length + 1);
        const kind = pick(6);
        if (kind === 0) list.splice(at, 0, list === root && pick(2) ? container() : leaf());
        else if (kind === 1) list.splice(at, 1);
        else if (kind === 4) list.splice(at, 1, templated());
        else if (
          kind === 5 &&
          list[at]?.type === 'text' &&
          String(list[at]?.text).includes('region')
        ) {
          const block = list[at] as Block;
          block.text = String(block.text).replace('revenue', 'reveune');
        } else if (kind === 2 && list.length > 1) {
          list.splice(at, 0, ...list.splice(pick(list.length), 1));
        } else {
          const block = list[at];
          if (block?.type === 'text' && block.text !== 'TBD') block.text = `${block.text} more`;
          else if (block?.type === 'section') block.title = unique();
        }
      }
      const after = assignBlockIds(json(), before);
      for (const [id, now] of located(after)) {
        const then = old.get(id);
        if (then === undefined) continue;
        // The same block, or one that reads exactly as it did.
        const same = then.logical === now.logical || then.content === now.content;
        expect({ seed, id, same }).toEqual({ seed, id, same: true });
      }
    }
  });
});
