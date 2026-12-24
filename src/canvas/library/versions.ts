/**
 * Taking a library into a design and moving it to another release. A plan is a
 * preview and the commands that carry it out: nothing changes until they are
 * applied, and they are one batch, so one undo.
 */
import { applyCommands } from '../../design/commands/apply.js';
import type { Command, CommandError, LockViolation } from '../../design/commands/types.js';
import { isTokenRef } from '../../design/dependencies.js';
import type { DesignDiagnostic } from '../../design/diagnostics.js';
import { faceKey } from '../../design/font-faces.js';
import { createPathResolver } from '../../design/instance-paths.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { resolveToken } from '../../design/resolve.js';
import { childIds, nodeOf, subtreeIds } from '../../design/tree.js';
import {
  type Asset,
  type DesignDocument,
  type DesignNode,
  type InstanceNode,
  type LibraryLicense,
  type LibraryNotice,
  type LibraryUse,
  LOCK_ASPECTS,
  type Locks,
  type Token,
  type TokenType,
} from '../../design/types.js';
import { jsonEqual } from '../../spec/json-patch.js';
import { affectedBetween } from './affected.js';
import { type Inlined, inlineTokens, unclashAliases } from './clashes.js';
import { type Embedded, embeddedId, embedLibrary } from './embed.js';
import { fontsNotSupplied } from './fonts.js';
import { freeTakenIds } from './free-ids.js';
import { componentHash, hashOf, holdsFileId } from './hashes.js';
import { makeRoom, rewrite, swapTrees } from './moves.js';
import { type OverrideRef, reconcile, sideOf } from './reconcile.js';
import { assetNames, namesAsset, stillNamed } from './references.js';
import type { Library } from './types.js';

export type EntryKind = 'component' | 'token' | 'asset' | 'font';
export interface Entry {
  kind: EntryKind;
  id: string;
}
export interface Missing extends Entry {
  reason: 'removed-from-library' | 'not-in-library' | 'required-token' | 'font-not-supplied';
}

/** The terms of a release, as far as it states them. */
export interface Terms {
  spdx?: string;
  name?: string;
  holder?: string;
}

export interface LibraryPreview {
  id: string;
  /** The library's own name, when it gives one. */
  name?: string;
  action: 'add' | 'update' | 'rollback' | 'none';
  from?: number;
  to: number;
  sha256: string;
  /** The release number is unchanged and the content is not. */
  republished: boolean;
  changed: { added: Entry[]; modified: Entry[]; removed: Entry[] };
  /** Instances on the canvas that look different or hold different overrides. */
  affectedInstances: string[];
  instances: number;
  overrides: { kept: OverrideRef[]; orphaned: OverrideRef[]; restored: OverrideRef[] };
  missing: Missing[];
  /** Taken from the library, then edited here, and changed by this release. */
  localEdits: Entry[];
  /** Tokens the design already has under that name with another value; its own stay. */
  conflicts: string[];
  /** `declared` is false without a licence identifier or name; `was` when the terms differ. */
  license: Terms & { declared: boolean; was?: Terms };
  /** Content the library carries under another library's terms. */
  notices: LibraryNotice[];
  /** The design's mode, when this library no longer has it though it did. */
  droppedMode?: string;
  /** Tokens that lose their value in the dropped mode and use their own. */
  fallbackTokens?: string[];
  /** Whether applying leaves the design in no mode, as nothing else defines it. */
  modeCleared?: boolean;
  /** The mode an earlier release cleared, which going back chooses again. */
  restoredMode?: string;
  /** Fonts of the library left out because the design keeps its own for that face. */
  keptFonts: string[];
  /** Arriving values written as literals, so the design's own tokens stay as they are. */
  inlined: Inlined[];
  /** Tokens a rollback leaves as they are, because the value they replaced is not recorded. */
  unreturned: string[];
  /** Links dropped because the layer they opened is not in this release. */
  unlinked: Array<{ definition?: string; layer: string; target: string }>;
  /** Why a rollback is an ordinary change and not an exact return. */
  inexact: Array<'older-than-record' | 'take-tokens'>;
  /** What the ids and paths above are called, where something has a name. */
  names: Record<string, string>;
}

export interface PlanOptions {
  /** Root component ids of the library to take; all when absent on a first use. */
  components?: string[];
  /** Replace definitions, tokens and assets that were edited in the design. */
  discardLocalEdits?: boolean;
  /** Take the library's token where the design has its own of that name. */
  takeTokens?: boolean;
  /** Move to an older release, or back to the one held before. */
  rollback?: boolean;
  /** Keep the design's font where the library has another file for the same face. */
  keepFonts?: boolean;
}

export type PlanError =
  | 'PINNED'
  | 'OLDER_RELEASE'
  | 'REPUBLISHED'
  | 'NOT_PREVIOUS'
  | 'NOT_OLDER'
  | 'FONT_CONFLICT'
  | 'ORPHANS_FULL'
  | 'LOCAL_EDITS'
  | 'ID_TAKEN'
  | 'NOT_IN_USE'
  | 'LOCKED'
  | 'INVALID';

export type Over = 'layers' | 'depth' | 'file' | 'modes' | 'tokens' | 'assets' | 'assetBytes';

export interface Plan {
  preview: LibraryPreview;
  /** Empty when there is nothing to do, or when `blocked`. */
  commands: Command[];
  /** Why the commands cannot be applied as asked. */
  blocked?: {
    code: PlanError;
    /**
     * Says what is in the way and the step that works, in English and with the
     * options of the command line. A caller with its own words uses the fields.
     */
    message: string;
    /** The locks that stand in the way. */
    locked?: LockViolation[];
    /** The layer or file of the design whose id the library also uses. */
    taken?: { kind: 'component' | 'asset'; id: string };
    /**
     * Tokens the library needs and the design does not have; `has` is the type
     * of the design's token of that name, when it has one of another type.
     */
    needs?: Array<{ name: string; type: TokenType; has?: TokenType }>;
    /** Which limit of a design the result would be over. */
    over?: Over;
    /** What the first problem of an invalid result is about. */
    subject?: { kind: 'layer' | 'token' | 'asset'; id: string };
    instances?: string[];
    font?: string;
    /** The option that makes this plan apply, where one does. */
    step?: 'takeTokens' | 'keepTokens';
  };
  /** The design after the commands, when they apply. */
  document?: DesignDocument;
}

function terms(license: LibraryLicense | undefined): Terms {
  const { spdx, name, holder } = license ?? {};
  return {
    ...(spdx ? { spdx } : {}),
    ...(name ? { name } : {}),
    ...(holder ? { holder } : {}),
  };
}

function licenceOf(library: Library, held: LibraryUse | undefined): LibraryPreview['license'] {
  const now = terms(library.license);
  const was = held && terms(held.license);
  return {
    declared: Boolean(now.spdx || now.name),
    ...now,
    ...(was && !jsonEqual(was, now) ? { was } : {}),
  };
}

/** The components a selection needs: itself and the ones its instances show. */
function closure(embedded: Embedded, wanted: readonly string[]): string[] {
  const doc = { children: embedded.roots, nodes: embedded.nodes } as unknown as DesignDocument;
  const roots = new Set(embedded.roots);
  const owner = new Map<string, string>();
  for (const root of embedded.roots) for (const id of subtreeIds(doc, root)) owner.set(id, root);
  const found = new Set<string>();
  const stack = wanted.filter((id) => roots.has(id));
  while (stack.length > 0) {
    const root = stack.pop() as string;
    if (found.has(root)) continue;
    found.add(root);
    for (const id of subtreeIds(doc, root)) {
      const node = nodeOf(doc, id);
      if (node?.type !== 'instance') continue;
      const next = owner.get((node as InstanceNode).component);
      if (next) stack.push(next);
    }
  }
  return embedded.roots.filter((id) => found.has(id));
}

const lockSet = (...sets: Array<Locks | undefined>): Locks =>
  Object.fromEntries(
    LOCK_ASPECTS.filter((aspect) => sets.some((set) => set?.[aspect])).map((a) => [a, true]),
  );

