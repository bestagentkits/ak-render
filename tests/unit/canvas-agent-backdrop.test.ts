/**
 * Ordinary edits on a backdrop that is already mostly covered: one change may
 * take at most half of what still showed of it, so they pass, and a change that
 * takes all of it does not.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { bounded } from '../../src/canvas/agent/answers.js';
import { CANVAS_AGENT_LIMITS } from '../../src/canvas/agent/limits.js';
import type { Command } from '../../src/design/commands/types.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());
const { preview, apply, reasons } = cardCalls(() => ws as Workspace);

type More = Record<string, unknown>;
const locks = { content: true, style: true, geometry: true };
const solid = (color: string) => [{ kind: 'solid' as const, color }];
const set = (id: string, props: More): Command => ({ type: 'set', id, props });
const shape = (id: string, x: number, y: number, width: number, height: number, more: More = {}) =>
  ({
    id,
    type: 'shape',
    shape: 'rectangle',
    x,
    y,
    width,
    height,
    fills: solid('#336699'),
    ...more,
  }) as unknown as DesignNode;
const title = (x: number, y: number, width: number) =>
  ({
    id: 'title',
    type: 'text',
    text: 'Results',
    textStyle: { fontSize: 56 },
    x,
    y,
    width,
    height: 96,
  }) as unknown as DesignNode;
const group = (id: string, children: DesignNode[]) =>
  ({
    id,
    type: 'group',
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    children: children.map((node) => node.id),
  }) as unknown as DesignNode;

/** A board of 1920 by 1080 with these layers, back to front. */
function use(top: DesignNode[], held: DesignNode[] = []) {
  const board = {
    id: 'board',
    type: 'artboard',
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    fills: solid('#ffffff'),
    children: top.map((node) => node.id),
  } as unknown as DesignNode;
  ws?.close();
  ws = workspace({
    format: 'akdesign',
    version: 1,
    id: 'design-backdrop',
    name: 'Backdrop',
    children: ['board'],
    nodes: Object.fromEntries([board, ...top, ...held].map((node) => [node.id, node])),
  } as unknown as DesignDocument);
}

const background = () => shape('bg', 0, 0, 1920, 1080, { fills: solid('#eeeeee'), locks });
const retitle = set('title', { text: 'Quarterly results and outlook' });
const shadows = [{ x: 0, y: 8, blur: 24, color: '#00000026' }];

describe.each([
  ['alone', []],
  ['with the backdrop granted too', ['bg']],
])('a slide with one large panel on a locked background, %s', (_name, wider) => {
  it.each<[string, Command]>([
    ['retitling', retitle],
    ['growing the panel', set('panel', { width: 1736 })],
  ])('accepts %s', async (_what, op) => {
    use([background(), title(96, 80, 1200), shape('panel', 96, 240, 1728, 760)]);
    ws!.grant(['title', 'panel', ...wider]);
    expect(await preview([op])).toMatchObject({ ok: true });
  });
});

const slide = () => [
  title(120, 60, 1200),
  shape('card', 120, 200, 820, 760, { shadows }),
  shape('side', 980, 200, 820, 760),
];
const dashboard = () => [
  title(40, 40, 1400),
  shape('header', 1480, 40, 400, 120),
  shape('card', 40, 200, 900, 400, { shadows }),
  shape('side', 980, 200, 900, 400),
  shape('third', 40, 640, 900, 400),
  shape('fourth', 980, 640, 900, 400),
];

describe.each([
  ['a slide about two thirds covered', slide],
  ['a dashboard about four fifths covered', dashboard],
])('%s, on a locked background', (_name, layers) => {
  const edits: Array<[string, Command]> = [
    ['growing a card', set('side', { width: 908 })],
    ['retitling', retitle],
    ['nudging a shadowed card', set('card', { x: layers()[2]!.x! + 8 })],
    [
      'adding a small card on another',
      {
        type: 'insert',
        parent: 'content',
        nodes: [shape('small', 1100, 260, 160, 80, { fills: solid('#ffffff') })],
      },
    ],
  ];
  it.each(edits)('accepts %s, under a narrow grant and a wider one', async (_what, op) => {
    for (const grant of [['content'], ['content', 'bg']]) {
      const held = layers();
      use([background(), group('content', held)], held);
      ws!.grant(grant);
      expect(await preview([op])).toMatchObject({ ok: true });
    }
  });
});

