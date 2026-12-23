/**
 * The Studio's open, save and draft state machine under random interleavings:
 * edits, saves that succeed, fail or conflict, switching, reading the file
 * again, taking drafts back, undo, page reloads and slow storage. Whatever the
 * order, an edit the person did not undo or discard stays in the open design,
 * in the file or in a draft.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../src/canvas/studio/client/app.js';
import type { Files } from '../../src/canvas/studio/client/files.js';
import { parseDesign } from '../../src/design/parse.js';
import { designHash, serializeDesign } from '../../src/design/serialize.js';
import { createMemoryBackend, type LocalBackend } from '../../src/document/local-history.js';

const world = vi.hoisted(() => ({ backend: undefined as unknown }));
vi.mock('../../src/editor/runtime/idb-backend.js', () => ({
  openIndexedDbBackend: async () => ({ backend: world.backend }),
}));

const NAMES = ['one.akdesign', 'two.akdesign'];
const LAYERS = 120;

function random(seed: number) {
  let state = seed;
  return (n: number) => {
    state = (state * 48271) % 2147483647;
    return state % n;
  };
}

function design(name: string): string {
  const nodes: Record<string, unknown> = {};
  const children: string[] = [];
  for (let i = 0; i < LAYERS; i += 1) {
    const id = `r${i}`;
    children.push(id);
    nodes[id] = { id, type: 'shape', shape: 'rectangle', x: 0, y: i * 10, width: 8, height: 8 };
  }
  const parsed = parseDesign(
    JSON.stringify({ format: 'akdesign', version: 1, id: `design-${name}`, name, children, nodes }),
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics[0]));
  return serializeDesign(parsed.document);
}

const revisionOf = (source: string) => {
  const parsed = parseDesign(source);
  if (!parsed.ok) throw new Error('not a design');
  return designHash(parsed.document);
};

/** Every position, as `node:x`, that a design holds. */
function positions(spec: unknown): string[] {
  const { nodes } = spec as { nodes: Record<string, { x: number }> };
  return Object.entries(nodes)
    .filter(([, node]) => node.x !== 0)
    .map(([id, node]) => `${id}:${node.x}`);
}

interface Server {
  files: Map<string, string>;
  failing: boolean;
}

interface Page {
  app: App;
  files: Files;
  flush(): void;
  close(): void;
}

let server: Server;
let storage: LocalBackend;
let next: (n: number) => number;
let slow = 0;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Longer than any delay and the timer that writes a draft. */
const settle = () => vi.advanceTimersByTimeAsync(60_000);

/** Storage as one page sees it: slow at times, and gone once the page is. */
function view(closed: () => boolean): LocalBackend {
  const wait = async () => {
    if (slow) await pause(next(slow));
    if (closed()) throw new Error('the page is gone');
  };
  const through =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      await wait();
      return run.apply(storage, args);
    };
  return {
    ...storage,
    get: through(storage.get),
    put: through(storage.put),
    add: through(storage.add),
    delete: through(storage.delete),
    list: through(storage.list),
    ...(storage.deleteIf ? { deleteIf: through(storage.deleteIf) } : {}),
  } as LocalBackend;
}

function answer(body: unknown, status = 200) {
  return { ok: status < 300, status, json: async () => body };
}

async function fetched(url: string, init?: { body?: string }) {
  if (slow) await pause(next(slow));
  const [path = '', query = ''] = url.split('?');
  const load = (file: string) => {
    const source = server.files.get(file) as string;
    return { file, source, revision: revisionOf(source), fontTables: [] };
  };
  if (path === 'api/files')
    return answer({ files: [...server.files.keys()].sort(), folder: '/f', restart: 'again' });
  if (path === 'api/doc') return answer(load(decodeURIComponent(query.slice('file='.length))));
  const sent = JSON.parse(init?.body ?? '{}') as {
    file: string;
    baseRevision?: string;
    document: string;
  };
  if (server.failing) return answer({ error: { code: 'IO', message: 'disk full' } }, 500);
  if (path === 'api/save-as') {
    server.files.set(sent.file, sent.document);
    return answer({ saved: load(sent.file) });
  }
  if (sent.baseRevision !== revisionOf(server.files.get(sent.file) as string))
    return answer({ conflict: true }, 409);
  server.files.set(sent.file, sent.document);
  return answer({ saved: { revision: revisionOf(sent.document) } });
}