/** The locks of `node` that were set here and not by the library. */
function ownHere(node: DesignNode | undefined, fromLibrary: Locks | undefined): Locks {
  return Object.fromEntries(
    Object.entries(node?.locks ?? {}).filter(([aspect]) => !fromLibrary?.[aspect as keyof Locks]),
  );
}

/** What tells one face apart, its family included. */
const face = (asset: Asset): string =>
  `${String(asset.family).normalize('NFC').toLowerCase()} ${faceKey(asset)}`;

/** Whether two fonts claim the same family, slant and some weight. */
function sameSlot(a: Asset, b: Asset): boolean {
  if (a.family === undefined || b.family === undefined || a.fontStyle !== b.fontStyle) return false;
  if (a.family.normalize('NFC').toLowerCase() !== b.family.normalize('NFC').toLowerCase())
    return false;
  const range = (asset: Asset) =>
    Array.isArray(asset.weight) ? asset.weight : [asset.weight ?? 0, asset.weight ?? 0];
  const [from, to] = range(a) as [number, number];
  const [low, high] = range(b) as [number, number];
  return from <= high && low <= to;
}

/**
 * Whether the font `id` can go although its family is named: going back, the
 * family keeps the faces it had, and they serve every weight a layer asks for.
 */
function spareFace(doc: DesignDocument, id: string, leaving: ReadonlySet<string>): boolean {
  const gone = doc.assets?.[id];
  if (gone?.family === undefined || Object.values(doc.nodes).some((n) => namesAsset(n, id)))
    return false;
  const family = gone.family.normalize('NFC').toLowerCase();
  const others = Object.entries(doc.assets ?? {}).filter(
    ([other, a]) =>
      !leaving.has(other) &&
      a.fontStyle === gone.fontStyle &&
      a.family?.normalize('NFC').toLowerCase() === family,
  );
  const covers = (asset: Asset, weight: number) => {
    const [from, to] = Array.isArray(asset.weight)
      ? asset.weight
      : [asset.weight ?? 400, asset.weight ?? 400];
    return (from as number) <= weight && weight <= (to as number);
  };
  // Weights layers ask for: those written on them, and what the tokens they name
  // stand for in any mode, read as the renderer reads them.
  const modes = [undefined, ...modesOf(doc.tokens)];
  const asked = new Set([400]);
  const stack: unknown[] = [doc.nodes];
  while (stack.length > 0) {
    const at = stack.pop();
    if (typeof at !== 'object' || at === null) continue;
    for (const [key, item] of Object.entries(at)) {
      if (key === 'fontWeight' && typeof item === 'number') asked.add(item);
      else if (key === 'fontWeight' && isTokenRef(item))
        for (const mode of modes) {
          const { mode: _chosen, ...rest } = doc;
          const value = resolveToken(mode === undefined ? rest : { ...rest, mode }, item.token);
          if (typeof value === 'number') asked.add(value);
        }
      else stack.push(item);
    }
  }
  return (
    others.length > 0 &&
    [...asked].every((weight) => !covers(gone, weight) || others.some(([, a]) => covers(a, weight)))
  );
}

const modesOf = (tokens: Readonly<Record<string, Token>> | undefined): Set<string> =>
  new Set(Object.values(tokens ?? {}).flatMap((token) => Object.keys(token.modes ?? {})));

/** The innermost component each layer is part of. One walk of the tree. */
function definitionsOf(nodes: Record<string, DesignNode>): Map<string, string> {
  const out = new Map<string, string>();
  const children = new Set(Object.values(nodes).flatMap(childIds));
  const seen = new Set<string>();
  const stack: Array<[id: string, within: string | undefined]> = Object.keys(nodes)
    .filter((id) => !children.has(id))
    .map((id) => [id, undefined]);
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [id, within] = next;
    const node = Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    if (!node || seen.has(id)) continue;
    seen.add(id);
    const definition = node.type === 'component' ? id : within;
    if (definition !== undefined) out.set(id, definition);
    for (const child of childIds(node)) stack.push([child, definition]);
  }
  return out;
}

/** What the ids and override paths of a preview are called. */
function namesOf(
  preview: LibraryPreview,
  before: DesignDocument,
  after: DesignDocument,
  also: readonly string[] = [],
) {
  const named = (id: string): string | undefined => {
    const node = nodeOf(after, id) ?? nodeOf(before, id);
    if (node) return node.name;
    const asset = after.assets?.[id] ?? before.assets?.[id];
    return asset?.name ?? asset?.family;
  };
  const paths = new Set<string>([...preview.affectedInstances, ...also]);
  for (const list of Object.values(preview.changed)) for (const { id } of list) paths.add(id);
  for (const { id } of [...preview.missing, ...preview.localEdits, ...preview.inlined])
    paths.add(id);
  for (const { definition, layer, target } of preview.unlinked) {
    if (definition !== undefined) paths.add(definition);
    paths.add(layer).add(target);
  }
  for (const list of Object.values(preview.overrides))
    for (const { instance, at } of list) paths.add(instance).add(at);
  const out: Record<string, string> = {};
  for (const path of paths) {
    const ids = path.split('/');
    const parts = ids.map(named);
    // A layer without a name keeps its id beside the ones that have one.
    if (parts.some((part) => part !== undefined))
      out[path] = parts.map((part, i) => part ?? ids[i]).join(' / ');
  }
  return out;
}

type Links = NonNullable<DesignNode['links']>;

const sameLink = (a: Links[number]) => (b: Links[number]) => a.on === b.on && a.to === b.to;

const joinLinks = (first: Links, second: Links): Links =>
  [...first, ...second.filter((link) => !first.some(sameLink(link)))].slice(0, 32);

/**
 * The links of a layer with those an update dropped put back. `before` is what
 * the layer had then and `now` what it has; only a link whose target was taken
 * away and returns was dropped, any other one missing was deleted by hand. A
 * link set since for the same gesture stays instead. Nothing when none returns.
 */
function linksBack(before: Links, now: Links, returns: (to: string) => boolean): Links | undefined {
  const since = now.filter((link) => !before.some(sameLink(link)));
  const dropped = before.filter(
    (link) =>
      !now.some(sameLink(link)) && returns(link.to) && !since.some(({ on }) => on === link.on),
  );
  if (dropped.length === 0) return undefined;
  const had = before.filter((link) => now.some(sameLink(link)) || dropped.includes(link));
  return joinLinks(had, now);
}

