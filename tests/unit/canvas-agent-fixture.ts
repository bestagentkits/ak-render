/** A card with a locked layer, a shared component and unrelated layers around it. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGrant } from '../../src/canvas/agent/grants.js';
import { type CanvasService, createCanvasService } from '../../src/canvas/agent/service.js';
import { createAgentState } from '../../src/canvas/agent/state.js';
import { parseDesign } from '../../src/design/parse.js';
import { designHash, serializeDesign } from '../../src/design/serialize.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const solid = (color: string | { token: string }) => [{ kind: 'solid' as const, color }];
const words = (
  id: string,
  text: string,
  at: ReturnType<typeof box>,
  extra: Record<string, unknown> = {},
): DesignNode => ({
  id,
  type: 'text',
  text,
  textStyle: { fontSize: 16, color: { token: 'ink' } },
  ...at,
  ...extra,
});

export function cardDesign(): DesignDocument {
  const nodes: DesignNode[] = [
    {
      id: 'board',
      type: 'artboard',
      ...box(0, 0, 1600, 900),
      fills: solid({ token: 'surface' }),
      children: ['card', 'note', 'other-chip', 'stack'],
    },
    {
      id: 'card',
      type: 'frame',
      name: 'Card',
      ...box(40, 40, 280, 220),
      fills: solid({ token: 'surface' }),
      children: ['title', 'body', 'rule', 'badge'],
    },
    words('title', 'Spring sale', box(16, 16, 240, 32)),
    words('body', 'Everything for the garden', box(16, 56, 240, 48)),
    {
      id: 'rule',
      type: 'shape',
      shape: 'rectangle',
      ...box(16, 120, 240, 4),
      fills: solid({ token: 'brand' }),
      locks: { geometry: true },
    },
    { id: 'badge', type: 'instance', component: 'chip', ...box(16, 150, 120, 32) },
    words('note', 'Prices include tax', box(40, 400, 240, 24)),
    { id: 'other-chip', type: 'instance', component: 'chip', ...box(40, 460, 120, 32) },
    {
      id: 'stack',
      type: 'frame',
      ...box(400, 40, 240, 200),
      layout: { mode: 'column', gap: 8 },
      children: ['heading', 'caption'],
    },
    words('heading', 'Heading', box(0, 0, 240, 32)),
    words('caption', 'Caption', box(0, 40, 240, 24)),
    {
      id: 'chip',
      type: 'component',
      ...box(1700, 0, 120, 32),
      fills: solid({ token: 'brand' }),
      children: ['chip-label'],
    },
    words('chip-label', 'New', box(8, 4, 100, 24), {
      textStyle: { fontSize: 16, color: { token: 'surface' } },
    }),
  ];
  return {
    format: 'akdesign',
    version: 1,
    id: 'design-cards',
    name: 'Cards',
    children: ['board', 'chip'],
    nodes: Object.fromEntries(nodes.map((node) => [node.id, node])),
    tokens: {
      brand: { type: 'color', value: '#1d4ed8' },
      surface: { type: 'color', value: '#ffffff' },
      ink: { type: 'color', value: '#111827' },
    },
  };
}

export interface Workspace {
  root: string;
  home: string;
  service: CanvasService;
  run: CanvasService['run'];
  read: (name?: string) => DesignDocument;
  text: (name?: string) => string;
  write: (document: DesignDocument, name?: string) => void;
  revision: (name?: string) => string;
  grant: (
    objectIds: string[],
    more?: { classes?: string[]; sharedDefinitions?: string[]; once?: boolean },
  ) => string;
  close: () => void;
}

export function workspace(document: DesignDocument = cardDesign()): Workspace {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'ak-canvas-agent-')));
  const root = join(base, 'designs');
  const home = join(base, 'home');
  mkdirSync(root);
  mkdirSync(home);
  const text = (name = 'cards.akdesign') => readFileSync(join(root, name), 'utf8');
  const write = (next: DesignDocument, name = 'cards.akdesign') =>
    writeFileSync(join(root, name), serializeDesign(next));
  const read = (name?: string) => {
    const parsed = parseDesign(text(name));
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
    return parsed.document;
  };
  write(document);
  read();
  const service = createCanvasService({ root, home });
  return {
    root,
    home,
    service,
    run: (args) => service.run(args),
    read,
    text,
    write,
    revision: (name) => designHash(read(name)),
    grant: (objectIds, more = {}) =>
      createGrant(createAgentState(home), {
        file: join(root, 'cards.akdesign'),
        document: read(),
        objectIds,
        classes: more.classes ?? [],
        sharedDefinitions: more.sharedDefinitions ?? [],
        once: more.once ?? false,
      }).id,
    close: () => rmSync(base, { recursive: true, force: true }),
  };
}

export type Answer = Record<string, any>;

/** The calls the tests make on the card design, against whatever workspace `get` gives. */
export function cardCalls(get: () => Workspace) {
  const file = 'cards.akdesign';
  const preview = (ops: unknown[], more: Record<string, unknown> = {}): Promise<Answer> =>
    get().run({ action: 'preview', file, baseRevision: get().revision(), ops, ...more });
  const apply = (answer: Answer): Promise<Answer> =>
    get().run({
      action: 'apply',
      file,
      proposalId: answer.proposalId,
      baseRevision: answer.baseRevision,
      confirm: true,
    });
  const variants = (list: unknown, objectId = 'card'): Promise<Answer> =>
    get().run({
      action: 'variants',
      file,
      objectId,
      baseRevision: get().revision(),
      variants: list,
    });
  const reasons = (answer: Answer) =>
    ((answer.rejected ?? []) as Array<{ reason: string; objectId?: string }>).map(
      (entry) => `${entry.objectId}:${entry.reason}`,
    );
  return { preview, apply, variants, reasons };
}
