/**
 * Opening, saving and keeping unsaved work. The file on disk is the design; a
 * draft in this browser holds what has not been saved yet and is offered back,
 * never applied by itself.
 */

import { ownLocks } from '../../../design/commands/locks.js';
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
  type CloudFile,
  DESIGN_EXTENSION,
  type FileList,
  type LoadedFile,
  type SaveAsReply,
  type SaveReply,
} from '../model/protocol.js';
import type { Guides } from '../model/snap.js';
import { type App, SLOW_AFTER } from './app.js';
import type { Problem } from './errors.js';
import { t } from './i18n.js';

/** How a dialog that asked for a file stays in charge of it while it waits. */
export interface Asking {
  /** True once the person has closed the question: nothing is then written. */
  withdrawn(): boolean;
  /** The file is not written until what is being read or saved is done. */
  waiting(): void;
}

/** What to do with unsaved work that cannot be kept as a draft. */
export type Leave = 'save' | 'saveAs' | 'discard' | 'cancel';

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'failed' | 'conflict';

/** The session path the page was served from. */
const session = () => location.pathname.split('/')[2] ?? '';

const STOPPED = 'STOPPED';
/**
 * The longest a read is waited for. Only reads are given up: asking again changes
 * nothing, while a save that did arrive would meet itself as another writer.
 */
