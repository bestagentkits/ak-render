/** A design with every kind of thing a pinned frame has to carry, and a page folder. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { run } from '../../src/cli.js';
import { type DesignDocument, serializeDesign } from '../../src/design/index.js';
import { parsed, text } from './canvas-export-fixtures.js';

/** A board with a component definition beside it, and a second board. */
export function full(headline = 'Quarterly plan', size = { width: 320, height: 200 }) {
  const layers = [
    text('headline', headline, { name: 'SECRET-LAYER-NAME', x: 16, y: 12, width: 280 }),
    {
      id: 'more',
      type: 'text',
      x: 16,
      y: 150,
      width: 200,
      height: 30,
      text: 'Read the report',
      runs: [{ start: 0, end: 15, textStyle: {}, href: 'https://example.com/report' }],
    },
    { id: 'dot-1', type: 'instance', x: 16, y: 60, width: 40, height: 40, component: 'dot' },
    {
      id: 'numbers',
      type: 'widget',
      x: 80,
      y: 60,
      width: 180,
      height: 70,
      ref: { kind: 'page-spec', document: 'plan', block: 'revenue' },
    },
  ];
  const nodes = [
    { id: 'board', type: 'artboard', x: 0, y: 0, ...size, children: layers.map((l) => l.id) },
    ...layers,
    { id: 'dot', type: 'component', x: 500, y: 0, width: 40, height: 40, children: ['dot-shape'] },
    {
      id: 'dot-shape',
      type: 'shape',
      shape: 'ellipse',
      x: 0,
      y: 0,
      width: 40,
      height: 40,
      fills: [{ kind: 'solid', color: '#f97316' }],
    },
    { id: 'other', type: 'artboard', x: 900, y: 0, width: 100, height: 100, children: [] },
  ];
  return parsed(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'made-for-a-test',
      name: 'Test',
      children: ['board', 'dot', 'other'],
      nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    }),
  );
}

export const designText = (doc: DesignDocument = full()) => serializeDesign(doc);

export const PAGE = `version: 1
meta:
  title: Host page
blocks:
  # this comment must survive
  - type: section
    id: revenue
    title: Revenue
    blocks:
      - type: text
        text: Up.
`;

export function folder() {
  const root = mkdtempSync(join(tmpdir(), 'ak-bridge-'));
  const at = (name: string) => join(root, name);
  return {
    root,
    at,
    write(name: string, value: string) {
      mkdirSync(dirname(at(name)), { recursive: true });
      writeFileSync(at(name), value);
    },
    read: (name: string) => readFileSync(at(name), 'utf8'),
    cli(...args: string[]) {
      let out = '';
      let err = '';
      const code = run(args, {
        stdout: (t: string) => {
          out += t;
        },
        stderr: (t: string) => {
          err += t;
        },
      } as never) as number;
      return { code, out, err };
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

export type Folder = ReturnType<typeof folder>;
