/** The state of one open design and every change made to it. */
import { applyCommands } from '../../../design/commands/apply.js';
import { createDesignSession, type DesignSession } from '../../../design/commands/session.js';
import type { Command } from '../../../design/commands/types.js';
import { emptyDesign } from '../../../design/create.js';
import { createExpansionCache } from '../../../design/resolve.js';
import { nodeOf, parentIndex } from '../../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../../design/types.js';
import { usedAssets } from '../../image/asset-use.js';
import type { MeasureText, ResolvedLayout } from '../../layout/types.js';
import { type ResolvedScene, resolveScene } from '../../render/resolved.js';
import { createTextMeasurer } from '../../text/measure.js';
import type { FontRegistry } from '../../text/types.js';
import { followBoxCommands } from '../../vector/edit.js';
import type { Arranged } from '../model/arrange.js';
import { refitGroups } from '../model/refit.js';
import { normalizeSelection, toggleSelected } from '../model/selection.js';
import type { Guides } from '../model/snap.js';
import type { View } from '../model/view.js';
import { uncommitted } from './dom.js';
import { plain } from './errors.js';
import { engineRefusal } from './features/engine.js';
import { fontsFor } from './fonts.js';
import { type MessageKey, t } from './i18n.js';

export type Workspace = 'design' | 'graphics';
export type Tool = 'select' | 'hand' | (string & {});
export type Change = 'document' | 'selection' | 'view' | 'ui';

const REFUSALS: Record<string, MessageKey> = {
  inFlow: 'refusedInFlow',
  differentParents: 'refusedParents',
  locked: 'refusedLocked',
  nothing: 'refusedNothing',
  notGroup: 'refusedNotGroup',
  wouldMove: 'refusedWouldMove',
  needThree: 'refusedThree',
};

/** How a step of the history is called, by the label it was made with. */
const CHANGES: Record<string, string> = {
  add: 'changeAdd',
  duplicate: 'changeAdd',
  delete: 'changeDelete',
  move: 'changeMove',
  order: 'changeOrder',
  reorder: 'changeOrder',
  align: 'changeAlign',
  distribute: 'changeAlign',
  group: 'changeGroup',
  ungroup: 'changeGroup',
  text: 'changeText',
  import: 'changeImport',
  layout: 'changeLayout',
  detach: 'changeLayout',
  visibility: 'changeVisibility',
  lock: 'changeLock',
  Restore: 'changeRestore',
  draw: 'changeDraw',
  points: 'changePoints',
  shape: 'changeShape',
  convert: 'changeShape',
  style: 'changePaint',
  crop: 'changePicture',
  replace: 'changePicture',
  alt: 'changePicture',
  library: 'library.change',
};

/**
 * Removals for the pictures a batch leaves unused, so that they leave the file
 * in the same undo step as their last layer.
 */
function orphaned(doc: DesignDocument, batch: readonly Command[]): Command[] {
  const unlinks = batch.some(
    (c) => c.type === 'delete' || (c.type === 'set' && c.props.asset !== undefined),
  );
  if (!unlinks || !doc.assets) return [];
  const after = applyCommands(doc, batch);
  if (!after.ok) return [];
  const before = usedAssets(doc);
  const now = usedAssets(after.document);
  return Object.entries(after.document.assets ?? {})
    .filter(([id, asset]) => asset.mime.startsWith('image/') && before.has(id) && !now.has(id))
    .map(([id]) => ({ type: 'setAsset', id, asset: null }));
}

/** How long something is waited for before the page says so. */
export const SLOW_AFTER = 400;

/** Why a chosen file is no longer added to the design it was chosen for. */
export type Gone = 'reloaded' | 'elsewhere' | 'stopped';

/**
 * A file that lands after a design was on its way at any time since it was
 * chosen, whether it waited for that design or was still being read when it
 * failed to arrive. Its edit is not one the person makes now, so it answers
 * nothing on screen and takes nothing they have taken up since.
 */
export interface Late {
  /** How many failures to open a design had been shown when the file was chosen. */
  failures: number;
  /** What was selected then. */
  chosen: string;
  /** How many layers late files had been given the selection by then. */
  after: number;
}

/** What has become of the design a choice was made over. */
export interface Watch {
  (): Promise<Gone | undefined>;
  /** Set once the choice is known to be answered late. */
  late(): Late | undefined;
}

