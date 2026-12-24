import { describe, expect, it } from 'vitest';
import {
  applyProjection,
  compile,
  copyWithFreshIds,
  type JsonValue,
  type ProjectedBlock,
  patch,
  projectSpec,
  proseValue,
  sameProse,
  spansOf,
} from '../../src/index.js';
import { reportSpec } from './document-fixtures.js';

type Block = Record<string, JsonValue>;

function blocksOf(spec: JsonValue): Block[] {
  return (spec as { blocks: Block[] }).blocks;
}

function project(spec: JsonValue = reportSpec()) {
  const projection = projectSpec(spec);
  if (!projection.ok) throw new Error(JSON.stringify(projection.diagnostics));
  return projection;
}

function find(blocks: ProjectedBlock[], id: string): ProjectedBlock {
  for (const block of blocks) {
    if (block.id === id) return block;
    const inner = block.children === undefined ? undefined : findOrNull(block.children, id);
    if (inner !== undefined) return inner;
  }
  throw new Error(`no ${id}`);
}

function findOrNull(blocks: ProjectedBlock[], id: string): ProjectedBlock | undefined {
  try {
    return find(blocks, id);
  } catch {
    return undefined;
  }
}

describe('inline spans', () => {
  it('reads a legacy string exactly where the renderer finds its pairs', () => {
    expect(spansOf('Doanh thu tăng **12%** nhờ `edge`.')).toEqual([
      { text: 'Doanh thu tăng ' },
      { text: '12%', marks: ['strong'] },
      { text: ' nhờ ' },
      { text: 'edge', marks: ['code'] },
      { text: '.' },
    ]);
    expect(spansOf('**`edge` mới**')).toEqual([
      { text: 'edge', marks: ['strong', 'code'] },
      { text: ' mới', marks: ['strong'] },
    ]);
    // Arithmetic and unpaired markers stay literal, as they render.
    expect(spansOf('2 ** 8 ** 2 and `a ** b`')).toEqual([
      { text: '2 ** 8 ** 2 and ' },
      { text: 'a ** b', marks: ['code'] },
    ]);
  });

  it('keeps the original value when an edit reads the same, and writes the smallest form otherwise', () => {
    const original = 'Tăng **12%**';
    expect(proseValue(spansOf(original), original)).toBe(original);
    expect(proseValue([{ text: 'Chữ thường' }])).toBe('Chữ thường');
    // Text that would read as markup in a string must stay spans.
    expect(proseValue([{ text: 'a **b** c' }])).toEqual([{ text: 'a **b** c' }]);
    expect(proseValue([{ text: 'x', marks: ['code', 'strong', 'code'] }])).toEqual([
      { text: 'x', marks: ['strong', 'code'] },
    ]);
    expect(sameProse('a', [{ text: 'a' }])).toBe(true);
  });
});