const GIVE_UP_AFTER = 30_000;

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let response: Response;
  let value: T & { error?: { code: string; message: string } };
  const limit = new AbortController();
  const timer =
    body === undefined ? window.setTimeout(() => limit.abort(), GIVE_UP_AFTER) : undefined;
  try {
    response = await fetch(path, {
      signal: limit.signal,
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
    throw new ApiError(limit.signal.aborted ? 'TIMEOUT' : STOPPED, (error as Error).message);
  } finally {
    clearTimeout(timer);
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

/**
 * What keeps a design from being had: the Studio no longer answers, the folder
 * could not be listed, or a design could not be read.
 */
export type Trouble = { kind: 'stopped' } | { kind: 'unlisted' | 'unopened'; problem: Problem };

/** The longest name a design can carry. */
const MAX_NAME = 200;

/** Work as a draft record holds it: records that agree on this are one draft. */
interface Held {
  hash: string;
  baseHash: string;
  location: string;
}

const sameWork = (a: Held, b: Held) =>
  a.hash === b.hash && a.baseHash === b.baseHash && a.location === b.location;

/** A draft taken back into the open design whose record is still kept. */
interface Taken extends Held {
  key: string;
  /** The restore as a step of the history; none when it changed nothing. */
  mark: unknown;
  /** Its content is in the design while that step is applied, or while it is not. */
  applied: boolean;
  /**
   * Whether that step was applied when the history last held it. The history
   * forgets steps, and a forgotten one stays as it was.
   */
  done: boolean;
  /** `designHash` of what the record holds, for a restore that changed nothing. */
  content: string;
  /** The saved design the work started from, when the file has changed since. */
  older: string | undefined;
  /** The record belongs to another file, so saving here never removes it. */
  keep: boolean;
}

/**
 * One opening of a file. Everything that may arrive late works on the opening it
 * began with, so it cannot touch the state of the next one.
 */
interface Opening {
  /**
   * The draft record this opening writes. It is new every time, so a draft left
   * by an earlier opening is offered back and never written over.
   */
  writer: string;
  /** The design as the file held it when last read or written, and its `specHash`. */
  base: DesignDocument;
  baseHash?: string | undefined;
  revision: string;
  /** This tab's draft, once written. */
  own?: { key: string; hash: string } | undefined;
  taken: Taken[];
}

const opening = (base: DesignDocument, revision: string): Opening => ({
  writer: crypto.randomUUID(),
  base,
  revision,
  taken: [],
});

export class Files {
  remote = false;
  cloud: CloudFile | undefined;
  changedElsewhere: string[] = [];
  frameChanged = false;
  list: string[] = [];
  state: SaveState = 'saved';
  /** What went wrong with the last save. */
  problem: Problem | undefined;
  /** What an open path that cannot be stored has kept from happening. */
  held: 'open' | 'new' | 'reload' | undefined;
  /** At most one at a time, so one notice says it. */
  trouble: Trouble | undefined;
  /** The folder holds more designs than are listed. */
  truncated = false;
  /** A draft the person may take back. */
  offered: RecoverableDraft | undefined;
  /** A refused recovery changes neither the open file nor its save status. */
  draftProblem: 'locked' | 'unavailable' | 'offline' | undefined;
  private folder = '';
  draftsUnavailable = false;
  /** Set once the first file has been tried, so it is known whether one is open. */
  started = false;
  /** Set while a load or a Retry has run long enough to be told. */
  slow = false;
  private running = false;
  /** The first load, and the design being read: a new design waits for them. */
  private loading: Promise<unknown> | undefined;
  private reading: Promise<unknown> | undefined;
  /** Files made here, which a listing asked for before them does not hold. */
  private readonly made: string[] = [];
  /** Failed retries of one trouble, and what was last said of them. */
  private tries = 0;
  private counted = '';
  private told = '';
  restart = '';
  restartShell: 'powershell' | undefined;
  /** The page's own questions, asked before such work would be left behind. */
  ask: { leave(): Promise<Leave>; saveAs(): Promise<boolean> } = {
    leave: async () => 'cancel',
    saveAs: async () => false,
  };
  private backend: LocalBackend | null = null;
  private at: Opening = opening(emptyDesign('design-none', 'none'), '');
  private timer = 0;
  private writing: Promise<unknown> = Promise.resolve();
  /** The save under way, which leaving the file waits for. */
  private inFlight: Promise<void> | undefined;
  /** Counts the files asked for, so only the last one asked for is opened. */
  private turn = 0;
  private readonly arrivals = new Set<(reloaded: boolean) => void>();
  /** The conflict shown is that of restored work, and ends when that is undone. */
  private restoredConflict = false;
  private readonly dismissed = new Set<string>();

  constructor(private readonly app: App) {
    app.on((change) => {
      if (change === 'document') this.changed();
      if (change === 'ui') this.keepGuides();
    });
    window.addEventListener('beforeunload', (event) => {
      // An open path is not in the file or in a draft yet.
      if (this.dirty || this.app.draft?.open()) event.preventDefault();
    });
    const flush = () => void this.keepDraft();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }

  /**
   * Hear of a design read into the page from here on, which a question asked
   * about the one before it must not act on: `reloaded` when it is the file that
   * was open, read again. Returns how to stop hearing.
   */
  onArrival(listener: (reloaded: boolean) => void): () => void {
    this.arrivals.add(listener);
    return () => this.arrivals.delete(listener);
  }

  get dirty(): boolean {
    return this.app.file !== '' && designHash(this.app.document) !== this.at.revision;
  }

  /** Whether the content of a taken record is in the open design. */
  private holds(taken: Taken): boolean {
    if (taken.mark === undefined) return designHash(this.app.document) === taken.content;
    return this.track(taken) === taken.applied;
  }

  /** Note whether the history has the step of a taken record applied or undone. */
  private track(taken: Taken): boolean {
    const { undoStack, redoStack } = this.app.session;
    const step = (entry: { changes: unknown }) => entry.changes === taken.mark;
    if (undoStack.some(step)) taken.done = true;
    else if (redoStack.some(step)) taken.done = false;
    return taken.done;
  }

  /** Set while the open work comes from an older file than the one last read or written. */
  private get older(): string | undefined {
    return this.at.taken.find((taken) => taken.older !== undefined && this.holds(taken))?.older;
  }

  private get baseHash(): string {
    this.at.baseHash ??=
      (this.cloud ? `${this.cloud.revision}:` : '') +
      specHash(this.at.base as unknown as JsonValue);
    return this.at.baseHash;
  }

  /** Whether there is something for a Retry to get past. */
  private get away(): boolean {
    const kind = this.trouble?.kind;
    return kind === 'stopped' || (this.app.file === '' && kind !== undefined);
  }

  /** Say that it is working, but only once that has taken a while. */
  private async working<T>(job: () => Promise<T>): Promise<T> {
    this.running = true;
    const timer = window.setTimeout(() => {
      this.slow = true;
      this.app.emit('selection');
    }, SLOW_AFTER);
    try {
      return await job();
    } finally {
      clearTimeout(timer);
      this.running = false;
      if (this.slow) {
        this.slow = false;
        this.app.emit('selection');
      }
    }
  }

  /**
   * The first load: list the folder and open a design. True when one was
   * opened, which the page has yet to fit in view.
   */
  begin(): Promise<boolean> {
    const loading = this.working(async () => {
      const first = await this.start();
      this.app.emit('ui');
      return first !== undefined && (await this.openFirst(first));
    }).finally(() => {
      this.loading = undefined;
    });
    this.loading = loading;
    return loading;
  }

  /** Ready the drafts and list the folder. The design to open first, if any. */
  async start(): Promise<string | undefined> {
    const opened = (await openIndexedDbBackend()) as { backend: LocalBackend | null };
    this.backend = opened.backend;
    this.draftsUnavailable = this.backend === null;
    try {
      return await this.listing();
    } catch (error) {
      // The page is still drawn, to say what failed and offer to try again.
      this.trouble = { kind: 'unlisted', problem: problemOf(error, '') };
      return undefined;
    }
  }

  /** Ask what the folder holds, and which of its designs to open. */
  private async listing(): Promise<string | undefined> {
    const before = this.made.length;
    const found = await api<FileList>('api/files');
    const since = this.made.slice(before).filter((file) => !found.files.includes(file));
    this.list = since.length ? [...found.files, ...since].sort() : found.files;
    this.truncated = found.truncated === true;
    if (found.cloud && !this.remote) {
      this.remote = true;
      const isolated = await openIndexedDbBackend(undefined, `ak-canvas-cloud-${found.folder}`);
      this.backend = isolated.backend;
      this.draftsUnavailable = !this.backend;
    }
    this.folder = found.folder;
    this.restart = found.restart;
    this.restartShell = found.shell;
    const asked = decodeURIComponent(location.hash.slice(1));
    return [asked, found.open, found.files[0]].find((f) => f && found.files.includes(f));
  }

  /** Where the drafts of a file are kept: its name alone says nothing about which copy. */
  private location(file: string): string {
    return `${this.folder}/${file}`;
  }

  /** Whether the file has changed since the offered draft was started. */
  get offeredStale(): boolean {
    return this.offered !== undefined && this.offered.baseHash !== this.baseHash;
  }

  /** The other file the offered draft was written for, when it is not this one. */
  get offeredFrom(): string | undefined {
    const from = this.offered?.location;
    if (from === undefined || from === this.location(this.app.file)) return undefined;
    return from.slice(from.indexOf('/') + 1);
  }

  private ignored(draft: Held): string {
    return `ak-canvas-ignored-draft:${this.location(this.app.file)}|${draft.location}|${draft.baseHash}|${draft.hash}`;
  }

  /** Stop offering another file's draft here. The draft itself is left alone. */
  private ignore(draft: Held): void {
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
    this.app.withdraw(this.told);
    this.trouble = { kind: 'stopped' };
    this.app.emit('selection');
    return true;
  }

  private show(state: SaveState, problem?: Problem): void {
    this.state = state;
    this.problem = problem;
    this.app.emit('selection');
  }

  /** True when a save that was under way ended without saving. */
  private unsaved(): boolean {
    return this.state === 'failed' || this.state === 'conflict';
  }

  /**
   * Whether the open design may be left: it is saved, its work is written as a
   * draft, or the person said what to do with it. A save under way is waited
   * for, and one that does not succeed keeps the file open to say so.
   */
  async leave(next: 'open' | 'new' | 'reload'): Promise<boolean> {
    // A path that cannot be stored keeps its design open.
    this.held = this.app.settle?.() === false ? next : undefined;
    if (this.held) {
      this.app.emit('selection');
      return false;
    }
    for (;;) {
      if (this.inFlight) {
        await this.inFlight;
        if (this.unsaved()) return false;
        continue;
      }
      const written = this.app.document;
      if (!(await this.keepDraft())) break;
      // What was edited while the draft was written is written again.
      if (!this.inFlight && written === this.app.document) return true;
    }
    const choice = await this.ask.leave();
    if (choice === 'discard') return true;
    if (choice === 'saveAs') return this.ask.saveAs();
    if (choice !== 'save') return false;
    await this.save();
    return !this.dirty;
  }

  async open(file: string): Promise<boolean> {
    if (this.app.busy) return false;
    const turn = ++this.turn;
    const next = file === this.app.file ? 'reload' : 'open';
    if (!(await this.leave(next)) || turn !== this.turn || this.app.busy) return false;
    // What is typed now would be lost when the file arrives.
    this.app.busy = true;
    let read = () => {};
    const arriving = new Promise<void>((resolve) => {
      read = resolve;
    });
    this.reading = arriving;
    this.app.arriving = arriving;
    // Asked here, as leaving may have gone on with another file.
    const reloaded = file === this.app.file;
    try {
      this.load(await api<LoadedFile>(`api/doc?file=${encodeURIComponent(file)}`));
      this.app.reads.all += 1;
      if (!reloaded) this.app.reads.others += 1;
      for (const listener of [...this.arrivals]) listener(reloaded);
    } catch (error) {
      if (this.failed(error)) return false;
      this.trouble = { kind: 'unopened', problem: problemOf(error, file) };
      this.app.failures += 1;
      this.app.emit('selection');
      return false;
    } finally {
      this.app.busy = false;
      this.app.arriving = undefined;
      this.reading = undefined;
      read();
    }
    await this.offerDraft();
    return true;
  }

  /**
   * Open `first`, or the next design that can be read when it cannot, still
   * saying which one failed.
   */
  async openFirst(first: string): Promise<boolean> {
    let failure: Trouble | undefined;
    for (const file of [first, ...this.list.filter((other) => other !== first)]) {
      if (await this.open(file)) {
        if (failure) {
          this.trouble = failure;
          this.app.emit('selection');
        }
        return true;
      }
      // Something else has the page now, or the Studio does not answer: the
      // other designs would not be read either.
      if (this.app.busy || this.trouble?.kind === 'stopped') break;
      if (this.trouble?.kind !== 'unopened') continue;
      failure ??= this.trouble;
      if (this.trouble.problem.code === 'TIMEOUT') break;
    }
    // The folder was listed, so that it could not be is no longer so.
    if (this.trouble?.kind === 'unlisted') this.trouble = undefined;
    if (this.trouble?.kind !== 'stopped') this.trouble = failure ?? this.trouble;
    this.app.emit('selection');
    return false;
  }

  /** What was said about a design that could not be read has been dealt with. */
  dismissOpenFailure(): void {
    if (this.trouble?.kind === 'unopened') this.trouble = undefined;
  }

  private load(loaded: LoadedFile): void {
    const parsed = parseDesign(loaded.source);
    if (!parsed.ok) {
      const first = parsed.diagnostics[0];
      throw new ApiError(first?.code ?? 'DESIGN_INVALID', first?.message ?? 'not a design');
    }
    clearTimeout(this.timer);
    this.at = opening(parsed.document, loaded.revision);
    this.cloud = loaded.cloud;
    this.changedElsewhere = [];
    this.frameChanged = false;
    this.app.readOnly = this.remote && !['manager', 'editor'].includes(this.cloud?.role ?? '');
    this.offered = undefined;
    this.draftProblem = undefined;
    this.state = 'saved';
    this.problem = undefined;
    this.back();
    this.restoredConflict = false;
    this.app.guides = this.readGuides(loaded.file);
    this.app.load(loaded.file, parsed.document, loaded.fontTables);
    location.hash = encodeURIComponent(loaded.file);
  }

  private async offerDraft(): Promise<void> {
    if (!this.backend) return;
    const at = this.at;
    try {
      const location = this.location(this.app.file);
      const found = await recoverDrafts(this.backend, at.base, { location, session: at.writer });
      if (at !== this.at) return;
      this.offered = found.drafts.find(
        (draft) =>
          !at.taken.some((taken) => taken.key === draft.key || sameWork(taken, draft)) &&
          (draft.location === location || !this.isIgnored(draft)),
      );
    } catch {
      this.draftsUnavailable = true;
    }
    this.app.emit('selection');
  }

  /** Take back a draft as one edit on top of the file, so it can be undone. */
  async restore(): Promise<void> {
    if (this.app.readOnly) return;
    const draft = this.offered;
    const at = this.at;
    // Whether it is older than the file is only known once a save has ended.
    while (this.inFlight) await this.inFlight;
    if (!draft || draft !== this.offered || at !== this.at || this.app.busy || this.app.readOnly)
      return;
    const copied = this.offeredFrom !== undefined;
    const stale = this.offeredStale;
    const before = this.dirty ? this.app.document : undefined;
    const result = this.app.session.restore(draft.document, { overrideLocks: !this.remote });
    if (!result.ok) {
      this.draftProblem = result.code === 'LOCKED' ? 'locked' : 'unavailable';
      this.app.emit('selection');
      return;
    }
    const mark = result.changes.length ? result.changes : undefined;
    // Unsaved work that the restore replaces keeps a record of its own.
    if (before && mark) this.setAside(at, before, mark);
    // Another file's draft stays that file's: this one drafts its own.
    if (copied) this.ignore(draft);
    at.taken.push({
      key: draft.key,
      hash: draft.hash,
      baseHash: draft.baseHash,
      location: draft.location,
      mark,
      applied: true,
      done: true,
      content: designHash(draft.document),
      // A draft from an older file must not replace what has been written since.
      older: stale ? draft.baseHash : undefined,
      keep: copied,
    });
    this.offered = undefined;
    this.draftProblem = undefined;
    this.app.stored();
    if (stale) this.show('conflict');
  }

  /** Keep the draft of `doc` as it is, and draft what follows in a new record. */
  private setAside(at: Opening, doc: DesignDocument, mark: unknown): void {
    const session = at.writer;
    const older = this.older;
    const file = this.app.file;
    at.writer = crypto.randomUUID();
    at.own = undefined;
    this.writing = this.writing.then(async () => {
      if (!this.backend) return;
      try {
        const record = await this.draft(at, doc, file, session, older);
        at.taken.push({
          key: record.key,
          hash: record.hash,
          baseHash: record.baseHash,
          location: record.location,
          mark,
          applied: false,
          done: true,
          content: designHash(doc),
          older: undefined,
          keep: false,
        });
      } catch {
        this.draftsUnavailable = true;
        this.app.emit('selection');
      }
    });
  }

  private draft(
    at: Opening,
    doc: DesignDocument,
    file: string,
    session: string,
    older: string | undefined,
  ) {
    return saveDraft(this.backend as LocalBackend, doc, {
      session,
      location: this.location(file),
      base: at.base,
      ...(older !== undefined
        ? { baseHash: older }
        : this.remote
          ? { baseHash: at.baseHash ?? this.baseHash }
          : {}),
      savedAt: new Date().toISOString(),
    });
  }

  async discard(): Promise<void> {
    const draft = this.offered;
    if (!draft || !this.backend) return;
    const at = this.at;
    if (this.offeredFrom !== undefined) this.ignore(draft);
    else await this.drop([draft], at.base);
    if (at !== this.at) return;
    this.offered = undefined;
    this.draftProblem = undefined;
    await this.offerDraft();
  }

  private changed(): void {
    if (this.app.file === '') return;
    // Seen now, before later edits push the step out of the history.
    for (const taken of this.at.taken) this.track(taken);
    // An edit: what was said about another file has been read by now. A file that
    // was chosen before that was said does not show the person has read it.
    const unseen = this.app.late !== undefined && this.app.late.failures < this.app.failures;
    if (!unseen) this.dismissOpenFailure();
    // A failed or refused save stays visible until a save succeeds.
    if (this.state === 'saved' || this.state === 'unsaved' || this.restoredConflict) {
      const dirty = this.dirty;
      this.restoredConflict = dirty && this.older !== undefined;
      this.state = this.restoredConflict ? 'conflict' : dirty ? 'unsaved' : 'saved';
    }
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.keepDraft(), 400);
  }

  /**
   * Write or drop this tab's draft to match the design. Writes run one at a time.
   * False when there is unsaved work that could not be written.
   */
  keepDraft(): Promise<boolean> {
    clearTimeout(this.timer);
    const at = this.at;
    const written = this.writing.then(async () => {
      // The work of a file left behind was written before it was left.
      if (at !== this.at || this.app.file === '') return true;
      if (!this.backend) return !this.dirty;
      try {
        if (!this.dirty) {
          const own = at.own;
          at.own = undefined;
          if (own) await discardDesignDraft(this.backend, own.key, own.hash);
          return true;
        }
        const record = await this.draft(
          at,
          this.app.document,
          this.app.file,
          at.writer,
          this.older,
        );
        at.own = { key: record.key, hash: record.hash };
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

  /**
   * Remove records, after the writes before this, together with every other
   * record of the same work: openings after a restore each wrote one. `base` is
   * the saved design they were judged against.
   */
  private drop(
    records: ReadonlyArray<(Held & { key: string }) | undefined>,
    base: DesignDocument,
  ): Promise<unknown> {
    const done = this.writing.then(async () => {
      const backend = this.backend;
      const wanted = records.filter((record) => record !== undefined);
      const [first] = wanted;
      if (!backend || !first) return;
      const found = await recoverDrafts(backend, base, { location: first.location });
      const twins = found.drafts.filter((draft) =>
        wanted.some((record) => sameWork(record, draft)),
      );
      for (const record of new Map([...wanted, ...twins].map((r) => [r.key, r])).values())
        await discardDesignDraft(backend, record.key, record.hash);
    });
    this.writing = done.catch(() => undefined);
    return this.writing;
  }

  /**
   * Try again after a failure: save what is unsaved, or with nothing to save
   * ask the Studio again, and say so when that got no further. True when this
   * opened the first design, which the page has yet to fit in view.
   */
  async retry(): Promise<boolean> {
    // A second press while the first is still out would count twice.
    if (this.running) return false;
    return this.working(async () => {
      const before = this.what();
      // Taken back first, so that a second failure is shown and read out anew.
      this.app.withdraw(this.told);
      await this.save();
      const opened = this.away && !this.dirty ? await this.reach() : false;
      // Nothing was tried while a new design is being written.
      if (!this.away || this.app.busy) return opened;
      // A failure of another kind is told by its own notice: nothing is "still" so.
      const now = this.what();
      const known = this.counted === now;
      this.counted = now;
      // The Retry that found it counts as the first.
      if (now !== before) this.tries = 1;
      else {
        this.tries = known ? this.tries + 1 : 1;
        this.told = this.stillAway();
        this.app.message(this.told);
      }
      return opened;
    });
  }

  /** Tells one trouble from another: its kind, and the file it is about. */
  private what(): string {
    const trouble = this.trouble;
    if (!trouble) return '';
    return trouble.kind === 'stopped' ? trouble.kind : `${trouble.kind} ${trouble.problem.file}`;
  }

  /** What a Retry that got no further says, told apart from the time before. */
  private stillAway(): string {
    const count = this.tries;
    const first = count === 1;
    const trouble = this.trouble as Trouble;
    if (trouble.kind === 'stopped')
      return first ? t('stillStopped') : t('stillStoppedAgain', { count });
    if (trouble.kind === 'unlisted')
      return first ? t('stillUnlisted') : t('stillUnlistedAgain', { count });
    const { file } = trouble.problem;
    return first ? t('stillUnopened', { file }) : t('stillUnopenedAgain', { file, count });
  }

  private async reach(): Promise<boolean> {
    let first: string | undefined;
    try {
      first = await this.listing();
    } catch (error) {
      // Until there is a command to start the Studio again with, or it is
      // already known to have stopped, the folder is what could not be read.
      if ((this.restart || this.trouble?.kind === 'stopped') && this.failed(error)) return false;
      // No answer at all says nothing about a Studio that had stopped.
      if (this.app.file && error instanceof ApiError && error.code === 'TIMEOUT') return false;
      // Any other answer still comes from a Studio that is there. With no design
      // on the canvas, the page must go on offering a way to one.
      if (!this.app.file) {
        this.trouble = { kind: 'unlisted', problem: problemOf(error, '') };
        this.app.emit('selection');
        return false;
      }
    }
    // What failed stays up until the first design answers, so focus stays on it.
    if (!this.app.file && first !== undefined) return this.openFirst(first);
    this.back();
    if (this.state === 'failed') this.show('saved');
    else this.app.emit('selection');
    if (!this.app.file) this.app.announce(t('noFiles'));
    return false;
  }

  /** The Studio answers and nothing stands in the way. */
  private back(): void {
    this.trouble = undefined;
    this.counted = '';
    this.app.withdraw(this.told);
  }

  /** A request the Studio refused was still answered: it is there again. */
  private answered(error: unknown): void {
    if (this.trouble?.kind === 'stopped' && error instanceof ApiError) this.back();
  }

  save(): Promise<void> {
    if (this.app.readOnly) {
      this.app.message(t('cloudReadOnly'));
      return Promise.resolve();
    }
    // What a tool still holds is part of what is saved. A path too short to
    // keep stays on the canvas, and the person is told it is not in the file.
    const draft = this.app.draft;
    if (draft?.open() && !this.app.busy) {
      if (draft.keeps()) this.app.settle?.();
      else this.app.message(t('pathNotSaved'));
    }
    if (this.inFlight || this.app.busy || this.app.file === '' || !this.dirty)
      return this.inFlight ?? Promise.resolve();
    const sending = this.send(this.at).finally(() => {
      this.inFlight = undefined;
    });
    this.inFlight = sending;
    return sending;
  }

  private async send(at: Opening): Promise<void> {
    const file = this.app.file;
    const sent = this.app.document;
    const older = this.older;
    const held = at.taken.filter((taken) => this.holds(taken));
    this.restoredConflict = false;
    const unlocked = this.cloud
      ? Object.entries(at.base.nodes).flatMap(([id, node]) => {
          const next = sent.nodes[id];
          return next && ownLocks(node).some((aspect) => !ownLocks(next).includes(aspect))
            ? [id]
            : [];
        })
      : [];
    if (unlocked.length && !window.confirm(t('cloudUnlock', { count: unlocked.length }))) return;
    this.show('saving');
    try {
      const reply = await api<SaveReply>('api/save', {
        file,
        // Restored work of an older file is refused, as the file has moved on.
        baseRevision: older === undefined ? at.revision : 'stale',
        document: serializeDesign(sent),
        ...(this.cloud ? { cloudBase: this.cloud.revision, unlocked } : {}),
      });
      if (at !== this.at) return;
      this.back();
      if ('conflict' in reply || 'error' in reply) {
        // The draft is stored before the notice is shown: its buttons are
        // refused while the save is under way.
        await this.keepDraft();
        if (at !== this.at) return;
        if ('error' in reply)
          this.show('failed', { code: reply.error.code, detail: reply.error.message, file });
        else {
          this.changedElsewhere = reply.conflict.changed ?? [];
          this.frameChanged = reply.conflict.frame === true;
          this.restoredConflict = older !== undefined;
          this.show('conflict');
        }
      } else {
        const base = at.base;
        at.base = sent;
        at.baseHash = undefined;
        at.revision = reply.saved.revision;
        if (this.cloud && reply.saved.cloudRevision) {
          this.cloud.revision = reply.saved.cloudRevision;
          this.changedElsewhere = [];
          this.frameChanged = false;
        }
        at.taken = at.taken.filter((taken) => !held.includes(taken));
        this.dismissOpenFailure();
        await this.drop(
          held.filter((taken) => !taken.keep),
          base,
        );
        // "Saved" is only shown once the draft it replaces is gone.
        await this.keepDraft();
        // Edits made while the save was under way are still unsaved.
        this.show(this.dirty ? 'unsaved' : 'saved');
      }
    } catch (error) {
      await this.keepDraft();
      if (at !== this.at) return;
      if (!this.failed(error)) this.answered(error);
      this.show('failed', problemOf(error, file));
    }
  }

  /** `name` as a file of the folder, with the extension every design has. */
  static fileName(name: string): string {
    const trimmed = name.trim();
    return trimmed.endsWith(DESIGN_EXTENSION) ? trimmed : `${trimmed}${DESIGN_EXTENSION}`;
  }

  /** Write the design under a new name with a new id, and go on with that file. */
  async saveAs(name: string, asking?: Asking): Promise<boolean> {
    if (this.app.settle?.() === false) return false;
    return this.writeNew(Files.fileName(name), () => this.app.document, true, asking);
  }

  async create(name: string, asking?: Asking): Promise<boolean> {
    const file = Files.fileName(name);
    const title = file.slice(file.lastIndexOf('/') + 1, -DESIGN_EXTENSION.length);
    return this.writeNew(
      file,
      () => {
        // The design is named after its file, and a name has a limit.
        if (title.length > MAX_NAME)
          throw new ApiError('NAME_TOO_LONG', `${title.length} characters`);
        return emptyDesign('design-new', title);
      },
      false,
      asking,
    );
  }

  private async writeNew(
    file: string,
    doc: () => DesignDocument,
    replaces: boolean,
    asking?: Asking,
  ): Promise<boolean> {
    // A design still on its way would replace a new one, or have it dropped,
    // and would be saved in place of the one that was meant.
    if (this.loading || this.inFlight || this.reading) asking?.waiting();
    if (!replaces) await this.loading;
    while (this.inFlight || this.reading) await (this.inFlight ?? this.reading);
    if (asking?.withdrawn() || this.app.busy) return false;
    // Nothing is edited between sending the design and going on with the new file.
    this.app.busy = true;
    let settle = () => {};
    this.app.arriving = new Promise((resolve) => {
      settle = resolve;
    });
    this.show('saving');
    let sent = false;
    try {
      const document = serializeDesign(doc());
      sent = true;
      const reply = await api<SaveAsReply>('api/save-as', { file, document });
      if ('error' in reply) throw new ApiError(reply.error.code, reply.error.message);
      const left = this.at;
      const held = left.taken.filter((taken) => !taken.keep && this.holds(taken));
      const view = this.app.view;
      this.load(reply.saved);
      this.app.view = view;
      this.app.emit('view');
      this.made.push(file);
      if (!this.list.includes(file)) this.list = [...this.list, file].sort();
      // Its content is in the new file now. Read `own` after the writes before it.
      if (replaces) {
        await this.writing;
        if (left.own)
          await discardDesignDraft(this.backend as LocalBackend, left.own.key, left.own.hash);
        await this.drop(held, left.base);
      }
      this.app.emit('selection');
      return true;
    } catch (error) {
      if (!this.failed(error) && sent) this.answered(error);
      this.show(this.dirty ? 'failed' : 'saved', problemOf(error, file));
      return false;
    } finally {
      this.app.busy = false;
      this.app.arriving = undefined;
      settle();
    }
  }

  /** Read the file again. Unsaved work is kept as a draft and offered back. */
  async reload(): Promise<void> {
    await this.open(this.app.file);
  }

  /** Guides are how this browser shows a file, not part of the design. */
  private readGuides(file: string): Record<string, Guides> {
    try {
      const value = JSON.parse(
        localStorage.getItem(`ak-canvas-guides:${this.remote ? this.location(file) : file}`) ??
          '{}',
      ) as unknown;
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
      localStorage.setItem(
        `ak-canvas-guides:${this.remote ? this.location(this.app.file) : this.app.file}`,
        JSON.stringify(this.app.guides),
      );
    } catch {
      // Without storage the guides last as long as the page.
    }
  }
}
