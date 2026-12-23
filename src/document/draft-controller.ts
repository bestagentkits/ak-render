/**
 * Autosave for an editable page: debounced draft writes, an honest status,
 * and tab awareness.
 *
 * Each tab session writes its own draft record, about a second after the
 * last change, so two tabs never overwrite each other's work. Tabs announce
 * themselves on a channel (BroadcastChannel in the page): a second tab on the
 * same file makes the status say so, and the person decides which draft to
 * keep. The status never says the file was updated, because a draft lives in
 * this browser only.
 *
 * Timers, the clock, storage and the channel are injected, so the controller
 * runs the same in a page and in unit tests.
 */

import type { JsonValue } from '../json.js';
import { specHash } from '../spec/spec-hash.js';
import { draftKeyOf, type LocalBackend, storageFailure, writeDraft } from './local-history.js';

export type DraftState =
  /** Nothing to keep: the content equals the file. */
  | 'clean'
  /** A change waits for the debounce. */
  | 'pending'
  /** The latest change is stored in this browser. */
  | 'saved'
  /** The last write failed; the work is still open in this tab. */
  | 'failed'
  /** This browser keeps no drafts (storage refused or unavailable). */
  | 'unavailable';

export interface DraftStatus {
  state: DraftState;
  /** ISO time of the last stored write. */
  savedAt?: string;
  /** Why the last write failed, or why storage is unavailable. */
  reason?: 'quota' | 'blocked' | 'error';
  /** Other tabs that have this file open now. */
  otherTabs: number;
  /** Another tab on this file has unsaved changes too. */
  conflict: boolean;
  /** The latest content has problems to fix: it is kept as a draft, never saved or published. */
  invalid?: boolean;
}

export interface DraftChannel {
  post(message: DraftMessage): void;
  listen(handler: (message: DraftMessage) => void): void;
  close(): void;
}

export interface DraftMessage {
  type: 'hello' | 'here' | 'draft' | 'bye' | 'dropped';
  session: string;
  location: string;
  dirty?: boolean;
  /** The draft record a `dropped` message is about. */
  key?: string;
}

/** The record a restore loaded, as it was then. */
export interface AdoptedDraft {
  session: string;
  savedAt: string;
  hash: string;
}

/** Storage read at once, as a page about to close needs. */
export type DraftMarks = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const MARK = 'ak-render:draft-held:';

export interface DraftControllerOptions {
  /** Null when the browser keeps no drafts; the status is then `unavailable`. */
  backend: LocalBackend | null;
  /** Why `backend` is null. */
  unavailableReason?: 'blocked' | 'error';
  documentId: string;
  location: string;
  session: string;
  /** `specHash` of the file's spec. */
  baseHash: string;
  /** The owner's revision id of that spec, when a program owns the document. */
  base?: string;
  delay?: number;
  maxWait?: number;
  clock?: () => string;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  channel?: DraftChannel | null;
  onStatus?: (status: DraftStatus) => void;
  /**
   * Notes each stored draft where it can be read synchronously. Clearing site
   * data takes the note with the draft, so a missing note means unsure.
   */
  marks?: DraftMarks;
  /** The file's name, kept with each draft. */
  name?: string;
  /** Whether the tab that wrote a draft is still open; undefined when unknown. */
  tabOpen?: (session: string) => Promise<boolean | undefined>;
}

export interface DraftController {
  /**
   * The editor content changed. Content with problems to fix (`invalid`) is
   * kept as a draft too, marked so, so a crash never loses it.
   */
  change(spec: JsonValue, options?: { invalid?: boolean }): void;
  /** Write the pending change now (page hide, before a restore). */
  flush(): Promise<void>;
  /**
   * A recovered draft now continues in this tab. Once this tab has stored the
   * work under its own key, the old record is removed, but only while it still
   * holds what was loaded and its tab is known to be closed. Otherwise it
   * stays: an extra draft is better than a lost one.
   */
  adopt(key: string, loaded: AdoptedDraft): void;
  /** Look for this tab's record again; write it anew if it has gone. */
  verify(): Promise<void>;
  /**
   * The file now holds `baseHash` (it was saved). Drafts compare against it
   * from here on; this tab's draft goes once the content matches it.
   */
  rebase(baseHash: string, base?: string): void;
  /** What the content in the editor was built on, as each draft records it. */
  basis(): { baseHash: string; base?: string };
  /**
   * The content now comes from an older draft, or (with no argument) from the
   * current file again. Drafts keep the older basis, so a later open still
   * knows the words were typed on something else.
   */
  builtOn(basis?: { baseHash: string; base?: string }): void;
  /** Delete a draft record by key, on the person's request. */
  discard(key: string): Promise<boolean>;
  status(): DraftStatus;
  /** Whether the latest content can be promised to be in storage right now. */
  held(): boolean;
  /** This tab's draft key. */
  readonly key: string;
  dispose(): void;
}