async function open(file?: string): Promise<Page> {
  const { App } = await import('../../src/canvas/studio/client/app.js');
  const { Files } = await import('../../src/canvas/studio/client/files.js');
  let gone = false;
  const listeners: Array<[string, () => void]> = [];
  const add = (type: string, listener: () => void) => listeners.push([type, listener]);
  vi.stubGlobal('window', {
    addEventListener: add,
    setTimeout: (run: () => void, ms: number) => setTimeout(() => !gone && run(), ms),
  });
  vi.stubGlobal('document', { addEventListener: add, documentElement: {} });
  world.backend = view(() => gone);
  const app = new App();
  const files = new Files(app);
  const first = files.start();
  await settle();
  void files.open(file ?? (await first) ?? '');
  await settle();
  return {
    app,
    files,
    flush: () => {
      for (const [type, listener] of listeners) if (type === 'pagehide') listener();
    },
    close: () => {
      gone = true;
    },
  };
}
/** Every draft record in storage. */
const records = () => storage.list('drafts', '');

/** Edit one layer and let the draft be written. */
async function move(page: Page, id: string, x: number) {
  page.app.run([{ type: 'set', id, props: { x } }]);
  await settle();
}

async function reopened(page: Page): Promise<Page> {
  page.flush();
  await settle();
  page.close();
  return open(page.app.file);
}

describe('drafts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    storage = createMemoryBackend();
    server = { files: new Map(NAMES.map((name) => [name, design(name)])), failing: false };
    slow = 0;
  });

  it('offers work restored several times once, and forgets it once it is saved', async () => {
    let page = await open(NAMES[0]);
    await move(page, 'r1', 41);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      page = await reopened(page);
      void page.files.restore();
      await settle();
    }
    expect((await records()).length).toBeGreaterThan(1);
    void page.files.save();
    await settle();
    await move(page, 'r2', 7);
    void page.files.save();
    await settle();
    page = await reopened(page);
    expect(page.files.offered).toBeUndefined();
    expect(await records()).toEqual([]);
  });

  it('discards every record of the same work at once', async () => {
    let page = await open(NAMES[0]);
    await move(page, 'r1', 41);
    for (let cycle = 0; cycle < 2; cycle += 1) {
      page = await reopened(page);
      void page.files.restore();
      await settle();
    }
    page = await reopened(page);
    void page.files.discard();
    await settle();
    expect(page.files.offered).toBeUndefined();
    expect(await records()).toEqual([]);
  });

  it('keeps an undone restore however long the history grows afterwards', async () => {
    let page = await open(NAMES[0]);
    await move(page, 'r1', 41);
    page = await reopened(page);
    void page.files.restore();
    await settle();
    page.app.undo();
    // More steps than the history keeps.
    for (let i = 0; i < 600; i += 1)
      page.app.run([{ type: 'set', id: 'r2', props: { x: (i % 2) + 1 } }]);
    await settle();
    void page.files.save();
    await settle();
    page = await reopened(page);
    expect(positions(page.files.offered?.document)).toContain('r1:41');
  });
});

/** What the person has done and may expect to find again. */
class Person {
  /** Positions given to layers and not undone or discarded, per file. */
  readonly kept = new Map<string, Set<string>>();
  private count = 0;
  private layer = 0;

  of(file: string) {
    let set = this.kept.get(file);
    if (!set) {
      set = new Set();
      this.kept.set(file, set);
    }
    return set;
  }

  edit(page: Page) {
    const { app } = page;
    if (app.file === '' || app.busy) return;
    this.layer += 1;
    this.count += 1;
    const id = `r${this.layer % LAYERS}`;
    const x = 100 + this.count;
    for (const at of this.of(app.file)) if (at.startsWith(`${id}:`)) this.of(app.file).delete(at);
    if (app.run([{ type: 'set', id, props: { x } }])) this.of(app.file).add(`${id}:${x}`);
  }

