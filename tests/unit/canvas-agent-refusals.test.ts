/**
 * What a caller is told or given back where a request cannot be taken as it
 * is, where the layers sit at an edge, and what a large grant costs.
 */
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportDesign } from '../../src/canvas/agent/export-file.js';
import { run } from '../../src/cli.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, cardDesign, type Workspace, workspace } from './canvas-agent-fixture.js';

const counted = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../src/canvas/render/painted.js', async (actual) => {
  const real = await actual<typeof import('../../src/canvas/render/painted.js')>();
  return {
    ...real,
    overlap: (...boxes: Parameters<typeof real.overlap>) => {
      counted.calls += 1;
      return real.overlap(...boxes);
    },
  };
});

let ws: Workspace | undefined;
beforeEach(() => {
  ws = workspace();
});
afterEach(() => {
  vi.unstubAllEnvs();
  ws?.close();
});
const { preview, apply, variants } = cardCalls(() => ws as Workspace);

describe('a command that names no layer', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['delete without an id', { type: 'delete' }, '"id"'],
    ['set without an id', { type: 'set', props: { text: 'x' } }, '"id"'],
    ['set with a number', { type: 'set', id: 5, props: {} }, '"id"'],
    ['move without an id', { type: 'move', parent: 'board' }, '"id"'],
    ['move without a parent', { type: 'move', id: 'card' }, '"parent"'],
    ['duplicate without an id', { type: 'duplicate' }, '"id"'],
    ['duplicate into a number', { type: 'duplicate', id: 'card', parent: 3 }, '"parent"'],
    ['insert without a parent', { type: 'insert', nodes: [] }, '"parent"'],
    ['a token without a name', { type: 'setToken', token: null }, '"name"'],
  ])('is told which field: %s', async (_name, op, field) => {
    ws!.grant(['board'], { classes: ['content', 'geometry'] });
    const answer = await preview([op]);
    expect(answer.rejected).toMatchObject([{ reason: 'not-allowed' }]);
    expect(answer.rejected[0].message).toContain(field);
  });
});

describe('variants of a layer at an edge', () => {
  /** An artboard 1200 by 400 with the card alone, at this place. */
  function alone(x: number, y: number, width: number, height: number) {
    const base = cardDesign();
    const board = { ...base.nodes.board, width: 1200, height: 400, children: ['card'] };
    const card = { ...base.nodes.card, x, y, width, height };
    const all = { ...base.nodes, board, card } as Record<string, DesignNode>;
    const reached = ['board', 'chip'];
    for (const id of reached)
      reached.push(...((all[id] as { children?: string[] }).children ?? []));
    const nodes = Object.fromEntries(reached.map((id) => [id, all[id] as DesignNode]));
    ws?.close();
    ws = workspace({ ...base, nodes } as DesignDocument);
  }

  it.each([
    ['the right edge', 900, 60, 260, 220, 3],
    ['the bottom right corner', 900, 160, 260, 240, 3],
    ['the bottom edge, where only the left has room', 600, 160, 260, 240, 3],
    ['the bottom, where only the rows above have room', 40, 300, 1100, 100, 2],
    ['the right edge of a wider card', 860, 60, 300, 240, 2],
  ])('are placed in the free space, from %s', async (_name, x, y, width, height, count) => {
    alone(x, y, width, height);
    ws!.grant(['board'], { classes: ['content', 'geometry'] });
    const answer = await variants(Array.from({ length: count }, () => ({ edits: [] })));
    expect(answer).toMatchObject({ ok: true });
    expect(await apply(answer)).toMatchObject({ ok: true });
    const boxes = ['card', ...(answer.variants as string[])].map(
      (id) => ws!.read().nodes[id] as unknown as { x: number; y: number },
    );
    for (const [at, box] of boxes.entries()) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + width).toBeLessThanOrEqual(1200);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + height).toBeLessThanOrEqual(400);
      for (const other of boxes.slice(at + 1))
        expect(Math.abs(box.x - other.x) >= width || Math.abs(box.y - other.y) >= height).toBe(
          true,
        );
    }
  });

  it('say how many there is room for', async () => {
    alone(860, 60, 300, 240);
    ws!.grant(['board'], { classes: ['content', 'geometry'] });
    const answer = await variants([{}, {}, {}].map(() => ({ edits: [] })));
    expect(answer.message).toContain('room for at most 2 variants');
  });
});