export const DRAFT_DELAY_MS = 1000;
/** Changes that never pause are still written this long after the first one. */
export const DRAFT_MAX_WAIT_MS = 3000;

export function createDraftController(options: DraftControllerOptions): DraftController {
  const delay = options.delay ?? DRAFT_DELAY_MS;
  const maxWait = options.maxWait ?? DRAFT_MAX_WAIT_MS;
  const clock = options.clock ?? (() => new Date().toISOString());
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const backend = options.backend;
  const key = draftKeyOf(options.documentId, options.location, options.session);
  const others = new Map<string, boolean>();
  const adopted = new Map<string, AdoptedDraft>();

  let status: DraftStatus = {
    state: backend === null ? 'unavailable' : 'clean',
    ...(backend === null ? { reason: options.unavailableReason ?? 'blocked' } : {}),
    otherTabs: 0,
    conflict: false,
  };
  let baseHash = options.baseHash;
  let base = options.base;
  /** Set while the content continues a draft made on something older. */
  let older: { baseHash: string; base?: string } | undefined;
  const basis = () => older ?? { baseHash, ...(base === undefined ? {} : { base }) };
  let latest: JsonValue | null = null;
  let latestHash = '';
  let latestInvalid = false;
  let dirty = false;
  let timer: unknown = null;
  /** Runs from the first change not yet written; the debounce restarts, this does not. */
  let deadline: unknown = null;
  let writing: Promise<void> | null = null;
  let stored = false;
  let disposed = false;

  const emit = (next: { [K in keyof DraftStatus]?: DraftStatus[K] | undefined }) => {
    const merged: Record<string, unknown> = { ...status, ...next };
    for (const field of Object.keys(merged)) if (merged[field] === undefined) delete merged[field];
    status = merged as unknown as DraftStatus;
    const otherDirty = [...others.values()].some(Boolean);
    status.otherTabs = others.size;
    status.conflict = dirty && otherDirty;
    options.onStatus?.({ ...status });
  };

  /** Set the note for a draft, or drop it with no hash. */
  function note(draft: string, hash?: string): void {
    try {
      if (hash === undefined) options.marks?.removeItem(MARK + draft);
      else options.marks?.setItem(MARK + draft, hash);
    } catch {
      // Refused storage: the draft is then never promised.
    }
  }

  const channel = options.channel ?? null;
  const say = (type: DraftMessage['type'], about?: string) =>
    channel?.post({
      type,
      session: options.session,
      location: options.location,
      dirty,
      ...(about === undefined ? {} : { key: about }),
    });
  channel?.listen((message) => {
    // Any copy of the document may remove a record, so this comes first.
    if (message.type === 'dropped') {
      if (message.key === key) void verify();
      return;
    }
    if (message.session === options.session || message.location !== options.location) return;
    if (message.type === 'bye') others.delete(message.session);
    else others.set(message.session, message.dirty === true);
    if (message.type === 'hello') say('here');
    emit({});
  });
  say('hello');

  async function write(): Promise<void> {
    if (backend === null || latest === null) return;
    const spec = latest;
    const hash = latestHash;
    const invalid = latestInvalid;
    try {
      if (!dirty) {
        if (stored) await backend.delete('drafts', key);
        note(key);
        stored = false;
        await dropAdopted();
        // Changed again while the record was going: that write is still due.
        if (latestHash !== hash) return;
        emit({ state: 'clean', savedAt: undefined, reason: undefined, invalid: undefined });
        return;
      }
      const savedAt = clock();
      await writeDraft(
        backend,
        {
          documentId: options.documentId,
          location: options.location,
          session: options.session,
          ...basis(),
          spec,
          invalid,
          savedAt,
          ...(options.name === undefined ? {} : { name: options.name }),
        },
        hash,
      );
      stored = true;
      note(key, hash);
      await dropAdopted();
      // Kept means the newest content: anything newer is still pending, queued
      // behind this write or waiting for its timer.
      const newest = timer === null && latestHash === hash && latestInvalid === invalid;
      emit({ state: newest ? 'saved' : 'pending', savedAt, reason: undefined, invalid });
      say('draft');
    } catch (error) {
      emit({ state: 'failed', reason: storageFailure(error) });
    }
  }

  async function dropAdopted(): Promise<void> {
    if (backend === null) return;
    for (const [other, loaded] of adopted) {
      if (other === key) continue;
      const closed =
        !others.has(loaded.session) && (await options.tabOpen?.(loaded.session)) === false;
      // One transaction, so a write that lands meanwhile is never removed.
      if (closed && backend.deleteIf !== undefined) {
        const unchanged = (value: unknown) => {
          const record = value as Partial<AdoptedDraft> | undefined;
          return record?.savedAt === loaded.savedAt && record.hash === loaded.hash;
        };
        if (await backend.deleteIf('drafts', other, unchanged)) {
          note(other);
          say('dropped', other);
        }
      }
      adopted.delete(other);
    }
  }

  async function verify(): Promise<void> {
    if (backend === null || !stored || disposed) return;
    try {
      const found = (await backend.get('drafts', key)) as { hash?: unknown } | undefined;
      if (found !== undefined) {
        // The note can be cleared by itself; the record is what it vouches for.
        if (found.hash === latestHash) note(key, latestHash);
        return;
      }
    } catch (error) {
      emit({ state: 'failed', reason: storageFailure(error) });
      return;
    }
    stored = false;
    note(key);
    if (latest !== null && dirty) controller.change(latest, { invalid: latestInvalid });
  }

  function stopTimers(): void {
    if (timer !== null) clearTimer(timer);
    if (deadline !== null) clearTimer(deadline);
    timer = null;
    deadline = null;
  }

  function run(): Promise<void> {
    stopTimers();
    const next = (writing ?? Promise.resolve()).then(write);
    writing = next.finally(() => {
      if (writing === next) writing = null;
    });
    return next;
  }

  const controller: DraftController = {
    key,
    verify,
    change(spec, changeOptions) {
      if (disposed) return;
      latest = spec;
      latestHash = specHash(spec);
      latestInvalid = changeOptions?.invalid === true;
      const wasDirty = dirty;
      dirty = latestHash !== baseHash;
      if (wasDirty !== dirty) say('draft');
      if (backend === null) {
        emit({});
        return;
      }
      if (timer !== null) clearTimer(timer);
      timer = setTimer(() => void run(), delay);
      deadline ??= setTimer(() => void run(), maxWait);
      emit({ state: dirty || stored ? 'pending' : 'clean' });
    },
    async flush() {
      if (timer !== null) {
        await run();
      } else if (writing !== null) await writing;
    },
    basis,
    builtOn(next) {
      older = next;
    },
    rebase(next, revision) {
      baseHash = next;
      base = revision;
      older = undefined;
      if (latest !== null) this.change(latest, { invalid: latestInvalid });
    },
    adopt(other, loaded) {
      adopted.set(other, loaded);
    },
    async discard(other) {
      if (backend === null) return false;
      try {
        await backend.delete('drafts', other);
        note(other);
        adopted.delete(other);
        if (other === key) stored = false;
        else say('dropped', other);
        return true;
      } catch (error) {
        emit({ state: 'failed', reason: storageFailure(error) });
        return false;
      }
    },
    status: () => ({ ...status }),
    held() {
      if (status.state !== 'saved') return false;
      if (options.marks === undefined) return true;
      try {
        return options.marks.getItem(MARK + key) === latestHash;
      } catch {
        return false;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopTimers();
      say('bye');
      channel?.close();
    },
  };
  return controller;
}