describe('a locked layer inside the grant', () => {
  it('is named when a change newly covers it, and not for lying on it', async () => {
    use([shape('photo', 100, 100, 400, 300, { locks }), shape('veil', 600, 100, 400, 300)]);
    ws!.grant(['photo', 'veil']);
    const covered = await preview([set('veil', { x: 100 })]);
    expect(covered).toMatchObject({ ok: true, hidden: ['photo'] });

    use([background(), title(96, 80, 1200)]);
    ws!.grant(['title', 'bg']);
    const retitled = await preview([retitle]);
    expect(retitled).toMatchObject({ ok: true });
    expect(retitled.hidden).toBeUndefined();
  });
});

describe('every locked layer of the grant that a change covers', () => {
  const photo = (id: string, x: number) => shape(id, x, 100, 200, 300, { locks });

  it('is named, in the preview and the answer of apply', async () => {
    const ids = ['p1', 'p2', 'p3'];
    use([photo('p1', 100), photo('p2', 350), photo('p3', 600), shape('veil', 900, 100, 700, 300)]);
    ws!.grant([...ids, 'veil']);
    const answer = await preview([set('veil', { x: 100 })]);
    expect(answer).toMatchObject({ ok: true, hidden: ids });
    expect(await apply(answer)).toMatchObject({ ok: true, hidden: ids });
  });

  it('is named when one of them lies inside a granted group', async () => {
    const logo = shape('logo', 100, 100, 200, 100, { locks });
    use([background(), group('content', [logo])], [logo]);
    ws!.grant(['content', 'bg']);
    const answer = await preview([
      { type: 'insert', parent: 'content', nodes: [shape('new', 100, 100, 300, 200)] },
    ]);
    expect(answer).toMatchObject({ ok: true, hidden: ['bg', 'logo'] });
  });
});

describe('a change that covers layers outside the grant', () => {
  const grown = () => preview([set('veil', { x: 100, width: 700 })]);
  const layers = (more: More) => [
    shape('photo', 100, 100, 200, 300, more),
    shape('chart', 350, 100, 200, 300),
    shape('veil', 900, 100, 200, 300),
  ];

  it('is told the grant command that holds them too', async () => {
    use(layers({ locks }));
    ws!.grant(['veil']);
    const answer = await grown();
    expect(reasons(answer).join()).toContain(':covers');
    expect(answer.message).toContain(
      'ak-render canvas grant <file> --ids chart,photo,veil --allow content,geometry,style',
    );
    expect(answer.message).toContain('lock still protects');
    expect(answer.message).not.toContain('to the grant');

    const grantId = ws!.grant(['veil', 'chart', 'photo']);
    expect(await preview([set('veil', { x: 100, width: 700 })], { grantId })).toMatchObject({
      ok: true,
    });
  });

  it('hears nothing of a lock where none is on them', async () => {
    use(layers({}));
    ws!.grant(['veil']);
    const answer = await grown();
    expect(answer.message).toContain('--ids chart,photo,veil');
    expect(answer.message).not.toContain('lock');
  });
});

describe('two halves over a locked photo', () => {
  it('are still refused', async () => {
    use([
      shape('photo', 100, 100, 400, 300, { locks }),
      shape('left', 600, 100, 200, 300),
      shape('right', 900, 100, 200, 300),
    ]);
    ws!.grant(['left', 'right']);
    const answer = await preview([set('left', { x: 100 }), set('right', { x: 300 })]);
    expect(reasons(answer).join()).toContain(':covers');
    expect(answer.message).toContain('--ids left,photo,right');
  });
});

