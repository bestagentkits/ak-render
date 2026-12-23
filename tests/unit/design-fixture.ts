import { createHash } from 'node:crypto';
import { type DesignDocument, type DesignNode, parseDesign } from '../../src/design/index.js';

/** A 1x1 PNG, so asset digests and signatures are real. */
export const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const bytes = Buffer.from(PNG, 'base64');
export const asset = {
  mime: 'image/png',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
  data: PNG,
};

const box = (x: number, y: number, width = 100, height = 40) => ({ x, y, width, height });

/** A nested card with Vietnamese text, a path, a reused instance and a locked widget. */
export function card(): DesignDocument {
  const nodes: DesignNode[] = [
    {
      id: 'board',
      type: 'artboard',
      ...box(-200, 50, 400, 300),
      children: ['panel', 'use', 'chart'],
    },
    { id: 'panel', type: 'frame', ...box(16, 16, 360, 160), children: ['title', 'mark', 'photo'] },
    {
      id: 'title',
      type: 'text',
      ...box(0, 0, 320, 48),
      text: 'Thẻ giới thiệu: đường nghiêng, chữ Việt (ỹ ợ ặ) 👋',
      textStyle: { fontFamily: { token: 'body' }, fontSize: 18, color: { token: 'ink' } },
      runs: [{ start: 0, end: 3, textStyle: { fontWeight: 700 } }],
      links: [{ on: 'click', to: 'board2' }],
    },
    {
      id: 'mark',
      type: 'path',
      ...box(0, 60, 24, 24),
      fills: [{ kind: 'solid', color: { token: 'accent' } }],
      subpaths: [
        {
          closed: true,
          points: [
            { x: 0, y: 24 },
            { x: 12, y: 0, out: { x: 18, y: 6 } },
            { x: 24, y: 24 },
          ],
        },
      ],
    },
    { id: 'photo', type: 'image', ...box(40, 60, 64, 64), asset: 'img' },
    { id: 'badge', type: 'component', ...box(500, 50, 80, 28), children: ['label'] },
    { id: 'label', type: 'text', ...box(0, 0, 80, 20), text: 'Mới' },
    { id: 'use', type: 'instance', ...box(280, 250, 80, 28), component: 'badge' },
    {
      id: 'chart',
      type: 'widget',
      ...box(16, 200, 200, 80),
      locks: { content: true, geometry: true },
      ref: { kind: 'page-spec', document: 'report.yaml', block: 'revenue-chart' },
    },
    { id: 'board2', type: 'artboard', ...box(700, 50, 400, 300), children: ['back'] },
    {
      id: 'back',
      type: 'shape',
      ...box(0, 0),
      shape: 'rectangle',
      links: [{ on: 'click', to: 'board' }],
    },
  ];
  const doc: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'doc-card',
    children: ['board', 'badge', 'board2'],
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    tokens: {
      brand: { type: 'color', value: '#0a58ca' },
      accent: { type: 'color', value: { token: 'brand' } },
      ink: { type: 'color', value: '#111111' },
      body: { type: 'font', value: 'Inter' },
    },
    assets: { img: asset },
  };
  const parsed = parseDesign(JSON.stringify(doc));
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
  return parsed.document;
}
