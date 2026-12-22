/**
 * Opening, saving and keeping unsaved work. The file on disk is the design; a
 * draft in this browser holds what has not been saved yet and is offered back,
 * never applied by itself.
 */
import {
  discardDesignDraft,
  type RecoverableDraft,
  recoverDrafts,
  saveDraft,
} from '../../../design/commands/store.js';
import { emptyDesign } from '../../../design/create.js';
import { parseDesign } from '../../../design/parse.js';
import { designHash, serializeDesign } from '../../../design/serialize.js';
import type { DesignDocument } from '../../../design/types.js';
import type { LocalBackend } from '../../../document/local-history.js';
// @ts-expect-error: the editor's browser storage is plain JavaScript.
import { openIndexedDbBackend } from '../../../editor/runtime/idb-backend.js';
import type { JsonValue } from '../../../json.js';
import { specHash } from '../../../spec/spec-hash.js';
import {
  DESIGN_EXTENSION,
  type FileList,
  type LoadedFile,
  type SaveAsReply,
  type SaveReply,
} from '../model/protocol.js';
import type { Guides } from '../model/snap.js';
import type { App } from './app.js';
import type { Problem } from './errors.js';

/** What to do with unsaved work that cannot be kept as a draft. */
export type Leave = 'save' | 'saveAs' | 'discard' | 'cancel';

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'failed' | 'conflict';

/** The session path the page was served from. */
const session = () => location.pathname.split('/')[2] ?? '';

const STOPPED = 'STOPPED';

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  let value: T & { error?: { code: string; message: string } };
  try {
    response = await fetch(path, {
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-ak-studio': session() },
            body: JSON.stringify(body),
          }),
      cache: 'no-store',
    });
    value = (await response.json()) as typeof value;
  } catch (error) {
    throw new ApiError(STOPPED, (error as Error).message);
  }
  if (!response.ok && response.status !== 409) {
    // A server started again serves another session path.
    const code = value.error?.code ?? '';
    throw new ApiError(
      code === 'NO_SESSION' ? STOPPED : code,
      value.error?.message ?? `HTTP ${response.status}`,
    );
  }
  return value;
}

const problemOf = (error: unknown, file: string): Problem => ({
  code: error instanceof ApiError ? error.code : '',
  detail: (error as Error).message,
  file,
});

export class Files {
  list: string[] = [];
  state: SaveState = 'saved';
  /** What went wrong with the last save. */
  problem: Problem | undefined;
  /** The last file that could not be opened, and why. */
  openFailure: Problem | undefined;
  /** The folder holds more designs than are listed. */
  truncated = false;
  /** A draft the person may take back. */
  offered: RecoverableDraft | undefined;
  private folder = '';
  draftsUnavailable = false;
  /** Set when the Studio that served this page no longer answers. */
  stopped = false;
  restart = '';
  /** The page's own questions, asked before such work would be left behind. */
  ask: { leave(): Promise<Leave>; saveAs(): Promise<boolean> } = {
    leave: async () => 'cancel',
    saveAs: async () => false,
  };
  private backend: LocalBackend | null = null;
  /**
   * The draft record this opening of the file writes. It is new every time, so a
   * draft left by an earlier opening is offered back and never written over.
   */
  private writer: string = crypto.randomUUID();
  /** The design as the file held it when last read or written. */
  private base!: DesignDocument;
  private revision = '';
  /** Set while the open work comes from an older file than the one it was read from. */
  private olderBase: string | undefined;
  /** This tab's draft, once written. */
  private own: { key: string; hash: string } | undefined;
  private timer = 0;
  private writing: Promise<unknown> = Promise.resolve();
  private saving = false;
  private readonly dismissed = new Set<string>();