describe('a change that covers more layers than one grant command can name', () => {
  /** `count` small tiles, and a veil beside them. */
  const tiles = (count: number, name = (at: number) => `tile-${at}`) => [
    ...Array.from({ length: count }, (_, at) =>
      shape(name(at), (at % 100) * 16, 100 + Math.floor(at / 100) * 16, 10, 10),
    ),
    shape('veil', 1700, 1000, 100, 60),
  ];
  const veilOverAll = set('veil', { x: 0, y: 90, width: 1700, height: 700 });

  /** The grant the message prints, made as `canvas grant` would make it. */
  function asPrinted(message: string) {
    const words = message.split('ask the person to run: ')[1]?.split(' and use the id')[0];
    if (!words?.startsWith('ak-render canvas grant <file> ')) return undefined;
    const parts = words.split(' ');
    const valuesOf = (name: string) =>
      parts.includes(name) ? (parts[parts.indexOf(name) + 1] as string).split(',') : [];
    return ws!.grant(valuesOf('--ids'), {
      classes: valuesOf('--allow'),
      sharedDefinitions: valuesOf('--shared'),
      once: parts.includes('--once'),
    });
  }

  async function refused(layers: DesignNode[]) {
    use(layers);
    ws!.grant(['veil']);
    const answer = await preview([veilOverAll]);
    expect(answer).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(Buffer.byteLength(JSON.stringify(answer))).toBeLessThanOrEqual(
      CANVAS_AGENT_LIMITS.replyBytes,
    );
    return answer;
  }

  it('prints the command while the grant still takes it', async () => {
    const answer = await refused(tiles(199));
    expect(asPrinted(answer.message)).toBeDefined();
  });

  it.each([200, 2500])(
    'gives the count and a few names instead, with %i layers covered',
    async (count) => {
      const answer = await refused(tiles(count));
      expect(() => asPrinted(answer.message)).not.toThrow();
      expect(answer.message).not.toContain('--ids');
      expect(answer.message).toContain(`${count} layers`);
      expect(answer.message).toContain('tile-0, ');
      expect(answer.message).toContain('clear of');
      expect(answer.message).toContain('frame or group');
      expect(Buffer.byteLength(answer.message)).toBeLessThan(2048);
    },
    60_000,
  );

  it('prints no command that would be very long', async () => {
    const answer = await refused(tiles(150, (at) => `tile-${'x'.repeat(50)}-${at}`));
    expect(answer.message).not.toContain('--ids');
    expect(answer.message).toContain('150 layers');
    expect(Buffer.byteLength(answer.message)).toBeLessThan(2048);
  });
});

describe('a covered component definition', () => {
  it('is named to --shared in the printed command', async () => {
    const label = shape('chip-label', 0, 0, 100, 50);
    const chip = {
      id: 'chip',
      type: 'component',
      x: 300,
      y: 300,
      width: 200,
      height: 100,
      fills: solid('#336699'),
      children: ['chip-label'],
    } as unknown as DesignNode;
    use([chip, shape('veil', 900, 100, 400, 300)], [label]);
    ws!.grant(['veil']);
    const answer = await preview([set('veil', { x: 250, y: 250 })]);
    expect(answer.message).toContain(
      'ak-render canvas grant <file> --ids veil --allow content,geometry,style --shared chip and use',
    );
    const grantId = ws!.grant(['veil'], { sharedDefinitions: ['chip'] });
    expect(await preview([set('veil', { x: 250, y: 250 })], { grantId })).toMatchObject({
      ok: true,
    });
  });
});

describe('any refusal', () => {
  it('is cut to fit a reply', () => {
    const huge = 'é"'.repeat(40_000);
    const cut = bounded({
      ok: false,
      code: 'DOC_FORBIDDEN',
      message: huge,
      next: { action: 'inspect', file: huge },
      rejected: Array.from({ length: 2000 }, (_, at) => ({ objectId: `l${at}`, message: huge })),
    });
    expect(cut).toMatchObject({ ok: false, code: 'DOC_FORBIDDEN' });
    expect(Buffer.byteLength(JSON.stringify(cut))).toBeLessThanOrEqual(
      CANVAS_AGENT_LIMITS.replyBytes,
    );
  });
});