export class App {
  readOnly = false;
  file = '';
  session!: DesignSession;
  fontTables: Array<[string, string]> = [];
  fonts!: FontRegistry;
  measure!: MeasureText;
  scene!: ResolvedScene;
  selection: string[] = [];
  /** The container the user has entered; `null` is the canvas. */
  scope: string | null = null;
  view: View = { zoom: 1, panX: 0, panY: 0 };
  tool: Tool = 'select';
  workspace: Workspace = 'design';
  snapping = true;
  /** Per frame id, in the frame's own box; `''` holds those of the canvas. */
  guides: Record<string, Guides> = {};
  /** Edits wait while a save that replaces the document is under way. */
  busy = false;
  /** Designs read into the page: all of them, and those that replaced another file. */
  readonly reads = { all: 0, others: 0 };
  private coming: Promise<void> | undefined;
  /** How many designs have set out to arrive. */
  private setOut = 0;
  /** Set once a chosen file has waited for that long enough to be told. */
  slowWait = false;
  /** Gives up each chosen file that is waiting for it. */
  private readonly waits = new Set<() => void>();
  /** Commits what a tool still holds, before the design is saved or left. */
  settle: (() => boolean) | undefined;
  /** A tool holding unfinished work: undo takes it back piece by piece first. */
  draft: { open(): boolean; keeps(): boolean; takeBack(): void; discard(): void } | undefined;
  /** A layer that is selected only because it was just added, not by the person. */
  added: string | null = null;
  /** How many times a design could not be opened and the page said why. */
  failures = 0;
  /** Set while a late file's edit is applied. */
  late: Late | undefined;
  /** The selection the last late file left, and how many had left one by then. */
  private placed = { selection: '', count: 0 };
  /** Whether a pointer is pressed on the canvas; the gestures say. */
  pointing: () => boolean = () => false;
  /** The files left out of what was added, listed until the list is closed. */
  refused = '';
  /** The path layer whose points are being edited. */
  shaping: string | undefined;
  /** The picture layer whose crop is being edited. */
  cropping: string | undefined;
  /** The text layer being edited in place. */
  editing: string | undefined;
  private listeners: Array<(change: Change) => void> = [];
  private say: (text: string) => void = () => undefined;

  constructor() {
    // Until a file is open there is an empty design, which nothing can edit.
    this.load('', emptyDesign('design-none', 'none'), []);
  }

  /** Settles when the design being read, or written under a new name, is done. */
  get arriving(): Promise<void> | undefined {
    return this.coming;
  }
  set arriving(design: Promise<void> | undefined) {
    if (design) this.setOut += 1;
    this.coming = design;
  }

  get document(): DesignDocument {
    return this.session.document;
  }
  get layout(): ResolvedLayout {
    return this.scene.layout;
  }

  on(listener: (change: Change) => void): void {
    this.listeners.push(listener);
  }
  onMessage(say: (text: string) => void): void {
    this.say = say;
  }
  emit(change: Change): void {
    for (const listener of this.listeners) listener(change);
  }
  /** The last thing said, kept for whoever has to say it again later. */
  said = '';
  message(text: string): void {
    this.said = text;
    this.say(text);
  }
  /** Take back what was said, unless something else has been said since. */
  withdraw(text: string): void {
    if (text && this.said === text) this.message('');
  }

  load(file: string, doc: DesignDocument, fontTables: Array<[string, string]>): void {
    this.file = file;
    this.fontTables = fontTables;
    this.session = createDesignSession(doc);
    this.selection = [];
    this.scope = null;
    this.editing = undefined;
    this.shaping = undefined;
    this.cropping = undefined;
    // Nothing kept for the last design can be used again; let go of it.
    this.expansions.kept.clear();
    this.resolve();
  }

  /** Instances expanded once, for as long as what they draw stays the same. */
  private readonly expansions = createExpansionCache();

  /**
   * Remember the open design, for a choice that is answered later. What it
   * returns first waits for a design on its way, as that may yet fail and leave
   * this one open, and then says what has become of this one: nothing while it
   * is still the one open, and otherwise whether it was read again, another took
   * its place, or the person stopped the wait.
   */
  keepWatch(): Watch {
    const file = this.file;
    const { all, others } = this.reads;
    const late = { failures: this.failures, chosen: this.selected(), after: this.placed.count };
    let stopped = false;
    const coming = this.arriving !== undefined;
    const setOut = this.setOut;
    const gone = async (): Promise<Gone | undefined> => {
      while (!stopped && this.arriving) {
        stopped = !(await this.waitFor(this.arriving));
      }
      if (stopped) return 'stopped';
      if (this.file !== file || this.reads.others !== others) return 'elsewhere';
      return this.reads.all !== all ? 'reloaded' : undefined;
    };
    return Object.assign(gone, {
      late: () => (coming || this.setOut !== setOut ? late : undefined),
    });
  }