  constructor(private readonly app: App) {
    app.on((change) => {
      if (change === 'document') this.changed();
      if (change === 'ui') this.keepGuides();
    });
    window.addEventListener('beforeunload', (event) => {
      if (this.dirty) event.preventDefault();
    });
    const flush = () => void this.keepDraft();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  get dirty(): boolean {
    return this.app.file !== '' && designHash(this.app.document) !== this.revision;
  }

  async start(): Promise<string | undefined> {
    const opened = (await openIndexedDbBackend()) as { backend: LocalBackend | null };
    this.backend = opened.backend;
    this.draftsUnavailable = this.backend === null;
    const found = await api<FileList>('api/files');
    this.list = found.files;
    this.truncated = found.truncated === true;
    this.folder = found.folder;
    this.restart = found.restart;
    const asked = decodeURIComponent(location.hash.slice(1));
    return [asked, found.open, found.files[0]].find((f) => f && found.files.includes(f));
  }

  /** Where the drafts of a file are kept: its name alone says nothing about which copy. */
  private location(file: string): string {
    return `${this.folder}/${file}`;
  }

  /** The other file the offered draft was written for, when it is not this one. */
  get offeredFrom(): string | undefined {
    const from = this.offered?.location;
    if (from === undefined || from === this.location(this.app.file)) return undefined;
    return from.slice(from.indexOf('/') + 1);
  }

  private ignored(draft: RecoverableDraft): string {
    return `ak-canvas-ignored-draft:${this.location(this.app.file)}|${draft.key}|${draft.hash}`;
  }

  /** Stop offering another file's draft here. The draft itself is left alone. */
  private ignore(draft: RecoverableDraft): void {
    this.dismissed.add(this.ignored(draft));
    try {
      localStorage.setItem(this.ignored(draft), '1');
    } catch {
      // Without storage it is offered again after the page is loaded again.
    }
  }

  private isIgnored(draft: RecoverableDraft): boolean {
    const key = this.ignored(draft);
    if (this.dismissed.has(key)) return true;
    try {
      return localStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  }

  /** True when the failure is that the Studio is gone, which the page then says. */
  private failed(error: unknown): boolean {
    if (!(error instanceof ApiError) || error.code !== STOPPED) return false;
    this.stopped = true;
    this.app.emit('selection');
    return true;
  }

  private show(state: SaveState, problem?: Problem): void {
    this.state = state;
    this.problem = problem;
    this.app.emit('selection');
  }

  /**
   * Whether the open design may be left: it is saved, its work is written as a
   * draft, or the person said what to do with it.
   */
  async leave(): Promise<boolean> {
    if (await this.keepDraft()) return true;
    const choice = await this.ask.leave();
    if (choice === 'discard') return true;
    if (choice === 'saveAs') return this.ask.saveAs();
    if (choice !== 'save') return false;
    await this.save();
    return !this.dirty;
  }

  async open(file: string): Promise<boolean> {
    if (this.app.busy || !(await this.leave())) return false;
    // What is typed now would be lost when the file arrives.
    this.app.busy = true;
    try {
      this.load(await api<LoadedFile>(`api/doc?file=${encodeURIComponent(file)}`));
    } catch (error) {
      if (this.failed(error)) return false;
      this.openFailure = problemOf(error, file);
      this.app.emit('selection');
      return false;
    } finally {
      this.app.busy = false;
    }
    await this.offerDraft();
    return true;
  }

  private load(loaded: LoadedFile): void {
    const parsed = parseDesign(loaded.source);
    if (!parsed.ok) {
      const first = parsed.diagnostics[0];
      throw new ApiError(first?.code ?? 'DESIGN_INVALID', first?.message ?? 'not a design');
    }
    clearTimeout(this.timer);
    this.base = parsed.document;
    this.revision = loaded.revision;
    this.olderBase = undefined;
    this.writer = crypto.randomUUID();
    this.own = undefined;
    this.offered = undefined;
    this.state = 'saved';
    this.problem = undefined;
    this.openFailure = undefined;
    this.stopped = false;
    this.app.guides = this.readGuides(loaded.file);
    this.app.load(loaded.file, parsed.document, loaded.fontTables);
    location.hash = encodeURIComponent(loaded.file);
  }

  private async offerDraft(): Promise<void> {
    if (!this.backend) return;
    try {
      const location = this.location(this.app.file);
      const found = await recoverDrafts(this.backend, this.base, { location });
      this.offered = found.drafts.find(
        (draft) => draft.location === location || !this.isIgnored(draft),
      );
    } catch {
      this.draftsUnavailable = true;
    }
    this.app.emit('selection');
  }

  /** Take back a draft as one edit on top of the file, so it can be undone. */
  restore(): void {
    const draft = this.offered;
    if (!draft) return;
    const copied = this.offeredFrom !== undefined;
    // A copy's draft is in conflict only if this file is not what it started from.
    const stale = copied
      ? draft.baseHash !== specHash(this.base as unknown as JsonValue)
      : !draft.current;
    const result = this.app.session.restore(draft.document, { overrideLocks: true });
    if (!result.ok) {
      this.show(this.state, { code: result.code, detail: result.message, file: this.app.file });
      return;
    }
    // Another file's draft stays that file's: this one drafts its own.
    if (copied) this.ignore(draft);
    else this.own = { key: draft.key, hash: draft.hash };
    this.offered = undefined;
    // A draft from an older file must not replace what has been written since.
    if (stale) {
      this.revision = 'stale';
      // Every later draft says so too, however often the page is loaded again.
      this.olderBase = draft.baseHash;
    }
    this.app.stored();
    if (stale) this.show('conflict');
  }

  async discard(): Promise<void> {
    const draft = this.offered;
    if (!draft || !this.backend) return;
    if (this.offeredFrom !== undefined) this.ignore(draft);
    else await discardDesignDraft(this.backend, draft.key, draft.hash);
    this.offered = undefined;
    await this.offerDraft();
  }

  private changed(): void {
    if (this.app.file === '') return;
    const next: SaveState = this.dirty ? 'unsaved' : 'saved';
    // A failed or refused save stays visible until a save succeeds.
    if (this.state === 'saved' || this.state === 'unsaved') this.state = next;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.keepDraft(), 400);
  }

  /**
   * Write or drop this tab's draft to match the design. Writes run one at a time.
   * False when there is unsaved work that could not be written.
   */
  keepDraft(): Promise<boolean> {
    clearTimeout(this.timer);
    const written = this.writing.then(async () => {
      if (this.app.file === '') return true;
      if (!this.backend) return !this.dirty;
      try {
        if (!this.dirty) {
          const own = this.own;
          this.own = undefined;
          if (own) await discardDesignDraft(this.backend, own.key, own.hash);
          return true;
        }
        const record = await saveDraft(this.backend, this.app.document, {
          session: this.writer,
          location: this.location(this.app.file),
          base: this.base,
          ...(this.olderBase === undefined ? {} : { baseHash: this.olderBase }),
          savedAt: new Date().toISOString(),
        });
        const previous = this.own;
        this.own = { key: record.key, hash: record.hash };
        // A restored draft now lives in this one; a record rewritten since is kept.
        if (previous && previous.key !== record.key)
          await discardDesignDraft(this.backend, previous.key, previous.hash);
        if (this.draftsUnavailable) {
          this.draftsUnavailable = false;
          this.app.emit('selection');
        }
        return true;
      } catch {
        this.draftsUnavailable = true;
        this.app.emit('selection');
        return false;
      }
    });
    this.writing = written;
    return written;
  }

  async save(): Promise<void> {
    if (this.saving || this.app.busy || this.app.file === '') return;
    if (!this.dirty) return;
    this.saving = true;
    const file = this.app.file;
    const sent = this.app.document;
    this.show('saving');
    try {
      const reply = await api<SaveReply>('api/save', {
        file,
        baseRevision: this.revision,
        document: serializeDesign(sent),
      });
      if (this.app.file !== file) return;
      this.stopped = false;
      if ('conflict' in reply) this.show('conflict');
      else if ('error' in reply)
        this.show('failed', { code: reply.error.code, detail: reply.error.message, file });
      else {
        this.base = sent;
        this.olderBase = undefined;
        this.revision = reply.saved.revision;
        // "Saved" is only shown once the draft it replaces is gone.
        await this.keepDraft();
        // Edits made while the save was under way are still unsaved.
        this.show(this.dirty ? 'unsaved' : 'saved');
      }
    } catch (error) {
      this.failed(error);
      this.show('failed', problemOf(error, file));
    } finally {
      this.saving = false;
    }
    await this.keepDraft();
  }

  /** `name` as a file of the folder, with the extension every design has. */
  static fileName(name: string): string {
    const trimmed = name.trim();
    return trimmed.endsWith(DESIGN_EXTENSION) ? trimmed : `${trimmed}${DESIGN_EXTENSION}`;
  }

  /** Write the design under a new name with a new id, and go on with that file. */
  async saveAs(name: string): Promise<boolean> {
    return this.writeNew(Files.fileName(name), this.app.document);
  }

  async create(name: string): Promise<boolean> {
    const file = Files.fileName(name);
    const title = file.slice(file.lastIndexOf('/') + 1, -DESIGN_EXTENSION.length);
    return this.writeNew(file, emptyDesign('design-new', title), false);
  }

  private async writeNew(file: string, doc: DesignDocument, replaces = true): Promise<boolean> {
    if (this.saving || this.app.busy) return false;
    // Nothing is edited between sending the design and going on with the new file.
    this.app.busy = true;
    this.show('saving');
    try {
      const reply = await api<SaveAsReply>('api/save-as', {
        file,
        document: serializeDesign(doc),
      });
      if ('error' in reply) throw new ApiError(reply.error.code, reply.error.message);
      const own = this.own;
      const view = this.app.view;
      this.load(reply.saved);
      this.app.view = view;
      this.app.emit('view');
      if (!this.list.includes(file)) this.list = [...this.list, file].sort();
      // Its content is in the new file now.
      if (replaces && own && this.backend)
        await discardDesignDraft(this.backend, own.key, own.hash);
      this.app.emit('selection');
      return true;
    } catch (error) {
      this.failed(error);
      this.show(this.dirty ? 'failed' : 'saved', problemOf(error, file));
      return false;
    } finally {
      this.app.busy = false;
    }
  }

  /** Read the file again. Unsaved work is kept as a draft and offered back. */
  async reload(): Promise<void> {
    await this.open(this.app.file);
  }

  /** Guides are how this browser shows a file, not part of the design. */
  private readGuides(file: string): Record<string, Guides> {
    try {
      const value = JSON.parse(localStorage.getItem(`ak-canvas-guides:${file}`) ?? '{}') as unknown;
      const out: Record<string, Guides> = {};
      for (const [frame, guides] of Object.entries((value ?? {}) as Record<string, Guides>)) {
        const numbers = (list: unknown) =>
          Array.isArray(list) ? list.filter((n): n is number => Number.isFinite(n)) : [];
        out[frame] = { x: numbers(guides?.x), y: numbers(guides?.y) };
      }
      return out;
    } catch {
      return {};
    }
  }

  private keepGuides(): void {
    if (this.app.file === '') return;
    try {
      localStorage.setItem(`ak-canvas-guides:${this.app.file}`, JSON.stringify(this.app.guides));
    } catch {
      // Without storage the guides last as long as the page.
    }
  }
}