describe('a grant of a whole artboard', () => {
  const covers = { reason: 'covers' };
  async function work(layers: number, everyLayer = false) {
    const shapes = Array.from(
      { length: layers },
      (_, at) =>
        ({
          id: `s${at}`,
          type: 'shape',
          shape: 'rectangle',
          x: (at % 50) * 12,
          y: Math.floor(at / 50) * 12,
          width: 20,
          height: 20,
          fills: [{ kind: 'solid', color: '#336699' }],
        }) as unknown as DesignNode,
    );
    const board = {
      id: 'board',
      type: 'artboard',
      x: 0,
      y: 0,
      width: 600,
      height: 600,
      children: shapes.map((shape) => shape.id),
      // Faint to begin with, so that restoring it makes every layer new paint.
      ...(everyLayer ? { opacity: 0.5 } : {}),
    } as unknown as DesignNode;
    // Outside the grant and below it, so that there is something to judge against.
    const back = { ...shapes[0], id: 'back', x: 0, y: 0, width: 600, height: 600 } as DesignNode;
    ws?.close();
    ws = workspace({
      format: 'akdesign',
      version: 1,
      id: 'design-many',
      name: 'Many',
      children: ['back', 'board'],
      nodes: Object.fromEntries([back, board, ...shapes].map((node) => [node.id, node])),
    });
    ws.grant(['board'], { classes: ['content', 'geometry', 'style'] });
    counted.calls = 0;
    const op = everyLayer
      ? { type: 'set', id: 'board', props: { opacity: 1 } }
      : { type: 'set', id: 's0', props: { x: 1 } };
    const answer = await preview([op]);
    if (everyLayer) expect(answer.rejected).toContainEqual(expect.objectContaining(covers));
    else expect(answer).toMatchObject({ ok: true });
    return counted.calls;
  }

  it.each([
    ['one layer changes', false],
    ['every layer is judged', true],
  ])('costs about as much for each layer however many there are: %s', async (_name, all) => {
    const few = await work(150, all);
    const many = await work(600, all);
    expect(few).toBeGreaterThan(0);
    expect(many).toBeLessThan(few * 6);
  });
});

describe('a flag that a verb does not read', () => {
  it.each([
    ['inspect', '--allow', 'geometry'],
    ['inspect', '--shared', 'chip'],
    ['inspect', '--once'],
    ['inspect', '--yes'],
    ['inspect', '--revision', 'r'],
    ['inspect', '--proposal', 'p'],
    ['inspect', '--dry-run'],
    ['audit', '--proposal', 'p'],
    ['audit', '--once'],
    ['grants', '--allow', 'geometry'],
    ['grants', '--once'],
    ['grants', '--dry-run'],
    ['revoke', '--grant', 'g', '--once'],
    ['apply', '--grant', 'g'],
    ['preview', '--ids', 'card'],
    ['preview', '--idempotency-key', 'k'],
  ])('exits 2: %s %s %s', async (verb, ...flags) => {
    vi.stubEnv('HOME', ws!.home);
    vi.stubEnv('USERPROFILE', ws!.home);
    let err = '';
    const code = await run(['canvas', verb, join(ws!.root, 'cards.akdesign'), ...flags], {
      stdout: () => {},
      stderr: (text) => {
        err += text;
      },
    });
    expect(code).toBe(2);
    const flag = verb === 'revoke' ? '--once' : (flags[0] as string);
    expect(err).toContain(`${flag} does nothing`);
  });
});

describe('an export into the root of a drive', () => {
  it('keeps the whole file name', async () => {
    const top = parse(ws!.root).root;
    const answer = await exportDesign(top, join(ws!.root, 'cards.akdesign'), {
      format: 'json',
      out: 'probe-of-a-name.json',
      dryRun: true,
    }).catch((error: Error) => error);
    // Only an administrator may write there; anyone else is refused by the same full name.
    // A read-only root, as on macOS, answers EROFS instead.
    if (answer instanceof Error)
      expect(answer.message).toMatch(/probe-of-a-name\.json \((EACCES|EROFS)\)/u);
    else expect(answer.out).toBe('probe-of-a-name.json');
  });
});