function planOnce(doc: DesignDocument, library: Library, options: PlanOptions = {}): Plan {
  const held = doc.libraries?.find((entry) => entry.id === library.id);
  const embedded = embedLibrary(library);
  // Named as the design holds them, so they can be told apart and packed on.
  const notices = (library.notices ?? []).map((notice) => ({
    ...notice,
    components: notice.components.map((id) => embeddedId(library.id, id)),
  }));
  const preview: LibraryPreview = {
    id: library.id,
    ...(library.name === undefined ? {} : { name: library.name }),
    action: held ? 'update' : 'add',
    ...(held ? { from: held.release } : {}),
    to: library.release,
    sha256: library.sha256,
    republished: held?.release === library.release && held.sha256 !== library.sha256,
    changed: { added: [], modified: [], removed: [] },
    affectedInstances: [],
    instances: 0,
    overrides: { kept: [], orphaned: [], restored: [] },
    missing: [],
    localEdits: [],
    conflicts: [],
    license: licenceOf(library, held),
    notices,
    keptFonts: [],
    inlined: [],
    unreturned: [],
    unlinked: [],
    inexact: [],
    names: {},
  };
  if (options.rollback && held) {
    const same = library.release === held.release && library.sha256 === held.sha256;
    if (!same && held.previous?.release !== library.release)
      preview.inexact.push('older-than-record');
    if (options.takeTokens) preview.inexact.push('take-tokens');
  }
  if (held && library.release < held.release) preview.action = 'rollback';
  const refuse = (
    code: PlanError,
    message: string,
    about: Partial<NonNullable<Plan['blocked']>> = {},
  ): Plan => ({
    preview,
    commands: [],
    blocked: { code, message, ...about },
  });
  /** Why this file is not taken, pinned or not. */
  const unfit = (): Plan | undefined => {
    if (options.rollback) {
      if (!held) return refuse('NOT_IN_USE', `the design does not use "${library.id}"`);
      const previous = held.previous?.release === library.release;
      if (previous && held.previous?.sha256 !== library.sha256)
        return refuse(
          'NOT_PREVIOUS',
          `this is not the release ${library.release} the design held before; give the file of that release, or an older one`,
        );
      const same = library.release === held.release && library.sha256 === held.sha256;
      if (!previous && !same && library.release >= held.release)
        return refuse(
          'NOT_OLDER',
          `release ${library.release} is not older than ${held.release}; rollback takes an older release or the one held before`,
        );
    } else if (preview.action === 'rollback')
      return refuse(
        'OLDER_RELEASE',
        `release ${library.release} is older than ${held?.release}; use rollback`,
      );
    else if (preview.republished)
      return refuse(
        'REPUBLISHED',
        `release ${library.release} has other content than the one in use; ask its author for a new release number`,
      );
    return undefined;
  };
  /**
   * The reason to act on first. A pin is named where lifting it leads on, which
   * an older file does, by rolling back; a file refused either way says why.
   */
  const standing = (changes: boolean): Plan | undefined => {
    const own = unfit();
    if (own && own.blocked?.code !== 'OLDER_RELEASE') return own;
    if (held?.pinned && changes)
      return refuse(
        'PINNED',
        `"${library.id}" is pinned at release ${held.release}; unpin it first`,
      );
    return own;
  };

  // ----- which definitions -----
  const asked = options.components?.map((id) => embedded.rootOf.get(id) ?? id);
  const unknown = options.components?.filter((id) => !embedded.rootOf.has(id)) ?? [];
  for (const id of unknown)
    preview.missing.push({ kind: 'component', id, reason: 'not-in-library' });
  const selection = held
    ? held.selection && [...new Set([...held.selection, ...(asked ?? [])])]
    : asked;
  const roots = selection ? closure(embedded, selection) : embedded.roots;

  const ownedRoots = new Map((held?.components ?? []).map((e) => [e.id, e.hash]));
  const ownedTokens = new Map((held?.tokens ?? []).map((e) => [e.name, e.hash]));
  const ownedAssets = new Map((held?.assets ?? []).map((e) => [e.id, e.hash]));
  // Another file than the one held, or more of it, is a change whatever the
  // design made of the release it holds.
  const brings =
    held !== undefined &&
    (held.release !== library.release ||
      held.sha256 !== library.sha256 ||
      roots.some((root) => !ownedRoots.has(root)));
  // What stops the planning halfway gives way to that, so nobody is asked to
  // make room for a file that is then refused.
  const stop: typeof refuse = (...reason) => standing(brings) ?? refuse(...reason);

  // A layer that would name a token the design keeps under another type takes the
  // release's value. Done before anything is compared, so every release reads alike.
  const retyped = new Set(
    Object.entries(library.tokens ?? {})
      .filter(([name, token]) => {
        const current = Object.hasOwn(doc.tokens ?? {}, name) ? doc.tokens?.[name] : undefined;
        return current && current.type !== token.type && !ownedTokens.has(name);
      })
      .map(([name]) => name),
  );
  if (!options.takeTokens && retyped.size > 0) {
    const view = { children: embedded.roots, nodes: embedded.nodes } as unknown as DesignDocument;
    preview.inlined.push(
      ...inlineTokens(
        embedded.nodes,
        roots.flatMap((root) => subtreeIds(view, root)),
        retyped,
        library.tokens ?? {},
      ),
    );
  }

  const nodes: Record<string, DesignNode> = { ...doc.nodes };
  const replaced: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const next: LibraryUse = {
    id: library.id,
    release: library.release,
    sha256: library.sha256,
    ...(library.name === undefined ? {} : { name: library.name }),
    ...(held?.pinned ? { pinned: true } : {}),
    ...(library.license ? { license: library.license } : {}),
    ...(library.provenance ? { provenance: library.provenance } : {}),
    ...(notices.length > 0 ? { notices } : {}),
    ...(held && (held.release !== library.release || held.sha256 !== library.sha256)
      ? { previous: { release: held.release, sha256: held.sha256 } }
      : held?.previous
        ? { previous: held.previous }
        : {}),
    ...(selection ? { selection: [...selection].sort() } : {}),
    components: [],
    tokens: [],
    assets: [],
  };

  // ----- components -----
  /** What the last update did, when this asks to go back to what it replaced. */
  const record =
    options.rollback && held?.previous?.release === library.release ? held.previous : undefined;
  /** Definitions the design already had as the new release has them. */
  const matched: string[] = [];
  const view = { children: embedded.roots, nodes: embedded.nodes } as unknown as DesignDocument;
  const heldLocks = new Map((held?.locks ?? []).map((e) => [e.id, e.locks]));
  const placed = new Map((held?.placed ?? []).map((e) => [e.id, e]));
  const nextLocks: NonNullable<LibraryUse['locks']> = [];
  /** Layers that stay and take other locks. */
  const relock = new Map<string, Locks>();
  const ownedIds = new Set<string>();
  for (const root of ownedRoots.keys())
    if (nodeOf(doc, root)) for (const id of subtreeIds(doc, root)) ownedIds.add(id);
  for (const root of roots) {
    const tree = subtreeIds(view, root);
    const taken = tree.find((id) => nodeOf(doc, id) && !ownedIds.has(id));
    if (taken !== undefined) {
      preview.names = namesOf(preview, doc, doc, [taken]);
      return stop('ID_TAKEN', `the design already has its own layer "${taken}"; rename it first`, {
        taken: { kind: 'component', id: taken },
      });
    }
    const hash = componentHash(embedded.nodes, root) as string;
    const before = ownedRoots.get(root);
    const current = componentHash(doc.nodes, root);
    next.components.push({ id: root, hash });
    let lockChanged = false;
    for (const id of tree) {
      const brought = embedded.nodes[id]?.locks;
      if (brought) nextLocks.push({ id, locks: brought });
      if (!jsonEqual(lockSet(brought), lockSet(heldLocks.get(id)))) lockChanged = true;
    }
    // Only a definition held as one can be left where it is. One the design had
    // already made like the new release was not changed, so it is not put back.
    if (current === hash && before !== undefined && before !== hash) matched.push(root);
    const kept =
      before !== undefined &&
      current !== undefined &&
      (current === hash || before === hash || record?.matched?.includes(root) === true);
    if (kept) {
      // Unchanged there: an edit made here stays, and only the library's locks follow.
      if (!held || !lockChanged) continue;
      for (const id of tree) {
        const node = nodeOf(doc, id);
        if (!node) continue;
        const locks = lockSet(embedded.nodes[id]?.locks, ownHere(node, heldLocks.get(id)));
        if (jsonEqual(lockSet(node.locks), locks)) continue;
        relock.set(id, locks);
        const { locks: _locks, ...rest } = node;
        nodes[id] = (Object.keys(locks).length > 0 ? { ...rest, locks } : rest) as DesignNode;
      }
      preview.changed.modified.push({ kind: 'component', id: root });
    } else if (current === undefined || before === undefined) {
      preview.changed.added.push({ kind: 'component', id: root });
      added.push(root);
    } else {
      if (current !== before) preview.localEdits.push({ kind: 'component', id: root });
      preview.changed.modified.push({ kind: 'component', id: root });
      replaced.push(root);
    }
  }

  // A definition kept here whose layers once made room takes its ids back when
  // they are free again, so going back leaves it as it was.
  const home = (id: string) => id.replace(/\.kept\d*$/, '');
  // An id is free when what holds it is replaced or dropped; a dropped definition
  // that stays after all is moved aside below.
  const leavingIds = new Set(
    [...replaced, ...[...ownedRoots.keys()].filter((id) => !roots.includes(id))].flatMap((root) =>
      subtreeIds(doc, root),
    ),
  );
  const homed = new Set<string>();
  // One that was already aside before the update being taken back stays aside.
  const settled = new Set(record?.settled);
  /** New id by old, of every layer that stays under another one. */
  const renames = new Map<string, string>();
  /** Layers that arrive as the design had them, by the id they arrive under. */
  const carried = new Map<string, string>();
  const coming: Record<string, DesignNode> = {};
  for (const root of roots) {
    if (!ownedRoots.has(root) || replaced.includes(root) || added.includes(root)) continue;
    if (settled.has(root)) continue;
    const tree = subtreeIds(doc, root);
    if (!tree.some((id) => home(id) !== id)) continue;
    const release = new Set(subtreeIds(view, root));
    const ids = tree.map((id) => {
      const to = home(id);
      return to !== id && release.has(to) && (!nodeOf(doc, to) || leavingIds.has(to)) ? to : id;
    });
    if (ids.every((id, i) => id === tree[i]) || new Set(ids).size !== ids.length) continue;
    for (const [i, old] of tree.entries()) {
      const id = ids[i] as string;
      if (id !== old) renames.set(old, id);
      carried.set(id, old);
      coming[id] = nodeOf(doc, old) as DesignNode;
    }
    homed.add(root);
  }
  /** Definitions of this library inside ones that are replaced or leave. */
  const nested: Array<{ id: string; within: string }> = [];
  const taking = new Set(roots);
  const dropped = [...ownedRoots.keys()].filter((id) => !taking.has(id));
  for (const within of [...replaced, ...dropped])
    for (const id of subtreeIds(doc, within).slice(1))
      if (nodeOf(doc, id)?.type === 'component') nested.push({ id, within });
  replaced.push(...homed);

  for (const root of replaced) for (const id of subtreeIds(doc, root)) delete nodes[id];
  for (const root of [...replaced, ...added])
    for (const id of homed.has(root) ? [] : subtreeIds(view, root)) {
      const was = nodeOf(doc, id);
      const arriving = embedded.nodes[id] as DesignNode;
      const locks = lockSet(arriving.locks, ownHere(was, heldLocks.get(id)));
      const node = Object.keys(locks).length > 0 ? { ...arriving, locks } : arriving;
      coming[id] = node as DesignNode;
      if (was && !jsonEqual(lockSet(was.locks), locks)) relock.set(id, locks);
    }
  const arriving = new Set(Object.keys(coming));
  // A definition replaced while its layers were still under other ids: what named
  // them names the ones that arrive.
  for (const root of replaced)
    for (const id of homed.has(root) ? [] : subtreeIds(doc, root))
      if (!arriving.has(id) && arriving.has(home(id))) renames.set(id, home(id));

  // A definition that took another id to make room gives way when its own returns.
  const successors = new Map<string, string>();
  const restored = new Set<string>();
  const byPart = new Map(added.map((root) => [embedded.nodes[root]?.part, root]));
  for (const [id, node] of Object.entries(coming))
    if (node.type === 'component' && nodeOf(doc, id)?.type !== 'component')
      byPart.set(node.part, id);
  const candidates = [...dropped, ...nested.map((entry) => entry.id)];
  for (const root of candidates) {
    const node = nodeOf(doc, root);
    const next =
      node && /\.kept/.test(root) && !settled.has(root) ? byPart.get(node.part) : undefined;
    if (next === undefined) continue;
    const tree = subtreeIds(doc, root);
    const ids = tree.map(home);
    const follow = () => {
      successors.set(root, next);
      // What opened a layer of the one that goes opens that layer of the other.
      for (const [i, old] of tree.entries())
        if (arriving.has(ids[i] as string)) renames.set(old, ids[i] as string);
      renames.set(root, next);
    };
    const hash = ownedRoots.get(root);
    if (componentHash(doc.nodes, root) === hash) follow();
    // Edited here, and this release is what the edit was made on: the edit goes
    // home under the ids it had.
    else if (hash === componentHash(embedded.nodes, next)) {
      const free = ids.every((id) => arriving.has(id) || !nodeOf(doc, id) || tree.includes(id));
      if (!free || new Set(ids).size !== ids.length) continue;
      for (const id of subtreeIds(view, next)) delete coming[id];
      for (const [i, old] of tree.entries()) {
        const id = ids[i] as string;
        let held = nodeOf(doc, old) as DesignNode;
        if (i === 0 && !embedded.nodes[next]?.hidden) {
          const { hidden: _hidden, ...shownAgain } = held;
          held = shownAgain as DesignNode;
        }
        coming[id] = held;
        carried.set(id, old);
        arriving.add(id);
      }
      follow();
      restored.add(root);
    }
  }

  // A definition the release no longer has stays while something shows it, an
  // instance or a link, at whatever depth it was defined.
  const shown = new Set<string>();
  const inside = new Set<string>();
  for (const root of dropped)
    if (nodeOf(doc, root)) for (const id of subtreeIds(doc, root)) inside.add(id);
  /** The innermost of those definitions each layer belongs to. */
  const definition = new Map<string, string>();
  for (const root of candidates) for (const id of subtreeIds(doc, root)) definition.set(id, root);
  const leaves = new Set(candidates);
  const show = (node: DesignNode) => {
    let grew = false;
    const open = (target: string) => {
      if (shown.has(target)) return;
      shown.add(target);
      grew = true;
    };
    if (node.type === 'instance') {
      const target = (node as InstanceNode).component;
      // One defined inside a definition that is followed goes where its layers go.
      const resolved = successors.get(target) ?? renames.get(target) ?? target;
      // A definition that arrives under the id, wherever it now sits, is followed.
      if (!(coming[resolved]?.type === 'component' && leaves.has(resolved))) open(resolved);
    }
    for (const link of node.links ?? []) {
      const owner = definition.get(link.to);
      if (owner !== undefined && !coming[renames.get(link.to) ?? link.to]) open(owner);
    }
    return grew;
  };
  for (const [id, node] of Object.entries(nodes)) if (!inside.has(id)) show(node);
  for (const node of Object.values(coming)) show(node);
  /** Whether the design has made a definition its own, by an edit or a lock. */
  const changedHere = (root: string): boolean =>
    componentHash(doc.nodes, root) !== ownedRoots.get(root) ||
    subtreeIds(doc, root).some(
      (id) => Object.keys(ownHere(nodeOf(doc, id), heldLocks.get(id))).length > 0,
    );
  const stays = (root: string): boolean => {
    const node = nodeOf(doc, root) as DesignNode;
    if (restored.has(root)) return false;
    return shown.has(root) || !node.hidden || changedHere(root);
  };
  for (let grew = true; grew; ) {
    grew = false;
    for (const root of candidates) {
      if (
        !nodeOf(doc, root) ||
        !(inside.has(root) && dropped.includes(root) ? stays(root) : shown.has(root))
      )
        continue;
      for (const id of subtreeIds(doc, root)) if (show(nodeOf(doc, id) as DesignNode)) grew = true;
    }
  }
  const staying: string[] = [];
  for (const root of dropped) {
    const node = nodeOf(doc, root);
    if (!node) continue;
    if (stays(root)) {
      preview.missing.push({ kind: 'component', id: root, reason: 'removed-from-library' });
      staying.push(root);
    } else {
      preview.changed.removed.push({ kind: 'component', id: root });
      removed.push(root);
      const index = doc.children.indexOf(root);
      // Going back leaves no trace of what the newer release brought.
      if (preview.action !== 'rollback')
        placed.set(root, { id: root, x: node.x, y: node.y, ...(index < 0 ? {} : { index }) });
      for (const id of subtreeIds(doc, root)) if (nodes[id]) delete nodes[id];
    }
  }

  // A nested definition that is still shown moves out of the one that goes.
  const promoted: string[] = [];
  const carriedOut = new Set<string>();
  for (const { id, within } of nested) {
    if (staying.includes(within) || restored.has(id) || carriedOut.has(id) || !shown.has(id))
      continue;
    for (const layer of subtreeIds(doc, id)) {
      carriedOut.add(layer);
      nodes[layer] = nodeOf(doc, layer) as DesignNode;
    }
    nodes[id] = { ...(nodes[id] as DesignNode), hidden: true };
    preview.missing.push({ kind: 'component', id, reason: 'removed-from-library' });
    promoted.push(id);
  }

  // ----- room for what arrives -----
  const stayed = [
    ...[...new Set([...roots, ...staying])].filter(
      (root) => ownedRoots.has(root) && !replaced.includes(root),
    ),
    ...promoted,
  ];
  const renamed = makeRoom(nodes, stayed, arriving, (id) => Object.hasOwn(doc.nodes, id));
  for (const [from, to] of renamed.ids) renames.set(from, to);
  const renamedTo = (id: string) => renamed.ids.get(id) ?? id;
  for (const [id, locks] of [...relock])
    if (!arriving.has(id) && renamed.ids.has(id)) {
      relock.delete(id);
      relock.set(renamedTo(id), locks);
    }
  Object.assign(nodes, coming);

  // ----- everything the design had names its layers by their ids now -----
  for (const [from, to] of renamed.ids) carried.set(to, from);
  /** Instances in what the library itself wrote are left as written. */
  const written = new Set([...arriving].filter((id) => !carried.has(id)));
  /** The id each layer of the design had. */
  const origin = (id: string) => carried.get(id) ?? id;
  const relinked: Command[] = [];
  /** Links the update being taken back dropped. */
  const dropping = new Map(
    (preview.action === 'rollback' && held?.previous?.release === library.release
      ? (held.previous.unlinked ?? [])
      : []
    ).map((entry) => [entry.id, entry.links]),
  );
  const unlinked: Array<{ id: string; links: NonNullable<DesignNode['links']> }> = [];
  const within = definitionsOf(nodes);
  for (const [id, node] of Object.entries(nodes)) {
    if (written.has(id)) continue;
    let next = rewrite(node, id, renames);
    const before = dropping.get(origin(id));
    if (before) {
      const links = linksBack(before, next.links ?? [], (to) =>
        Boolean(!Object.hasOwn(doc.nodes, to) && Object.hasOwn(nodes, to)),
      );
      if (links) next = { ...next, links };
    }
    const dead = (next.links ?? []).filter((link) => !Object.hasOwn(nodes, link.to));
    if (dead.length > 0) {
      unlinked.push({ id, links: node.links ?? [] });
      for (const link of dead) {
        const definition = within.get(id);
        preview.unlinked.push({
          ...(definition === undefined ? {} : { definition }),
          layer: id,
          target: link.to,
        });
      }
      const live = (next.links ?? []).filter((link) => !dead.includes(link));
      const { links: _links, ...rest } = next;
      next = (live.length > 0 ? { ...rest, links: live } : rest) as DesignNode;
    }
    if (next === node) continue;
    nodes[id] = next;
    if (!jsonEqual(next.links ?? null, node.links ?? null))
      relinked.push({ type: 'set', id, props: { links: next.links ?? null } });
  }

  for (const root of added) {
    const was = placed.get(root);
    if (was) nodes[root] = { ...(nodes[root] as DesignNode), x: was.x, y: was.y };
  }
  for (const root of added) {
    // It returns to the place of the one that stood in for it.
    const stood = [...successors].find(([, next]) => next === root)?.[0];
    const node = stood === undefined ? undefined : nodeOf(doc, stood);
    if (!node) continue;
    const index = doc.children.indexOf(stood as string);
    placed.set(root, { id: root, x: node.x, y: node.y, ...(index < 0 ? {} : { index }) });
    nodes[root] = { ...(nodes[root] as DesignNode), x: node.x, y: node.y };
  }
  const returns = new Map(added.map((root) => [root, placed.get(root)?.index]));
  /** Kept definitions as recorded: by their id now, and whether untouched here. */
  const kept = [...staying, ...promoted].map((root) => {
    const hash = ownedRoots.get(root) ?? (componentHash(doc.nodes, root) as string);
    return {
      was: root,
      id: renamedTo(root),
      hash,
      untouched: componentHash(doc.nodes, root) === hash,
    };
  });
  for (const { was, id, hash } of kept) {
    next.components.push({ id, hash });
    for (const layer of subtreeIds(doc, was)) {
      const locks = heldLocks.get(layer);
      // An arriving layer brings its own.
      if (locks) nextLocks.push({ id: renamedTo(layer), locks });
    }
  }
  for (const { id } of next.components) placed.delete(id);
  /** What the last update did, when this goes back to what it replaced. */
  const undo =
    preview.action === 'rollback' && held?.previous?.release === library.release
      ? held.previous
      : undefined;
  const here = new Set(next.components.map((entry) => entry.id));
  // The record is read from the design file, so it may not push a list past its bound.
  for (const entry of undo?.unplaced ?? [])
    if (!here.has(entry.id) && placed.size < DESIGN_LIMITS.nodes) placed.set(entry.id, entry);
  if (nextLocks.length > 0) next.locks = nextLocks;
  // In one order, so that a place forgotten and given back reads as it did.
  if (placed.size > 0) next.placed = [...placed.values()].sort((a, b) => (a.id < b.id ? -1 : 1));

  // ----- tokens and assets -----
  const undone = {
    added: new Set(undo?.added),
    claimed: new Set(undo?.claimed),
    dropped: new Set(undo?.dropped),
    replaced: new Map(undo?.replaced?.map((entry) => [entry.id, entry.hash])),
    own: new Set(undo?.own),
  };
  /** Tokens whose value was already the new one, though the library gave another. */
  const own: string[] = [];
  /** Tokens of the older release that the update itself first put in the design. */
  const unput: string[] = [];
  /** Tokens the update put in that stay only if something needs the older value. */
  const arrivals: string[] = [];
  const tokens: Record<string, Token> = { ...doc.tokens };
  const tokenChanges = new Map<string, Token | null>();
  const libraryTokens = library.tokens ?? {};
  for (const [name, token] of Object.entries(libraryTokens)) {
    const current = Object.hasOwn(tokens, name) ? tokens[name] : undefined;
    const hash = hashOf(token);
    const before = ownedTokens.get(name);
    if (current && before === undefined) {
      // One the library held before the update is its own again.
      if (jsonEqual(current, token) && !undone.dropped.has(name)) continue;
      if (!jsonEqual(current, token) && !options.takeTokens) {
        preview.conflicts.push(name);
        continue;
      }
    }
    if (current && undone.own.has(name)) {
      // The update left this value alone, so going back does too.
      next.tokens.push({ name, hash });
      continue;
    }
    // Not held before the update, and the same either way.
    const unclaim = current !== undefined && undone.claimed.has(name);
    // A token of the design's own is written only to give back exactly what it had.
    if (unclaim && !undone.added.has(name) && hashOf(current) !== hash)
      if (undone.replaced.get(name) !== hash) continue;
    if (unclaim && undone.added.has(name) && hashOf(current) === hash) unput.push(name);
    // A token the design had before the update is its own again, not the library's.
    else if (!(unclaim && (hashOf(current) === hash || !undone.added.has(name)))) {
      next.tokens.push({ name, hash });
      if (unclaim && hashOf(current) === before) arrivals.push(name);
    }
    if (current && hashOf(current) === hash) {
      if (before !== undefined && before !== hash) own.push(name);
      continue;
    }
    if (current && before === hash) continue;
    if (current && before !== undefined && hashOf(current) !== before)
      preview.localEdits.push({ kind: 'token', id: name });
    preview.changed[current ? 'modified' : 'added'].push({ kind: 'token', id: name });
    tokens[name] = token;
    tokenChanges.set(name, token);
  }
  // An arriving alias that cannot stand beside a token the design keeps.
  const arrivingTokens = new Set(
    next.tokens
      .map((entry) => entry.name)
      .filter(
        (name) =>
          Object.hasOwn(libraryTokens, name) && jsonEqual(tokens[name], libraryTokens[name]),
      ),
  );
  for (const [name, { token, reason }] of unclashAliases(tokens, arrivingTokens, libraryTokens)) {
    tokens[name] = token;
    preview.inlined.push({ id: name, reason });
    const entry = next.tokens.find((held) => held.name === name);
    if (entry) entry.hash = hashOf(token);
    const was = Object.hasOwn(doc.tokens ?? {}, name) ? doc.tokens?.[name] : undefined;
    const listed = preview.changed[was ? 'modified' : 'added'];
    const at = listed.findIndex((held) => held.kind === 'token' && held.id === name);
    if (was && jsonEqual(was, token)) {
      tokenChanges.delete(name);
      if (at >= 0) listed.splice(at, 1);
    } else {
      tokenChanges.set(name, token);
      if (at < 0) listed.push({ kind: 'token', id: name });
    }
  }
  const assets = { ...doc.assets };
  const assetChanges = new Map<string, (typeof assets)[string] | null>();
  /** Assets another library in the design also relies on, and which one. */
  const others = new Map<string, string>();
  for (const use of doc.libraries ?? [])
    if (use.id !== library.id) for (const { id } of use.assets) others.set(id, use.id);
  const whose = (id: string) => {
    const owner = others.get(id) ?? (ownedAssets.has(id) ? library.id : undefined);
    return owner === undefined ? 'this design' : `library "${owner}"`;
  };
  const clash = (id: string, held: string, family: string): Plan =>
    stop(
      'FONT_CONFLICT',
      `asset "${id}" of library "${library.id}" and asset "${held}" of ${whose(held)} are different files for the same face of "${family}"; run again with --keep-fonts to keep the font the design has`,
      { font: family },
    );
  for (const [id, asset] of Object.entries(embedded.assets)) {
    const current = Object.hasOwn(assets, id) ? assets[id] : undefined;
    const hash = hashOf(asset);
    const before = ownedAssets.get(id);
    if (asset.family !== undefined) {
      // The same face under another id is used as it is, and shared if a library brought it.
      // Where this id already holds a font, only the very same bytes count as that face.
      const twin = Object.entries(assets).find(
        ([other, held]) =>
          other !== id && face(held) === face(asset) && (!current || held.sha256 === asset.sha256),
      );
      if (twin) {
        if (others.has(twin[0]) || ownedAssets.has(twin[0]))
          next.assets.push({ id: twin[0], hash: hashOf(twin[1]) });
        continue;
      }
      // A face another library also uses is not swapped under it.
      if (current && others.has(id) && face(current) !== face(asset)) {
        if (!options.keepFonts) return clash(id, id, asset.family);
        preview.keptFonts.push(id);
        next.assets.push({ id, hash: before ?? hashOf(current) });
        continue;
      }
      let keeping = false;
      for (const [other, held] of Object.entries(assets)) {
        if (other === id || !sameSlot(held, asset) || Object.hasOwn(embedded.assets, other))
          continue;
        if (ownedAssets.has(other) && !others.has(other)) {
          // This library's own earlier file for the face gives way.
          if (hashOf(held) !== ownedAssets.get(other))
            preview.localEdits.push({ kind: 'asset', id: other });
          preview.changed.removed.push({ kind: 'asset', id: other });
          delete assets[other];
          assetChanges.set(other, null);
        } else if (options.keepFonts) keeping = true;
        else return clash(id, other, asset.family);
      }
      if (keeping) {
        preview.keptFonts.push(id);
        continue;
      }
    }
    if (holdsFileId(current, asset, before !== undefined)) {
      preview.names = namesOf(preview, doc, doc, [id]);
      return stop('ID_TAKEN', `the design already has its own asset "${id}"; rename it first`, {
        taken: { kind: 'asset', id },
      });
    }
    next.assets.push({ id, hash });
    if (current && (hashOf(current) === hash || before === hash)) continue;
    if (current && before !== undefined && hashOf(current) !== before)
      preview.localEdits.push({ kind: 'asset', id });
    preview.changed[current ? 'modified' : 'added'].push({ kind: 'asset', id });
    assets[id] = asset;
    assetChanges.set(id, asset);
  }

  // What the release no longer has goes only when nothing names it.
  const draft = { ...doc, nodes, tokens, assets } as DesignDocument;
  const goneTokens = [...ownedTokens.keys()].filter((name) => !Object.hasOwn(libraryTokens, name));
  const taken = new Set(next.assets.map((entry) => entry.id));
  // What another library also uses stays with it, whatever this release holds.
  const goneAssets = [...ownedAssets.keys()].filter((id) => !taken.has(id) && !others.has(id));
  const theirTokens = new Set(
    (doc.libraries ?? []).flatMap((use) =>
      use.id === library.id ? [] : use.tokens.map((entry) => entry.name),
    ),
  );
  // Every token that stays for its own sake: all but the ones leaving, and those edited here.
  const leaving = new Set(
    goneTokens.filter(
      (name) =>
        !theirTokens.has(name) &&
        Object.hasOwn(tokens, name) &&
        hashOf(tokens[name]) === ownedTokens.get(name),
    ),
  );
  const used = stillNamed(
    Object.values(nodes),
    tokens,
    Object.keys(tokens).filter((name) => !leaving.has(name)),
    assetNames(draft),
  );
  // A token the update put in the design leaves with it, unless something names it.
  const spare = new Set([...unput, ...arrivals]);
  const still = stillNamed(
    Object.values(nodes),
    tokens,
    Object.keys(tokens).filter((name) => !leaving.has(name) && !spare.has(name)),
    assetNames(draft),
  );
  // What the update added and left alone goes again, unless the older release needs it.
  for (const name of arrivals) {
    if (still.tokens.has(name) || theirTokens.has(name)) continue;
    const at = next.tokens.findIndex((entry) => entry.name === name);
    if (at >= 0) next.tokens.splice(at, 1);
    for (const list of [preview.changed.added, preview.changed.modified]) {
      const listed = list.findIndex((entry) => entry.kind === 'token' && entry.id === name);
      if (listed >= 0) list.splice(listed, 1);
    }
    preview.changed.removed.push({ kind: 'token', id: name });
    delete tokens[name];
    tokenChanges.set(name, null);
  }
  for (const name of unput) {
    if (still.tokens.has(name) || theirTokens.has(name)) continue;
    preview.changed.removed.push({ kind: 'token', id: name });
    delete tokens[name];
    tokenChanges.set(name, null);
  }
  for (const name of goneTokens) {
    const current = Object.hasOwn(tokens, name) ? tokens[name] : undefined;
    if (!current) continue;
    // Claimed by the update: another library's, which this one only held since,
    // or one the design had before and keeps as its own.
    if (undone.claimed.has(name) && (theirTokens.has(name) || !undone.added.has(name))) continue;
    if (used.tokens.has(name) || !leaving.has(name)) {
      preview.missing.push({ kind: 'token', id: name, reason: 'removed-from-library' });
      next.tokens.push({ name, hash: ownedTokens.get(name) as string });
    } else {
      preview.changed.removed.push({ kind: 'token', id: name });
      delete tokens[name];
      tokenChanges.set(name, null);
    }
  }
  // What the update that is being taken back put into the design. A record that
  // does not say leaves every face where it is.
  const brought = new Set(preview.action === 'rollback' ? held?.previous?.brought : []);
  for (const id of goneAssets) {
    const current = Object.hasOwn(assets, id) ? assets[id] : undefined;
    if (!current) continue;
    const edited = hashOf(current) !== ownedAssets.get(id);
    const needed =
      used.assets.has(id) && !(brought.has(id) && spareFace(draft, id, new Set(goneAssets)));
    if (needed || edited) {
      preview.missing.push({ kind: 'asset', id, reason: 'removed-from-library' });
      next.assets.push({ id, hash: ownedAssets.get(id) as string });
    } else {
      preview.changed.removed.push({ kind: 'asset', id });
      delete assets[id];
      assetChanges.set(id, null);
    }
  }
  // A file the update changed or took out, which this release cannot give back.
  if (preview.action === 'rollback' && undo?.lost) {
    const present = new Set(Object.values(assets).map(hashOf));
    const listed = new Set(preview.missing.map((entry) => entry.id));
    for (const { id, hash } of undo.lost)
      if (!present.has(hash) && !listed.has(id)) {
        listed.add(id);
        preview.missing.push({ kind: 'asset', id, reason: 'removed-from-library' });
      }
  }
  for (const { name, type } of library.requires ?? []) {
    const token = Object.hasOwn(tokens, name) ? tokens[name] : undefined;
    if (token?.type !== type)
      preview.missing.push({ kind: 'token', id: name, reason: 'required-token' });
  }

  for (const family of fontsNotSupplied(library, roots, embedded, { ...draft, tokens, assets }))
    preview.missing.push({ kind: 'font', id: family, reason: 'font-not-supplied' });
  if (doc.mode !== undefined) {
    const mode = doc.mode;
    const has = (token: Token | undefined) => token?.modes !== undefined && mode in token.modes;
    const had = (held?.tokens ?? [])
      .map((entry) => entry.name)
      .filter((name) => has(doc.tokens?.[name]));
    if (had.length > 0 && !Object.values(libraryTokens).some(has)) {
      const lost = had.filter((name) => !has(tokens[name]));
      if (lost.length > 0) {
        preview.droppedMode = mode;
        preview.fallbackTokens = lost.filter((name) => Object.hasOwn(tokens, name)).sort();
        preview.modeCleared = !modesOf(tokens).has(mode);
        if (preview.modeCleared) next.clearedMode = mode;
      }
    }
  }
  // Going back chooses again a mode that going forward had to clear.
  if (held?.clearedMode !== undefined && !next.clearedMode) {
    const mode = held.clearedMode;
    if (doc.mode === undefined && modesOf(tokens).has(mode)) {
      if (preview.action === 'rollback') preview.restoredMode = mode;
      else next.clearedMode = mode;
    } else if (doc.mode === undefined) next.clearedMode = mode;
  }

  // A token of the design's own that the update overwrote cannot be given back its value.
  if (preview.action === 'rollback')
    for (const { id, hash } of undo?.replaced ?? [])
      if (Object.hasOwn(tokens, id) && hashOf(tokens[id]) !== hash) preview.unreturned.push(id);

  // What this release changes about tokens and assets, so that going back can.
  if (next.previous) {
    const same = held !== undefined && held.release === next.release && held.sha256 === next.sha256;
    const since = same ? held.previous : undefined;
    const put = (changes: ReadonlyMap<string, unknown>, was: object | undefined) =>
      [...changes.keys()].filter(
        (key) => changes.get(key) !== null && !Object.hasOwn(was ?? {}, key),
      );
    const all = (before: readonly string[] | undefined, now: string[], kept: object) =>
      [...new Set([...(before ?? []), ...now])].filter((key) => Object.hasOwn(kept, key)).sort();
    const lists = {
      brought: all(since?.brought, put(assetChanges, doc.assets), assets),
      added: all(since?.added, put(tokenChanges, doc.tokens), tokens),
      claimed: all(
        since?.claimed,
        next.tokens.map((entry) => entry.name).filter((name) => !ownedTokens.has(name)),
        tokens,
      ),
      own: all(since?.own, same ? [] : own, tokens),
      settled: all(
        since?.settled,
        [...ownedRoots.keys()].filter(
          (id) => /\.kept/.test(id) && next.components.some((entry) => entry.id === id),
        ),
        nodes,
      ),
      matched: all(since?.matched, same ? [] : matched, nodes),
      dropped: [...new Set([...(since?.dropped ?? []), ...ownedTokens.keys()])].filter(
        (name) => !next.tokens.some((entry) => entry.name === name),
      ),
      replaced: [
        ...new Map(
          [
            ...[...tokenChanges.keys()]
              .filter((name) => Object.hasOwn(doc.tokens ?? {}, name) && !ownedTokens.has(name))
              .map((id) => ({ id, hash: hashOf(doc.tokens?.[id]) })),
            ...(since?.replaced ?? []),
          ].map((entry) => [entry.id, entry]),
        ).values(),
      ].filter((entry) => Object.hasOwn(tokens, entry.id)),
      lost: [
        ...new Map(
          [
            ...(since?.lost ?? []),
            ...[...assetChanges.keys()]
              .filter((id) => Object.hasOwn(doc.assets ?? {}, id))
              .map((id) => ({ id, hash: hashOf(doc.assets?.[id]) })),
          ].map((entry) => [entry.id, entry]),
        ).values(),
      ],
      unlinked: [
        ...new Map(
          [...(since?.unlinked ?? []), ...unlinked].map((entry) => [entry.id, entry]),
        ).values(),
      ]
        // A link an earlier run of this update dropped is still to be given back.
        .map((entry) => ({
          id: entry.id,
          links: joinLinks(
            since?.unlinked?.find((was) => was.id === entry.id)?.links ?? [],
            entry.links,
          ),
        }))
        .filter((entry) => Object.hasOwn(nodes, entry.id)),
      unplaced: [
        ...new Map(
          [
            ...(since?.unplaced ?? []),
            ...(held?.placed ?? []).filter((entry) => !placed.has(entry.id)),
          ].map((entry) => [entry.id, entry]),
        ).values(),
      ],
    };
    next.previous = {
      release: next.previous.release,
      sha256: next.previous.sha256,
      ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list.length > 0)),
    };
  }

  // ----- instances -----
  const after = { ...draft, tokens, assets } as DesignDocument;
  const fromPaths = createPathResolver(doc);
  const toPaths = createPathResolver(after);
  const sets: Command[] = [];
  const full: string[] = [];
  const back: NonNullable<NonNullable<LibraryUse['previous']>['restored']> = [];
  for (const [id, node] of Object.entries(after.nodes)) {
    // Instances inside definitions that arrive are as the library wrote them.
    if (node.type !== 'instance' || written.has(id)) continue;
    const instance = node as InstanceNode;
    const held = nodeOf(doc, origin(id));
    const before = held?.type === 'instance' ? (held as InstanceNode).component : undefined;
    const followed = before === undefined || before === instance.component ? undefined : before;
    if (!instance.overrides && !instance.nested && !instance.orphaned) {
      if (followed !== undefined)
        sets.push({ type: 'set', id, props: { component: instance.component } });
      continue;
    }
    const found = reconcile(
      instance,
      sideOf(doc, before ?? instance.component, fromPaths),
      sideOf(after, instance.component, toPaths, renames),
      record?.restored?.filter((entry) => entry.id === id),
    );
    for (const entry of found.returned) back.push({ id, ...entry });
    for (const at of found.kept) preview.overrides.kept.push({ instance: id, at });
    for (const at of found.orphaned) preview.overrides.orphaned.push({ instance: id, at });
    for (const at of found.restored) preview.overrides.restored.push({ instance: id, at });
    const props = {
      ...found.props,
      ...(followed === undefined ? {} : { component: instance.component }),
    };
    if (Object.keys(props).length > 0) sets.push({ type: 'set', id, props });
    const aside = found.props?.orphaned as unknown[] | undefined;
    if (aside && aside.length > DESIGN_LIMITS.pathOverrides) full.push(id);
  }
  if (full.length > 0) {
    preview.names = namesOf(preview, doc, after);
    const which = full.map((id) => `"${nodeOf(doc, id)?.name ?? id}" (${id})`).join(', ');
    return stop(
      'ORPHANS_FULL',
      `${which} would keep more than ${DESIGN_LIMITS.pathOverrides} overrides aside; drop the ones kept aside with drop-orphaned, then preview again`,
      { instances: full },
    );
  }

  if (next.previous) {
    const same = held !== undefined && held.release === next.release && held.sha256 === next.sha256;
    const all = [...((same ? held.previous?.restored : undefined) ?? []), ...back];
    if (all.length > 0) next.previous.restored = all.slice(-DESIGN_LIMITS.nodes);
  }

  // A kept definition that only moved aside is recorded as it now is, not as edited.
  const recorded = { ...after.nodes };
  for (const command of sets) {
    if (command.type !== 'set') continue;
    const node = { ...(recorded[command.id] as unknown as Record<string, unknown>) };
    for (const [field, value] of Object.entries(command.props))
      if (value === null) delete node[field];
      else node[field] = value;
    recorded[command.id] = node as unknown as DesignNode;
  }
  for (const entry of kept) {
    const record = next.components.find((component) => component.id === entry.id);
    if (record && entry.untouched) record.hash = componentHash(recorded, entry.id) as string;
  }

  const unchanged =
    held !== undefined &&
    jsonEqual(held, next) &&
    tokenChanges.size === 0 &&
    assetChanges.size === 0 &&
    replaced.length + added.length + removed.length + promoted.length === 0 &&
    sets.length + relinked.length + relock.size === 0;
  if (unchanged) preview.action = 'none';

  // ----- commands -----
  const commands: Command[] = [];
  if (!unchanged) {
    for (const [id, asset] of assetChanges) commands.push({ type: 'setAsset', id, asset });
    for (const [name, token] of tokenChanges) commands.push({ type: 'setToken', name, token });
    for (const root of replaced) {
      const was = doc.nodes[root] as DesignNode;
      // Where the definition sits and whether it shows are the design's.
      const { hidden: _hidden, ...arriving } = after.nodes[root] as DesignNode;
      after.nodes[root] = {
        ...arriving,
        x: was.x,
        y: was.y,
        ...(was.hidden === undefined ? {} : { hidden: was.hidden }),
      } as DesignNode;
    }
    // What moved out of another definition is put on its own, after that one left.
    const trees = [...renamed.trees].filter((root) => !promoted.includes(root));
    const gone = new Set([...replaced, ...removed, ...trees]);
    commands.push(
      ...swapTrees(doc, after, gone, [
        ...replaced.map((root) => ({ root, was: root })),
        ...trees.map((root) => ({ root: renamedTo(root), was: root })),
        ...promoted.map((root) => ({ root: renamedTo(root), was: '' })),
        ...added.map((root) => {
          const stood = [...successors].find(([, next]) => next === root)?.[0];
          if (stood !== undefined && gone.has(stood)) return { root, was: stood };
          const at = returns.get(root);
          return { root, was: '', ...(at === undefined ? {} : { at }) };
        }),
      ]),
    );
    for (const [id, locks] of relock) commands.push({ type: 'setLocks', id, locks });
    if (preview.modeCleared) commands.push({ type: 'setMode', mode: null });
    if (preview.restoredMode) commands.push({ type: 'setMode', mode: preview.restoredMode });
    commands.push(...relinked, ...sets, { type: 'setLibrary', id: library.id, library: next });
  }

  // ----- what it does to the canvas -----
  let document = doc;
  let failure: CommandError | undefined;
  if (commands.length > 0) {
    const result = applyCommands(doc, commands);
    if (result.ok) {
      document = result.document;
      // Also those inside definitions, which the canvas does not list.
      const rewritten = new Set(sets.map((command) => command.type === 'set' && command.id));
      for (const change of result.changes)
        if (change.section === 'nodes' && rewritten.has(change.key))
          preview.affectedInstances.push(change.key);
    } else failure = result;
  }
  if (!failure) {
    const found = affectedBetween(doc, document);
    preview.instances = found.instances;
    preview.affectedInstances = [
      ...new Set([...found.changed, ...preview.affectedInstances]),
    ].sort();
  }
  preview.names = namesOf(preview, doc, document);

  // ----- whether it may be applied -----
  const refused = standing(!unchanged);
  if (refused) return refused;
  if (preview.localEdits.length > 0 && !options.discardLocalEdits)
    return stop(
      'LOCAL_EDITS',
      'definitions edited in this design would be replaced; run again with --discard-local-edits to replace them',
    );
  if (failure?.code === 'LOCKED') {
    const locked = failure.locked ?? [];
    preview.names = namesOf(
      preview,
      doc,
      document,
      locked.map((v) => v.nodeId),
    );
    return stop(
      'LOCKED',
      `locked layers would change: ${locked
        .slice(0, 5)
        .map((v) => `${v.nodeId} (${v.aspect})`)
        .join(', ')}; unlock them, then run again`,
      { locked },
    );
  }
  if (failure) {
    const first = failure.diagnostics?.find((d) => d.severity === 'error');
    const over = first && overOf(first);
    const subject = first && !over ? subjectOf(first) : undefined;
    if (subject) preview.names = namesOf(preview, doc, document, [subject.id]);
    return stop('INVALID', first?.message ?? failure.message, {
      ...(subject ? { subject } : {}),
      ...(over ? { over } : {}),
    });
  }
  return { preview, commands, document };
}

