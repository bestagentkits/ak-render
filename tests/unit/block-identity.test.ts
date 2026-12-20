import { describe, expect, it } from 'vitest';
import {
  brokenReferences,
  compile,
  copyWithFreshIds,
  type JsonValue,
  materializeIds,
  normalizeSpec,
  patch,
  specHash,
  validate,
} from '../../src/index.js';

/** A section and a tabs block, each with nested blocks, and a button that targets one of them. */
function nestedSpec(): JsonValue {
  return {
    version: 1,
    meta: { title: 'Identity' },
    blocks: [
      {
        type: 'section',
        title: 'Overview',
        blocks: [
          { type: 'text', text: 'Intro' },
          { type: 'code', id: 'snippet', language: 'bash', text: 'echo hi' },
        ],
      },
      {
        type: 'tabs',
        items: [
          { title: 'One', blocks: [{ type: 'text', text: 'First tab' }] },
          { title: 'Two', text: 'Second tab' },
        ],
      },
      {
        type: 'button',
        label: 'Copy',
        on: { click: [{ action: 'copy', target: 'snippet' }] },
      },
    ],
  };
}

function ids(spec: JsonValue): Map<string, string> {
  return new Map(
    normalizeSpec(spec)
      .ir.nodes.filter((node) => node.type !== 'page')
      .map((node) => [node.path, node.id]),
  );
}

function at(spec: JsonValue, ...keys: (string | number)[]): Record<string, JsonValue> {
  let current: JsonValue = spec;
  for (const key of keys) current = (current as Record<string, JsonValue>)[key] as JsonValue;
  return current as Record<string, JsonValue>;
}

describe('materializeIds', () => {
  it('starts from a valid spec', () => {
    expect(validate(nestedSpec()).diagnostics).toEqual([]);
  });

  it('writes the derived id of each addressed block, across nested slots', () => {
    const spec = nestedSpec();
    const before = ids(spec);
    const result = materializeIds(spec, ['/blocks/0/blocks/0', '/blocks/1/items/0/blocks/0']);
    expect(result.ok).toBe(true);
    expect(result.ids).toEqual([
      { pointer: '/blocks/0/blocks/0', id: before.get('$.blocks[0].blocks[0]') },
      { pointer: '/blocks/1/items/0/blocks/0', id: before.get('$.blocks[1].items[0].blocks[0]') },
    ]);
    expect(at(result.spec, 'blocks', 0, 'blocks', 0).id).toBe(before.get('$.blocks[0].blocks[0]'));
    // Untouched blocks keep deriving their id, and the input is not mutated.
    expect(at(result.spec, 'blocks', 0).id).toBeUndefined();
    expect(at(spec, 'blocks', 0, 'blocks', 0).id).toBeUndefined();
  });

  it('materializes every block when no pointers are given, keeping author ids', () => {
    const result = materializeIds(nestedSpec());
    expect(result.ok).toBe(true);
    expect(result.ids).toHaveLength(6);
    expect(at(result.spec, 'blocks', 0, 'blocks', 1).id).toBe('snippet');
    expect(ids(result.spec)).toEqual(ids(nestedSpec()));
  });

  it('compiles the same page before and after', () => {
    const spec = nestedSpec();
    expect(compile(materializeIds(spec).spec).html).toBe(compile(spec).html);
  });

  it('refuses a pointer that names no block, changing nothing', () => {
    const spec = nestedSpec();
    const result = materializeIds(spec, ['/blocks/0', '/blocks/9', '/meta']);
    expect(result.ok).toBe(false);
    expect(result.spec).toEqual(spec);
    expect(result.diagnostics.map((entry) => entry.path)).toEqual(['paths[1]', 'paths[2]']);
  });

  it('refuses a stale baseHash like patch does', () => {
    const result = materializeIds(nestedSpec(), undefined, { baseHash: 's-stale' });
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]?.code).toBe('SPEC_PATCH_CONFLICT');
    const fresh = materializeIds(nestedSpec(), undefined, { baseHash: specHash(nestedSpec()) });
    expect(fresh.ok).toBe(true);
    expect(fresh.hash).toBe(specHash(fresh.spec));
  });
});

