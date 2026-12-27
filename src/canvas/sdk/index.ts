/** Opt-in browser entry point. No Studio server, grant store or host-wide runtime. */
import { applyChanges } from '../../design/commands/apply.js';
import { lockChanges, lockViolations } from '../../design/commands/locks.js';
import {
  createDesignSession,
  type DesignSession,
  type SessionResult,
} from '../../design/commands/session.js';
import type { Command } from '../../design/commands/types.js';
import { nodeOf } from '../../design/tree.js';
import type { DesignDocument } from '../../design/types.js';
import { normalizeSelection } from '../studio/model/selection.js';
import {
  type CanvasEmbed,
  CanvasError,
  type CanvasEvent,
  type CanvasState,
  type MountOptions,
  type Policy,
  policy,
} from './contract.js';
import { type Drawing, deliver, draw, read } from './drawing.js';
import { Surface } from './surface.js';

export type { Command } from '../../design/commands/types.js';
export type {
  CanvasEmbed,
  CanvasEvent,
  CanvasExport,
  CanvasState,
  Capability,
  ErrorCode,
  MountOptions,
} from './contract.js';
export { CanvasError, negotiate } from './contract.js';

type Update = 'load' | 'change' | 'undo' | 'redo';
type Observer = (event: CanvasEvent) => void;
const locked = { allowLockChanges: false };
const conflict = () =>
  new CanvasError('REVISION_CONFLICT', 'Read the current revision before changing the design.');

class Embed implements CanvasEmbed {
  readonly version = 1;
  readonly #policy: Policy;
  readonly #lifetime = new AbortController();
  readonly #listeners = new Set<Observer>();
  #surface: Surface | undefined;
  #drawing: Drawing | undefined;
  #session: DesignSession | undefined;
  #selection: string[] = [];
  #revision: string | null = null;
  #pending = false;
  #sending = false;