  private selected(): string {
    return JSON.stringify([this.scope, this.selection]);
  }

  /**
   * Whether a file that lands now may move the selection, going by what the
   * person is doing with it. Never while they press on the canvas or have typed
   * something they have not committed, as both act on what is selected. A late
   * file must also leave alone a selection made since it was chosen, and editing
   * on the canvas.
   */
  private maySelect(late: Late | undefined): boolean {
    if (this.pointing() || uncommitted()) return false;
    if (!late) return true;
    if (
      this.editing !== undefined ||
      this.cropping !== undefined ||
      this.shaping !== undefined ||
      (this.tool !== 'select' && this.tool !== 'hand')
    )
      return false;
    const now = this.selected();
    // What an earlier file of the same wait selected is not the person's choice.
    return now === late.chosen || (this.placed.count > late.after && now === this.placed.selection);
  }

  /** Select a layer a file has just made, if it may, and say whether it did. */
  takeUp(id: string, late: Late | undefined): boolean {
    if (!this.maySelect(late)) return false;
    this.reveal(id);
    if (late) this.placed = { selection: this.selected(), count: this.placed.count + 1 };
    return true;
  }

  /** No file that is waiting for a design is added after this. */
  stopWaiting(): void {
    for (const stop of [...this.waits]) stop();
  }

  /** True once `settled` has, false when the wait is stopped first. */
  private waitFor(settled: Promise<void>): Promise<boolean> {
    return new Promise((resolve) => {
      const told = (slow: boolean) => {
        if (this.slowWait === slow) return;
        this.slowWait = slow;
        this.emit('selection');
      };
      const timer = window.setTimeout(() => told(true), SLOW_AFTER);
      const end = (waited: boolean) => {
        if (!this.waits.delete(stop)) return;
        clearTimeout(timer);
        if (!this.waits.size) told(false);
        resolve(waited);
      };
      const stop = () => end(false);
      this.waits.add(stop);
      void settled.then(() => end(true));
    });
  }

  /** Lay out and set the text of `doc`. */
  resolved(doc: DesignDocument): ResolvedScene {
    return resolveScene(doc, this.fonts, this.expansions);
  }

  private resolve(): void {
    this.fonts = fontsFor(this.document, this.fontTables);
    this.measure = createTextMeasurer(this.document, this.fonts);
    this.scene = this.resolved(this.document);
    const doc = this.document;
    this.selection = this.selection.filter((id) => nodeOf(doc, id));
    if (this.scope !== null && !nodeOf(doc, this.scope)) this.scope = null;
    this.emit('document');
  }

  node(id: string): DesignNode | undefined {
    return nodeOf(this.document, id);
  }

  select(ids: readonly string[]): void {
    this.added = null;
    this.selection = normalizeSelection(this.document, ids);
    this.emit('selection');
  }
  toggle(id: string): void {
    this.select(toggleSelected(this.selection, id));
  }
  /** Select one layer and enter whatever holds it, as a click in the layers panel does. */
  reveal(id: string): void {
    this.scope = parentIndex(this.document).get(id) ?? null;
    this.select([id]);
  }
  enter(id: string | null): void {
    this.scope = id;
    this.selection = [];
    this.emit('selection');
  }
  /** Step out of the selection or the container; false when there was neither. */
  leave(): boolean {
    if (this.scope === null) {
      const had = this.selection.length > 0;
      this.select([]);
      return had;
    }
    const left = this.scope;
    this.scope = parentIndex(this.document).get(left) ?? null;
    this.select([left]);
    return true;
  }

  /**
   * One batch is one undo step; batches of one `gesture` join into one until
   * `endGesture`. Returns whether it was applied.
   */
  run(
    commands: readonly Command[],
    { late, ...options }: { gesture?: string; label?: string; late?: Late | undefined } = {},
  ): boolean {
    if (this.readOnly) {
      this.message(t('cloudReadOnly'));
      return false;
    }
    if (this.busy || this.file === '' || commands.length === 0) return false;
    // What was said about the last attempt no longer holds, unless the person
    // made no new one.
    if (!late) this.message('');
    // A path keeps its points in its own size, so a new size brings new points.
    const followed = followBoxCommands(this.document, [...commands]);
    if (!followed.ok) {
      this.message(engineRefusal(followed.code));
      return false;
    }
    const batch = this.fitted(followed.commands);
    const result = this.session.apply([...batch, ...orphaned(this.document, batch)], options);
    if (!result.ok) {
      const bounds = result.diagnostics?.find((found) => found.code === 'DESIGN_BOUNDS');
      this.message(
        result.code === 'LOCKED'
          ? this.lockedBy(commands)
          : bounds
            ? plain({ code: bounds.code, detail: bounds.message, file: this.file })
            : result.message,
      );
      return false;
    }
    this.late = late;
    this.resolve();
    this.late = undefined;
    if (followed.notes.length) this.message(followed.notes.join(' '));
    return true;
  }