describe('editor projection', () => {
  it('materializes every id and locks what the editor does not understand', () => {
    const projection = project();
    const blocks = projection.blocks;
    expect(blocks.map((block) => block.kind)).toEqual([
      'hero',
      'section',
      'code',
      'locked',
      'locked',
      'table',
      'quote',
      'callout',
      'divider',
      'locked',
    ]);
    expect(blocks[1]?.children?.map((block) => block.kind)).toEqual([
      'paragraph',
      'list',
      'locked',
      'checklist',
    ]);
    expect(blocks.every((block) => /^[a-z0-9-]+$/u.test(block.id))).toBe(true);
    expect(blocks[3]).toEqual({ id: blocks[3]?.id, type: 'chart', kind: 'locked', fields: {} });
    // Materialized ids do not change the compiled page.
    expect(compile(projection.spec).html).toBe(compile(reportSpec()).html);
  });

  it('writes an unedited projection back unchanged, byte for byte when compiled', () => {
    const projection = project();
    const written = applyProjection(projection.spec, projection.blocks);
    expect(written.ok).toBe(true);
    expect(written.spec).toEqual(projection.spec);
    expect(written.hash).toBe(projection.hash);
    expect(compile(written.spec).html).toBe(compile(reportSpec()).html);
  });

  it('changes only the edited field and keeps fields the editor never sees', () => {
    const projection = project();
    const hero = projection.blocks[0] as ProjectedBlock;
    hero.fields.description = [
      { text: 'Doanh thu tăng ' },
      { text: '15%', marks: ['strong'] },
      { text: ' nhờ ' },
      { text: 'edge', marks: ['code'] },
      { text: '.' },
    ];
    const written = applyProjection(projection.spec, projection.blocks);
    expect(written.ok).toBe(true);
    const before = blocksOf(projection.spec);
    const after = blocksOf(written.spec);
    expect(after[0]?.description).toEqual(hero.fields.description);
    expect(after[0]?.title).toBe(before[0]?.title);
    // Every other block, including the locked chart and tabs, is the same.
    expect(after.slice(1)).toEqual(before.slice(1));
  });

  it('inserts, duplicates, moves and deletes blocks across nested slots', () => {
    const projection = project();
    const section = projection.blocks[1] as ProjectedBlock;
    const children = section.children as ProjectedBlock[];
    const tabs = projection.blocks[4] as ProjectedBlock;
    // Insert a new paragraph at the top of the section.
    children.unshift({ id: 'ghi-chu', type: 'text', kind: 'paragraph', fields: { text: 'Mới' } });
    // Move the checklist out of the section to the end of the page.
    const checklist = children.pop() as ProjectedBlock;
    // Delete the divider; move the tabs widget into the section.
    const top = projection.blocks.filter((block) => block.kind !== 'divider' && block !== tabs);
    children.push(tabs);
    top.push(checklist);
    const written = applyProjection(projection.spec, top);
    expect(written.ok).toBe(true);
    const after = blocksOf(written.spec);
    const inner = after[1]?.blocks as Block[];
    expect(inner[0]).toEqual({ id: 'ghi-chu', type: 'text', text: 'Mới' });
    // The moved tabs subtree, with its nested blocks and item ids, is intact.
    const originalTabs = blocksOf(projection.spec).find((block) => block.type === 'tabs');
    expect(inner.at(-1)).toEqual(originalTabs);
    expect(after.at(-1)?.type).toBe('checklist');
    expect(after.some((block) => block.type === 'divider')).toBe(false);
    // Every block kept its id: nothing renumbered.
    const ids = (spec: JsonValue): string[] =>
      JSON.stringify(spec)
        .match(/"id":"[^"]+"/gu)
        ?.sort() ?? [];
    const divider = projection.blocks.find((block) => block.kind === 'divider')?.id;
    const expected = [...ids(projection.spec), '"id":"ghi-chu"'].filter(
      (id) => id !== `"id":"${divider}"`,
    );
    expect(ids(written.spec)).toEqual(expected.sort());

    // Duplicate a locked widget: copy it in the spec with fresh ids, then re-project.
    const copy = copyWithFreshIds(written.spec, originalTabs as JsonValue);
    const duplicated = patch(written.spec, [{ op: 'add', path: '/blocks/-', value: copy.block }]);
    expect(duplicated.ok).toBe(true);
    const reprojected = project(duplicated.spec);
    expect(reprojected.blocks.at(-1)?.kind).toBe('locked');
    expect(reprojected.blocks.at(-1)?.id).toBe(`${originalTabs?.id}-copy`);
    expect(compile(duplicated.spec).html).toBe(compile(duplicated.spec).html);
  });

  it('refuses a delete that leaves a control pointing at nothing', () => {
    const projection = project();
    const withoutCode = projection.blocks.filter((block) => block.id !== 'snippet');
    const written = applyProjection(projection.spec, withoutCode);
    expect(written.ok).toBe(false);
    expect(written.spec).toEqual(projection.spec);
    expect(written.diagnostics.map((diagnostic) => diagnostic.path)).toContain(
      '$.blocks[8].on.click[0].target',
    );
  });

  it('refuses unknown locked blocks, duplicate ids and invalid fields with paths', () => {
    const projection = project();
    const fake: ProjectedBlock = { id: 'khong-co', type: 'chart', kind: 'locked', fields: {} };
    const unknown = applyProjection(projection.spec, [...projection.blocks, fake]);
    expect(unknown.ok).toBe(false);
    expect(unknown.diagnostics[0]?.path).toBe('$.blocks[10].id');
    // An editor words this one itself, so it carries a reason and not only English.
    expect(unknown.diagnostics[0]?.details).toEqual({ reason: 'missing-block' });
    const lostSource = applyProjection(projection.spec, [
      ...projection.blocks,
      { ...fake, source: 'gone' },
    ]);
    expect(lostSource.diagnostics[0]?.details).toEqual({ reason: 'missing-block' });

    const twice = applyProjection(projection.spec, [
      ...projection.blocks,
      projection.blocks[2] as ProjectedBlock,
    ]);
    expect(twice.diagnostics[0]?.path).toBe('$.blocks[10].id');

    const heading: ProjectedBlock = {
      id: 'qua-sau',
      type: 'heading',
      kind: 'heading',
      fields: { level: 9, text: 'Quá sâu' },
    };
    const invalid = applyProjection(projection.spec, [heading, ...projection.blocks]);
    expect(invalid.ok).toBe(false);
    expect(invalid.diagnostics.map((diagnostic) => diagnostic.path)).toContain('$.blocks[0].level');

    const raw: ProjectedBlock = {
      id: 'raw',
      type: 'text',
      kind: 'paragraph',
      fields: { text: [{ text: 'x', html: '<b>' } as unknown as JsonValue] },
    };
    const rawResult = applyProjection(projection.spec, [raw]);
    expect(rawResult.ok).toBe(false);

    const wrongKind: ProjectedBlock = { id: 'x', type: 'chart', kind: 'paragraph', fields: {} };
    expect(applyProjection(projection.spec, [wrongKind]).diagnostics[0]?.path).toBe(
      '$.blocks[0].type',
    );
  });

  it('changes a block type in place and keeps its id', () => {
    const projection = project();
    const children = (projection.blocks[1] as ProjectedBlock).children as ProjectedBlock[];
    const paragraph = children[0] as ProjectedBlock;
    children[0] = {
      id: paragraph.id,
      type: 'heading',
      kind: 'heading',
      fields: { level: 3, text: 'Đọc' },
    };
    const written = applyProjection(projection.spec, projection.blocks);
    expect(written.ok).toBe(true);
    expect((blocksOf(written.spec)[1] as Block).blocks).toContainEqual({
      id: paragraph.id,
      type: 'heading',
      level: 3,
      text: 'Đọc',
    });
  });

  it('projects a list item edit without dropping the legacy markup of other items', () => {
    const projection = project();
    const list = find(
      projection.blocks,
      ((projection.blocks[1] as ProjectedBlock).children as ProjectedBlock[])[1]?.id as string,
    );
    list.fields.items = [
      { text: [{ text: 'Một' }] },
      { text: [{ text: 'hai', marks: ['code'] }] },
      { text: 'Ba' },
    ];
    const written = applyProjection(projection.spec, projection.blocks);
    expect(written.ok).toBe(true);
    const items = (((blocksOf(written.spec)[1] as Block).blocks as Block[])[1] as Block).items;
    expect(items).toEqual([{ text: 'Một' }, { text: '`hai`' }, { text: 'Ba' }]);
  });
});
