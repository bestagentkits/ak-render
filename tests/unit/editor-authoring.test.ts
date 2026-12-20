import { describe, expect, it } from 'vitest';
import {
  AUTHORING_CATEGORIES,
  applyProjection,
  authoringCatalog,
  authoringOf,
  compile,
  editorManifest,
  inspectorTypes,
  type JsonValue,
  type ProjectedBlock,
  projectSpec,
  validate,
} from '../../src/index.js';
import { DEFAULT_REGISTRY } from '../../src/registry/registry.js';
import {
  copyBlockFresh,
  missingTargets,
  referencedFromOutside,
} from '../../src/spec/block-references.js';

type Block = Record<string, JsonValue>;

const DIRECT = ['heading', 'text', 'list', 'checklist', 'table', 'code', 'quote', 'callout'];
const INSPECTOR = ['kpi', 'stats', 'chart', 'timeline', 'image', 'video', 'audio', 'attachment'];
const OPAQUE = ['grid', 'tabs', 'diagram', 'scene3d'];

function spec(blocks: Block[], extra: Record<string, JsonValue> = {}): JsonValue {
  return { version: 1, meta: { title: 'Authoring', locale: 'en' }, ...extra, blocks };
}

describe('authoring metadata', () => {
  it('classifies every registered type, with no fallback', () => {
    const catalog = authoringCatalog(DEFAULT_REGISTRY);
    const types = DEFAULT_REGISTRY.definitions
      .map((definition) => definition.type)
      .filter((type) => type !== 'page');
    expect(catalog.map((entry) => entry.type)).toEqual(types);
    for (const entry of catalog) {
      expect(entry.source, entry.type).not.toBe('fallback');
      expect(['direct', 'inspector', 'opaque']).toContain(entry.editing);
      expect(AUTHORING_CATEGORIES).toContain(entry.category);
    }
  });

  it('edits prose directly, configures data and media in the inspector, locks the rest', () => {
    for (const type of DIRECT)
      expect(authoringOf(DEFAULT_REGISTRY, type).editing, type).toBe('direct');
    for (const type of INSPECTOR) {
      expect(authoringOf(DEFAULT_REGISTRY, type).editing, type).toBe('inspector');
    }
    for (const type of OPAQUE) {
      if (!DEFAULT_REGISTRY.byType.has(type)) continue;
      const entry = authoringOf(DEFAULT_REGISTRY, type);
      expect(entry.editing, type).toBe('opaque');
      expect(entry.insertable, type).toBe(false);
    }
  });

  it('inserts only defaults that validate on their own', () => {
    for (const entry of authoringCatalog(DEFAULT_REGISTRY)) {
      if (entry.defaults === undefined) continue;
      const result = validate(spec([{ type: entry.type, ...entry.defaults }]));
      const errors = result.diagnostics.filter((item) => item.severity === 'error');
      expect(errors, entry.type).toEqual([]);
    }
  });

  it('treats an unknown type as an opaque unit', () => {
    expect(authoringOf(DEFAULT_REGISTRY, 'not-a-block')).toMatchObject({
      editing: 'opaque',
      insertable: false,
      source: 'fallback',
    });
  });
});

describe('editor manifest', () => {
  const manifest = editorManifest(DEFAULT_REGISTRY);
  const entry = (type: string) => manifest.blocks.find((item) => item.type === type);

  it('lists direct and inspector types only, with controls from the prop schema', () => {
    expect(manifest.version).toBe(1);
    for (const item of manifest.blocks) expect(item.editing).not.toBe('opaque');
    expect(entry('grid')).toBeUndefined();
    const chart = entry('chart');
    expect(chart?.controls?.map((control) => control.name)).toEqual([
      'kind',
      'title',
      'description',
      'labels',
      'series',
    ]);
    expect(chart?.controls?.[0]).toMatchObject({ control: 'enum', required: true });
    // A union (inline series or a bound field) is not required as a whole.
    const series = chart?.controls?.find((control) => control.name === 'series');
    expect(series).toMatchObject({ control: 'rows' });
    expect(series?.required).toBeUndefined();
  });

  it('never offers identity, action or binding props as controls', () => {
    for (const item of manifest.blocks) {
      for (const control of item.controls ?? []) {
        expect(['id', 'on', 'bind'], `${item.type}.${control.name}`).not.toContain(control.name);
      }
    }
  });

  it('leaves media sources to the file picker, which embeds local files', () => {
    for (const type of ['image', 'video', 'audio', 'attachment']) {
      const media = entry(type);
      expect(media?.insertable, type).toBe(true);
      expect(
        media?.controls?.map((control) => control.name),
        type,
      ).not.toContain('src');
    }
    expect(entry('image')?.controls?.[0]).toMatchObject({ name: 'alt', required: true });
  });

  it('is embedded in editable pages only', () => {
    const plain = compile(spec([{ type: 'text', text: 'Hi' }])).html;
    const editable = compile(spec([{ type: 'text', text: 'Hi' }]), { editable: true }).html;
    expect(plain).not.toContain('ak-edit-registry');
    expect(editable).toContain('<script type="application/json" id="ak-edit-registry">');
  });
});