  undo(page: Page) {
    const { app } = page;
    const step = app.session.undoStack.at(-1);
    if (!step || app.busy) return;
    const before = positions(app.document);
    app.undo();
    // Taking a restore back keeps the draft it came from.
    if (step.label === 'Restore') return;
    const after = new Set(positions(app.document));
    for (const at of before) if (!after.has(at)) this.of(app.file).delete(at);
  }

  async discard(page: Page) {
    const { files, app } = page;
    const draft = files.offered;
    if (!draft || app.busy || files.offeredFrom !== undefined) return;
    const file = app.file;
    const gone = positions(draft.document);
    await files.discard();
    const elsewhere = new Set(await everywhere(page, file));
    for (const at of gone) if (!elsewhere.has(at)) this.of(file).delete(at);
  }

  async missing(page: Page): Promise<string[]> {
    const out: string[] = [];
    for (const [file, set] of this.kept) {
      const found = new Set(await everywhere(page, file));
      for (const at of set) if (!found.has(at)) out.push(`${file} ${at}`);
    }
    return out;
  }
}

/** Every position of a file that the person can still get at. */
async function everywhere(page: Page, file: string): Promise<string[]> {
  const source = server.files.get(file);
  const out = source ? positions(JSON.parse(source)) : [];
  if (page.app.file === file) out.push(...positions(page.app.document));
  for (const { value } of await storage.list('drafts', '')) {
    const record = value as { location: string; spec: unknown };
    if (record.location === `/f/${file}`) out.push(...positions(record.spec));
  }
  return out;
}

beforeEach(() => {
  vi.useFakeTimers();
  server = { files: new Map(NAMES.map((name) => [name, design(name)])), failing: false };
  storage = createMemoryBackend();
  slow = 0;
  const kept = new Map<string, string>();
  vi.stubGlobal('location', { pathname: '/s/token/', hash: '' });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
  });
  vi.stubGlobal('fetch', fetched);
});

describe('canvas studio drafts', () => {
  it.each(Array.from({ length: 60 }, (_, i) => i + 1))(
    'seed %i loses no unsaved edit',
    async (seed) => {
      next = random(seed * 7919);
      const person = new Person();
      const log: string[] = [];
      let page = await open(NAMES[0]);
      // A second writer changes a layer this test never moves.
      let outside = 0;
      for (let step = 0; step < 60; step += 1) {
        const { files, app } = page;
        const moves: Array<[string, () => unknown]> = [
          ['edit', () => person.edit(page)],
          ['edit', () => person.edit(page)],
          ['edit', () => person.edit(page)],
          ['save', () => void files.save()],
          ['fail', () => (server.failing = !server.failing)],
          [
            'conflict',
            () => {
              const name = NAMES[next(NAMES.length)] as string;
              const spec = JSON.parse(server.files.get(name) as string);
              outside += 1;
              spec.nodes.r0.height = 9 + outside;
              server.files.set(name, JSON.stringify(spec));
            },
          ],
          ['switch', () => void files.open(NAMES[next(NAMES.length)] as string)],
          ['reload', () => void files.reload()],
          // Not awaited: it may wait for a save that only the clock moves on.
          ['restore', () => void files.restore()],
          ['undo', () => person.undo(page)],
          ['redo', () => app.redo()],
          ['discard', () => void person.discard(page)],
          ['slow', () => (slow = [0, 30, 300, 900][next(4)] as number)],
          ['hide', () => page.flush()],
          ['wait', () => vi.advanceTimersByTimeAsync(next(500))],
          ['settle', () => settle()],
          [
            'page',
            async () => {
              // The browser lets the page write before it goes.
              page.flush();
              await settle();
              page.close();
              page = await open(app.file);
            },
          ],
        ];
        const [name, run] = moves[next(moves.length)] as [string, () => unknown];
        // Redo would bring back a value this model has already dropped.
        if (name === 'redo') continue;
        log.push(name);
        await run();
        await vi.advanceTimersByTimeAsync(next(3) === 0 ? 450 : 1);
        if (name === 'settle' || name === 'page') {
          expect(await person.missing(page), `seed ${seed}: ${log.join(' ')}`).toEqual([]);
        }
      }
      await settle();
      page.flush();
      await settle();
      page.close();
      page = await open(page.app.file);
      expect(await person.missing(page), `seed ${seed}: ${log.join(' ')}`).toEqual([]);
    },
  );
});