/** The layer, token or file a diagnostic is about. */
function subjectOf({ path, nodeId }: DesignDiagnostic): NonNullable<Plan['blocked']>['subject'] {
  if (nodeId !== undefined) return { kind: 'layer', id: nodeId };
  const [, section, id] = /^\$\.(nodes|tokens|assets)\.([^.[]+)/.exec(path) ?? [];
  if (id === undefined) return undefined;
  return { kind: section === 'nodes' ? 'layer' : section === 'tokens' ? 'token' : 'asset', id };
}

/** What to do about a result the design could not hold, checked to work where it can be. */
function stepFor(doc: DesignDocument, library: Library, options: PlanOptions, plan: Plan): void {
  const blocked = plan.blocked as NonNullable<Plan['blocked']>;
  const takeTokens = !options.takeTokens;
  const { conflicts } = plan.preview;
  if (
    (!takeTokens || conflicts.length > 0) &&
    !planOnce(doc, library, { ...options, takeTokens }).blocked
  ) {
    blocked.step = takeTokens ? 'takeTokens' : 'keepTokens';
    blocked.message += takeTokens
      ? `; run again with --take-tokens, which takes the library's value for ${conflicts.join(', ')}`
      : "; run again without --take-tokens, which keeps the design's own values";
    return;
  }
  const needs = (library.requires ?? [])
    .filter(({ name, type }) => doc.tokens?.[name]?.type !== type)
    .map((need) => {
      const has = Object.hasOwn(doc.tokens ?? {}, need.name)
        ? doc.tokens?.[need.name]?.type
        : undefined;
      return { ...need, ...(has === undefined ? {} : { has }) };
    });
  if (needs.length > 0) {
    blocked.needs = needs;
    const steps = needs.map(({ name, type, has }) =>
      has === undefined
        ? `add a ${type} token named "${name}" to the design`
        : `change the type of "${name}" from ${has} to ${type}, or rename that token and add a ${type} one`,
    );
    blocked.message += `; ${steps.join(' and ')}, then run again`;
  } else if (blocked.over) blocked.message += `; ${OVER[blocked.over]}, then run again`;
  else blocked.message += '; change what this names in the design, then run again';
}

/** What brings a result back under each limit. */
const OVER: Record<Over, string> = {
  layers: 'take fewer components with --components, or remove layers from the design',
  depth: 'take groups or components of the design out of one another',
  file: 'remove layers or pictures from the design',
  modes: `keep at most ${DESIGN_LIMITS.modes} token modes between the design and the library`,
  tokens: `keep at most ${DESIGN_LIMITS.tokens} tokens between the design and the library`,
  assets: `keep at most ${DESIGN_LIMITS.assets} files between the design and the library`,
  assetBytes: `keep the files of the design and the library under ${DESIGN_LIMITS.totalAssetBytes / 1024 / 1024} MB together`,
};

/** The limit a diagnostic of a design past its bounds is about. */
function overOf({ code, path, message }: DesignDiagnostic): Over | undefined {
  if (code !== 'DESIGN_BOUNDS') return undefined;
  if (message.includes('nested too deeply') || message.includes('tree is too deep')) return 'depth';
  if (path === '$.tokens') return message.endsWith('modes') ? 'modes' : 'tokens';
  if (path === '$.assets') return message.includes('total size') ? 'assetBytes' : 'assets';
  if (path === '$.nodes') return 'layers';
  return path === '$' ? 'file' : undefined;
}

/** The preview and commands that take `library` into the design. */
export function planLibrary(
  doc: DesignDocument,
  library: Library,
  options: PlanOptions = {},
): Plan {
  const plan = planned(doc, library, options);
  if (plan.blocked?.code !== 'ID_TAKEN') return plan;
  // What other ids would not change is said before anyone renames anything.
  const renamed = applyCommands(doc, freeTakenIds(doc, library).commands);
  if (!renamed.ok) return plan;
  const after = planned(renamed.document, library, options);
  const stays =
    after.blocked?.code === 'LOCKED' || (after.blocked?.code === 'INVALID' && !after.blocked.step);
  return stays ? after : plan;
}

function planned(doc: DesignDocument, library: Library, options: PlanOptions): Plan {
  const plan = planOnce(doc, library, options);
  if (plan.blocked?.code === 'INVALID') stepFor(doc, library, options, plan);
  return plan;
}

/** Keep a library at its release until it is unpinned. */
export function pinCommand(doc: DesignDocument, id: string, pinned: boolean): Command | undefined {
  const held = doc.libraries?.find((entry) => entry.id === id);
  if (!held) return undefined;
  const { pinned: _was, ...rest } = held;
  return { type: 'setLibrary', id, library: pinned ? { ...rest, pinned: true } : rest };
}
