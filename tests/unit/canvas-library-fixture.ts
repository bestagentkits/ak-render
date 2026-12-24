import {
  type Library,
  type PackOptions,
  type Plan,
  type PlanOptions,
  packLibrary,
  parseLibrary,
  planLibrary,
} from '../../src/canvas/library/index.js';
import { applyCommands } from '../../src/design/commands/apply.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode, InstanceNode } from '../../src/design/index.js';
import { parseDesign, serializeDesign } from '../../src/design/index.js';

export const box = (x = 0, y = 0, width = 100, height = 40) => ({ x, y, width, height });

export function design(nodes: DesignNode[], children: string[], extra = {}): DesignDocument {
  const parsed = parseDesign(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'doc',
      children,
      nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
      ...extra,
    }),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return parsed.document;
}

/** A button, a card that holds one, and a badge nothing else needs. */
export function source(): DesignDocument {
  return design(
    [
      {
        id: 'button',
        type: 'component',
        ...box(),
        children: ['bg', 'label'],
      },
      {
        id: 'bg',
        type: 'shape',
        ...box(),
        shape: 'rectangle',
        fills: [{ kind: 'solid', color: { token: 'brand' } }],
      },
      { id: 'label', type: 'text', ...box(), text: 'Mua ngay' },
      { id: 'card', type: 'component', ...box(0, 100, 200, 120), children: ['title', 'cta'] },
      { id: 'title', type: 'text', ...box(), text: 'Gói cơ bản' },
      { id: 'cta', type: 'instance', ...box(0, 60), component: 'button' },
      { id: 'tag', type: 'component', ...box(0, 300, 60, 20), children: ['dot'] },
      { id: 'dot', type: 'shape', ...box(0, 0, 8, 8), shape: 'ellipse' },
    ],
    ['button', 'card', 'tag'],
    { tokens: { brand: { type: 'color', value: '#0a58ca' } } },
  );
}

export const OPTIONS: PackOptions = {
  id: 'ui',
  release: 1,
  name: 'Bộ giao diện',
  license: { spdx: 'MIT', holder: 'Example' },
};

export function library(
  doc: DesignDocument = source(),
  options: Partial<PackOptions> = {},
): Library {
  const packed = packLibrary(doc, { ...OPTIONS, ...options });
  if (!packed.ok) throw new Error(packed.message);
  const parsed = parseLibrary(JSON.stringify(packed.file));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.library;
}

export function run(
  doc: DesignDocument,
  commands: readonly Command[],
  options: Parameters<typeof applyCommands>[2] = {},
): DesignDocument {
  const result = applyCommands(doc, commands, options);
  if (!result.ok) throw new Error(`${result.message} ${JSON.stringify(result.diagnostics)}`);
  return result.document;
}

export function take(doc: DesignDocument, from: Library, options: PlanOptions = {}): Plan {
  const plan = planLibrary(doc, from, options);
  if (plan.blocked) throw new Error(plan.blocked.message);
  return plan;
}

export const taken = (doc: DesignDocument, from: Library, options?: PlanOptions): DesignDocument =>
  take(doc, from, options).document as DesignDocument;

export const reopen = (doc: DesignDocument): DesignDocument => {
  const parsed = parseDesign(serializeDesign(doc));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return parsed.document;
};

export const instance = (id: string, component: string, extra: object = {}): InstanceNode =>
  ({ id, type: 'instance', ...box(0, 0, 200, 120), component, ...extra }) as InstanceNode;

/** An empty page taking the library, with a card and a button on it. */
export function page(from: Library = library()): DesignDocument {
  const empty = design(
    [{ id: 'board', type: 'artboard', ...box(0, 0, 800, 600), children: [] }],
    ['board'],
  );
  return run(taken(empty, from), [
    {
      type: 'insert',
      parent: 'board',
      nodes: [
        instance('hero', 'ui:card', {
          overrides: { 'ui:title': { text: 'Gói gia đình' } },
          nested: [{ at: 'ui:cta/ui:label', override: { text: 'Đăng ký' } }],
        }),
      ],
    },
    { type: 'insert', parent: 'board', nodes: [instance('buy', 'ui:button')] },
    { type: 'insert', parent: 'board', nodes: [instance('flag', 'ui:tag')] },
  ]);
}