describe('structural edits with materialized ids', () => {
  it('keeps an id through an insert before the block, where a derived id would shift', () => {
    const spec = nestedSpec();
    const derived = ids(spec).get('$.blocks[0].blocks[0]');
    const inserted = patch(spec, [
      { op: 'add', path: '/blocks/0/blocks/0', value: { type: 'text', text: 'New' } },
    ]);
    expect(ids(inserted.spec).get('$.blocks[0].blocks[1]')).not.toBe(derived);

    const fixed = materializeIds(spec, ['/blocks/0/blocks/0']);
    const afterInsert = patch(
      fixed.spec,
      [{ op: 'add', path: '/blocks/0/blocks/0', value: { type: 'text', text: 'New' } }],
      { baseHash: fixed.hash },
    );
    expect(afterInsert.diagnostics).toEqual([]);
    expect(ids(afterInsert.spec).get('$.blocks[0].blocks[1]')).toBe(derived);
  });

  it('moves a block from a section into a tab by its id', () => {
    const fixed = materializeIds(nestedSpec(), ['/blocks/0/blocks/0']);
    const id = fixed.ids[0]?.id as string;
    const moved = patch(fixed.spec, [
      { op: 'move', from: `/blocks/@${id}`, path: '/blocks/1/items/0/blocks/1' },
    ]);
    expect(moved.ok).toBe(true);
    expect(ids(moved.spec).get('$.blocks[1].items[0].blocks[1]')).toBe(id);
  });

  it('duplicates a block with fresh ids and remaps a target inside the copy', () => {
    const spec = nestedSpec();
    const block: JsonValue = {
      type: 'section',
      title: 'Snippet',
      blocks: [
        { type: 'code', id: 'snippet', language: 'bash', text: 'echo hi' },
        { type: 'button', label: 'Copy', on: { click: [{ action: 'copy', target: 'snippet' }] } },
        { type: 'button', label: 'Other', on: { click: [{ action: 'copy', target: 'outside' }] } },
      ],
    };
    const copy = copyWithFreshIds(spec, block);
    expect(copy.remap).toEqual({ snippet: 'snippet-copy' });
    expect(at(copy.block, 'blocks', 0).id).toBe('snippet-copy');
    expect(at(copy.block, 'blocks', 1, 'on', 'click', 0).target).toBe('snippet-copy');
    expect(at(copy.block, 'blocks', 2, 'on', 'click', 0).target).toBe('outside');
    expect(at(block, 'blocks', 0).id).toBe('snippet');

    const inserted = patch(spec, [{ op: 'add', path: '/blocks/-', value: copy.block }]);
    expect(inserted.diagnostics.filter((entry) => entry.message.includes('duplicate'))).toEqual([]);
    // A second copy picks the next free id.
    expect(copyWithFreshIds(inserted.spec, block).remap).toEqual({ snippet: 'snippet-copy-2' });
  });

  it('gives a copied block named by a derived id its own id, so the copy drives the copy', () => {
    const base = nestedSpec() as Record<string, JsonValue>;
    const panel: JsonValue = {
      type: 'section',
      title: 'Snippet',
      blocks: [
        { type: 'code', language: 'bash', text: 'echo copy' },
        { type: 'text', text: 'Untargeted' },
      ],
    };
    const withPanel = { ...base, blocks: [...(base.blocks as JsonValue[]), panel] };
    const derived = ids(withPanel).get('$.blocks[3].blocks[0]') as string;
    const untargeted = ids(withPanel).get('$.blocks[3].blocks[1]') as string;
    // The button inside the section copies the code block by its derived id.
    (at(withPanel, 'blocks', 3).blocks as JsonValue[]).push({
      type: 'button',
      label: 'Copy',
      on: { click: [{ action: 'copy', target: derived }] },
    });
    const spec = withPanel as JsonValue;
    expect(brokenReferences(spec)).toEqual([]);

    const original = at(spec, 'blocks', 3);
    const copy = copyWithFreshIds(spec, original);
    const fresh = copy.remap[derived] as string;
    expect(fresh).toBe(`${derived}-copy`);
    expect(Object.keys(copy.remap)).toEqual([derived]);
    expect(at(copy.block, 'blocks', 0).id).toBe(fresh);
    expect(at(copy.block, 'blocks', 1).id).toBeUndefined();
    expect(at(copy.block, 'blocks', 2, 'on', 'click', 0).target).toBe(fresh);
    expect(untargeted).not.toBe(fresh);
    // The original is untouched and still targets its own block.
    expect(at(original, 'blocks', 2, 'on', 'click', 0).target).toBe(derived);

    const added = patch(spec, [{ op: 'add', path: '/blocks/-', value: copy.block }]);
    expect(added.ok).toBe(true);
    expect(brokenReferences(added.spec)).toEqual([]);
    expect(ids(added.spec).get('$.blocks[4].blocks[0]')).toBe(fresh);
    expect(ids(added.spec).get('$.blocks[3].blocks[0]')).toBe(derived);
    // An equal block passed by value resolves the same way.
    expect(copyWithFreshIds(spec, structuredClone(original)).remap).toEqual(copy.remap);
  });

  it('keeps a renamed id inside the 64-character limit', () => {
    const long = 'a'.repeat(64);
    const copy = copyWithFreshIds(nestedSpec(), { type: 'text', id: long, text: 'x' });
    const fresh = copy.remap[long] as string;
    expect(fresh.length).toBeLessThanOrEqual(64);
    expect(fresh.endsWith('-copy')).toBe(true);
  });

  it('reports a target left broken by a delete, at the target path', () => {
    const spec = nestedSpec();
    expect(brokenReferences(spec)).toEqual([]);
    const deleted = patch(spec, [{ op: 'remove', path: '/blocks/@snippet' }]);
    const broken = brokenReferences(deleted.spec);
    expect(broken).toHaveLength(1);
    expect(broken[0]?.path).toBe('$.blocks[2].on.click[0].target');
    expect(broken[0]?.message).toContain('"snippet"');
  });

  it('accepts a target that names a derived id', () => {
    const spec = nestedSpec();
    const derived = ids(spec).get('$.blocks[0].blocks[0]') as string;
    const pointed = patch(spec, [
      { op: 'replace', path: '/blocks/2/on/click/0/target', value: derived },
    ]);
    expect(brokenReferences(pointed.spec)).toEqual([]);
  });
});