describe('widget projection', () => {
  const base = spec(
    [
      { type: 'text', id: 'intro', text: 'Intro' },
      { type: 'kpi', id: 'headline', items: [{ label: 'Revenue', value: '$1M' }] },
      {
        type: 'chart',
        id: 'bound',
        kind: 'line',
        dataRef: 'rows',
        x: { field: 'q' },
        y: { field: 'v' },
      },
      {
        type: 'section',
        id: 'details',
        title: 'Details',
        blocks: [
          {
            type: 'grid',
            id: 'layout',
            columns: 2,
            blocks: [
              { type: 'text', id: 'left', text: 'Left' },
              { type: 'text', id: 'right', text: 'Right' },
            ],
          },
        ],
      },
      {
        type: 'button',
        id: 'open',
        label: 'Open',
        on: { click: [{ action: 'expand', target: 'details' }] },
      },
    ],
    { datasets: { rows: [{ q: 'Q1', v: 1 }] } },
  );

  function projected() {
    const result = projectSpec(base, { inspector: inspectorTypes() });
    expect(result.ok).toBe(true);
    return result;
  }

  it('projects inspector blocks as widgets with all their props', () => {
    const { blocks } = projected();
    expect(blocks.find((block) => block.id === 'headline')).toMatchObject({
      kind: 'widget',
      type: 'kpi',
      fields: { items: [{ label: 'Revenue', value: '$1M' }] },
    });
    // Without the option, the same block stays locked as before.
    const plain = projectSpec(base);
    expect(plain.blocks.find((block) => block.id === 'headline')?.kind).toBe('locked');
  });

  it('keeps a bound chart binding when only the title changes', () => {
    const result = projected();
    const blocks = structuredClone(result.blocks) as ProjectedBlock[];
    const chart = blocks.find((block) => block.id === 'bound') as ProjectedBlock;
    chart.fields = { ...chart.fields, title: 'Trend' };
    const applied = applyProjection(result.spec, blocks);
    expect(applied.ok).toBe(true);
    expect((applied.spec as { blocks: Block[] }).blocks[2]).toEqual({
      type: 'chart',
      id: 'bound',
      kind: 'line',
      dataRef: 'rows',
      x: { field: 'q' },
      y: { field: 'v' },
      title: 'Trend',
    });
  });

  it('refuses invalid widget props and returns the base spec', () => {
    const result = projected();
    const blocks = structuredClone(result.blocks) as ProjectedBlock[];
    const kpi = blocks.find((block) => block.id === 'headline') as ProjectedBlock;
    kpi.fields = { items: [] };
    const applied = applyProjection(result.spec, blocks);
    expect(applied.ok).toBe(false);
    expect(applied.spec).toEqual(result.spec);
    expect(applied.diagnostics.some((item) => item.severity === 'error')).toBe(true);
  });

  it('copies a locked nested layout with fresh ids', () => {
    const result = projected();
    const blocks = structuredClone(result.blocks) as ProjectedBlock[];
    const section = blocks.find((block) => block.id === 'details') as ProjectedBlock;
    const children = section.children as ProjectedBlock[];
    children.push({ id: 'layout-2', type: 'grid', kind: 'locked', fields: {}, source: 'layout' });
    const applied = applyProjection(result.spec, blocks);
    expect(applied.ok).toBe(true);
    const copied = (applied.spec as { blocks: Block[] }).blocks[3]?.blocks as Block[];
    expect(copied.map((block) => block.id)).toEqual(['layout', 'layout-2']);
    expect(((copied[1]?.blocks ?? []) as Block[]).map((block) => block.id)).toEqual([
      'left-copy',
      'right-copy',
    ]);
  });
});

describe('reference guards', () => {
  const page = spec([
    {
      type: 'section',
      id: 'details',
      title: 'Details',
      blocks: [{ type: 'text', id: 'a', text: 'A' }],
    },
    {
      type: 'button',
      id: 'go',
      label: 'Go',
      on: { click: [{ action: 'expand', target: 'details' }] },
    },
  ]);
  const blocks = (page as { blocks: Block[] }).blocks;

  it('names the targets a removal would break', () => {
    expect(referencedFromOutside(page, blocks[0] as JsonValue)).toEqual(['details']);
    // A block that only references others can go.
    expect(referencedFromOutside(page, blocks[1] as JsonValue)).toEqual([]);
  });

  it('finds targets that name nothing', () => {
    expect(missingTargets(spec([blocks[1] as Block]))).toEqual([
      { target: 'details', path: '$.blocks[0].on.click[0].target' },
    ]);
    expect(missingTargets(page)).toEqual([]);
  });

  it('copies a subtree whose inner targets follow the copy', () => {
    const tree: JsonValue = {
      type: 'section',
      id: 's',
      title: 'S',
      blocks: [
        {
          type: 'section',
          id: 'inner',
          title: 'Inner',
          blocks: [{ type: 'text', id: 't', text: 'T' }],
        },
        {
          type: 'button',
          id: 'b',
          label: 'B',
          on: { click: [{ action: 'expand', target: 'inner' }] },
        },
      ],
    };
    const taken = new Set(['s', 'inner', 't', 'b']);
    const { block, remap } = copyBlockFresh(tree, 's-2', taken);
    expect(remap).toMatchObject({ s: 's-2' });
    const copy = block as Block;
    const [inner, button] = copy.blocks as Block[];
    expect(inner?.id).not.toBe('inner');
    const on = button?.on as { click: { target: string }[] } | undefined;
    expect(on?.click[0]?.target).toBe(inner?.id);
  });
});