  /** Which layer's lock stands in the way of these commands. */
  private lockedBy(commands: readonly Command[]): string {
    const parents = parentIndex(this.document);
    for (const command of commands)
      for (let id = (command as { id?: string }).id; id; id = parents.get(id) ?? undefined) {
        const node = this.node(id);
        if (node?.locks && Object.values(node.locks).some(Boolean))
          return t('lockedNamed', { name: node.name || id });
      }
    return t('refusedLocked');
  }

  /** The batch, with the commands that keep the groups around it fitted. */
  private fitted(commands: readonly Command[]): Command[] {
    const made = refitGroups(this.document, commands, this.measure);
    if (made.held) this.message(t('groupKept'));
    return made.commands;
  }

  /** The session as the text editor writes to it: its batches keep groups fitted too. */
  get writer(): DesignSession {
    const { session } = this;
    return Object.create(session, {
      document: { get: () => session.document },
      apply: {
        value: (commands: readonly Command[], options?: Parameters<DesignSession['apply']>[1]) =>
          this.readOnly
            ? { ok: false, code: 'LOCKED', message: t('cloudReadOnly') }
            : session.apply(this.fitted(commands), options),
      },
    }) as DesignSession;
  }

  /** Apply what an arranging helper made, or say why it made nothing. */
  arrange(arranged: Arranged, options: { gesture?: string; label?: string } = {}): boolean {
    if (arranged.ok) return this.run(arranged.commands, options);
    this.message(
      arranged.message === 'locked'
        ? this.lockedBy(this.selection.map((id) => ({ type: 'delete', id }) as Command))
        : t(REFUSALS[arranged.message] ?? 'refusedNothing'),
    );
    return false;
  }

  /** The text editor stores through the session itself; show what it did. */
  stored(): void {
    this.resolve();
  }

  endGesture(): void {
    this.session.endGesture();
  }
  /** Said to a screen reader; the shell provides it. */
  announce: (text: string) => void = () => {};

  /** Where the selection is now, as the fields of the inspector give it. */
  placement(): string {
    const [id, ...more] = this.selection;
    const shown = id === undefined ? undefined : this.layout.nodes.get(id);
    if (!shown) return '';
    if (more.length) return t('movedMany', { count: this.selection.length });
    const round = (value: number) => Math.round(value * 100) / 100;
    return t('movedTo', { x: round(shown.x), y: round(shown.y) });
  }

  /**
   * Apply a batch exactly as it was previewed, without the refitting that edits
   * made by hand get, so that the Studio and the command line write the same
   * design. One undo step.
   */
  runExact(commands: readonly Command[], label: string): boolean {
    if (this.readOnly) {
      this.message(t('cloudReadOnly'));
      return false;
    }
    if (this.busy || this.file === '' || commands.length === 0) return false;
    this.message('');
    const result = this.session.apply([...commands], { label });
    if (!result.ok) {
      this.message(result.code === 'LOCKED' ? t('refusedLocked') : result.message);
      return false;
    }
    this.resolve();
    return true;
  }

  undo(): void {
    if (this.draft?.open()) {
      this.draft.takeBack();
      return;
    }
    this.step('undone', this.session.undoStack.at(-1)?.label, () => this.session.undo());
  }
  redo(): void {
    this.step('redone', this.session.redoStack.at(-1)?.label, () => this.session.redo());
  }

  private step(said: 'undone' | 'redone', label: string | undefined, take: () => unknown): void {
    if (this.busy || this.readOnly || !take()) return;
    this.resolve();
    const what = t(CHANGES[label ?? ''] ?? 'changeOther');
    this.announce([t(said, { what }), this.placement()].filter(Boolean).join('. '));
  }

  /** A node id no layer has yet. */
  freshId(prefix: string): string {
    let n = 1;
    while (this.document.nodes[`${prefix}-${n}`]) n += 1;
    return `${prefix}-${n}`;
  }
}