  constructor(host: HTMLElement, options: MountOptions) {
    this.#policy = policy(options);
    this.#surface = new Surface(host, this.#policy, this, this.#lifetime.signal);
  }
  #live() {
    if (!this.#surface) throw new CanvasError('DISPOSED', 'This canvas has been disposed.');
    return this.#surface;
  }
  #ready() {
    const surface = this.#live();
    if (this.#pending || this.#sending)
      throw new CanvasError('BUSY', 'Wait for the current Canvas operation to finish.');
    if (surface.dirty())
      throw new CanvasError('PENDING_TEXT', 'Apply or cancel the pending text edit first.');
    return surface;
  }
  #current() {
    if (!this.#session || !this.#drawing || !this.#revision)
      throw new CanvasError('NO_DOCUMENT', 'Load a design first.');
    return { session: this.#session, drawing: this.#drawing, revision: this.#revision };
  }
  state(): CanvasState {
    this.#live();
    return Object.freeze({
      revision: this.#revision,
      documentId: this.#session?.document.id ?? null,
      readOnly: this.#policy.readOnly,
      selection: Object.freeze([...this.#selection]),
      canUndo: Boolean(this.#session?.undoStack.length),
      canRedo: Boolean(this.#session?.redoStack.length),
      warnings: this.#drawing?.warnings ?? Object.freeze([]),
    });
  }
  subscribe(observer: Observer) {
    this.#live();
    if (typeof observer !== 'function')
      throw new CanvasError('INVALID_OPTIONS', 'An event observer must be a function.');
    this.#listeners.add(observer);
    return () => {
      this.#listeners.delete(observer);
    };
  }
  #emit(type: CanvasEvent['type'], state = this.state()) {
    const event = Object.freeze({ type, state });
    this.#sending = true;
    try {
      for (const listener of [...this.#listeners]) {
        if (!this.#listeners.has(listener)) continue;
        try {
          listener(event);
        } catch {
          console.error('A Canvas event observer failed.');
        }
      }
    } finally {
      this.#sending = false;
    }
    return state;
  }
  /** Stage the exact next document before touching history. A bad asset, a
   * refusal or disposal while decoding must leave no half-installed step. */
  async #install(
    type: Update,
    session: DesignSession,
    next: DesignDocument,
    commit?: () => SessionResult | undefined,
  ) {
    const surface = this.#ready();
    this.#pending = true;
    surface.busy(true);
    try {
      const picture = await draw(next, this.#policy, surface.owner, this.#lifetime.signal);
      this.#live();
      // A revision is instance- and load-specific, even if two sources match.
      const revision = crypto.getRandomValues(new Uint32Array(4)).join('-');
      if (commit) {
        const result = commit();
        if (!result) throw new CanvasError('NO_HISTORY', 'There is no step to replay.');
        if (!result.ok) throw new CanvasError(result.code, result.message);
      }
      const prior = this.#selection;
      this.#session = session;
      this.#revision = revision;
      this.#selection = type === 'load' ? [] : normalizeSelection(session.document, prior);
      this.#drawing = picture;
      const state = this.state();
      surface.render(picture, state);
      this.#emit(type, state);
      if (this.#surface && prior.length !== this.#selection.length) this.#emit('selection', state);
      return state;
    } catch (error) {
      this.#live();
      if (error instanceof CanvasError) throw error;
      throw new CanvasError('DRAW_FAILED', 'Could not prepare this design.');
    } finally {
      this.#pending = false;
      this.#surface?.busy(false);
    }
  }
  async load(source: string, replaceRevision?: string) {
    this.#ready();
    if (replaceRevision !== (this.#revision ?? undefined)) throw conflict();
    const { document } = read(source);
    const prior = this.#session?.document;
    if (
      prior?.id === document.id &&
      (lockChanges(prior, document).length || lockViolations(prior, document).length)
    )
      throw new CanvasError('LOCKED', 'Reloading this design would change a locked layer.');
    const session = createDesignSession(document, { historyLimit: 100 });
    return this.#install('load', session, session.document);
  }
  select(ids: readonly string[]) {
    const surface = this.#ready();
    const { session, drawing } = this.#current();
    if (
      !Array.isArray(ids) ||
      ids.some((id) => typeof id !== 'string' || !nodeOf(session.document, id))
    )
      throw new CanvasError('INVALID_SELECTION', 'Choose layer IDs in this design.');
    const next = normalizeSelection(session.document, ids);
    if (next.length === this.#selection.length && next.every((id, i) => id === this.#selection[i]))
      return this.state();
    this.#selection = next;
    const state = this.state();
    surface.render(drawing, state);
    return this.#emit('selection', state);
  }
  #writer(base: string) {
    this.#ready();
    this.#policy.require('edit');
    const { session, revision } = this.#current();
    if (base !== revision) throw conflict();
    return session;
  }
  async apply(commands: readonly Command[], baseRevision: string) {
    const session = this.#writer(baseRevision);
    if (!Array.isArray(commands) || commands.length > 100)
      throw new CanvasError('INVALID_COMMAND', 'Send up to 100 commands together.');
    let batch: readonly Command[];
    try {
      batch = structuredClone(commands);
    } catch {
      throw new CanvasError('INVALID_COMMAND', 'Commands must be plain data.');
    }
    if (batch.some((c) => c?.type === 'setAsset')) this.#policy.require('assets');
    const guard = { ...locked, baseHash: session.hash };
    const result = session.preview(batch, guard);
    if (!result.ok) throw new CanvasError(result.code, result.message);
    if (!result.changes.length) return this.state();
    return this.#install('change', session, result.document, () => session.apply(batch, guard));
  }
  async #step(type: 'undo' | 'redo', base: string) {
    const session = this.#writer(base);
    const entry = (type === 'undo' ? session.undoStack : session.redoStack).at(-1);
    if (!entry) throw new CanvasError('NO_HISTORY', `No ${type} step in this design.`);
    const next = applyChanges(
      session.document,
      entry.changes,
      type === 'undo' ? 'before' : 'after',
    );
    return this.#install(type, session, next, () => session[type](locked));
  }
  undo(baseRevision: string) {
    return this.#step('undo', baseRevision);
  }
  redo(baseRevision: string) {
    return this.#step('redo', baseRevision);
  }
  save() {
    this.#ready();
    this.#policy.require('save');
    const { drawing, revision } = this.#current();
    this.#emit('save');
    return { revision, source: drawing.source };
  }
  export(frameId: string, format: 'svg' | 'html') {
    this.#ready();
    this.#policy.require('export');
    const { session, revision } = this.#current();
    const result = deliver(session.document, revision, frameId, format);
    this.#emit('export');
    return result;
  }
  dispose() {
    if (!this.#surface) return;
    const state = this.state();
    const surface = this.#surface;
    this.#surface = undefined;
    this.#session = undefined;
    this.#drawing = undefined;
    this.#selection = [];
    this.#lifetime.abort();
    surface.remove();
    this.#emit('dispose', state);
    this.#listeners.clear();
  }
}

/** Mount in an empty, dedicated container. No page-level listeners or styles. */
export function mount(host: HTMLElement, options: MountOptions): CanvasEmbed {
  if (host?.nodeType !== 1 || host.namespaceURI !== 'http://www.w3.org/1999/xhtml')
    throw new CanvasError('INVALID_OPTIONS', 'Supply an HTML container.');
  if (host.hasChildNodes()) throw new CanvasError('ALREADY_MOUNTED', 'Choose an empty container.');
  return Object.freeze(new Embed(host, options));
}
