/**
 * What a whole batch of commands comes to, judged apart from how it was
 * written: the fields of a layer that was removed and made again, and the
 * layers outside the grant that look or sit differently. What the batch newly
 * covers is in `covering.ts`.
 */
import { applyChanges } from '../../design/commands/apply.js';
import { movingLinks } from '../../design/commands/aspects.js';
import type { Change } from '../../design/commands/types.js';
import { parentIndex, subtreeIds } from '../../design/tree.js';
import type { DesignDocument, DesignNode } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';
import { type ResolvedScene, resolveScene } from '../render/resolved.js';
import { createFontRegistry, documentFonts } from '../text/fonts.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import { clip } from './answers.js';
import {
  classOfField,
  type EditClass,
  type Grant,
  type Rejection,
  runClasses,
  scopeOf,
} from './grants.js';
import { CANVAS_AGENT_LIMITS } from './limits.js';
import { OTHER_LAYER_FIELDS, overrideEdits } from './overrides.js';

/** The design as it is drawn: the layout, the text set and tokens filled in. */
export function sceneOf(document: DesignDocument): ResolvedScene {
  const fonts = createFontRegistry(documentFonts(document, nodeDecompressors).faces);
  return resolveScene(document, fonts);
}

const same = (a: unknown, b: unknown) =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    canonicalStringify(a as JsonValue) === canonicalStringify(b as JsonValue));

const collect = (into: Rejection[], rejection: Rejection) => {
  if (into.length < CANVAS_AGENT_LIMITS.rejections) into.push(rejection);
};

const childList = (document: DesignDocument, parent: string | null): string[] =>
  parent === null
    ? document.children
    : ((document.nodes[parent] as { children?: string[] } | undefined)?.children ?? []);

/**
 * A layer that was removed and made again under the same id is an edit of that
 * layer: every field that differs, and a new place, needs its class.
 */
export function checkReplaced(
  before: DesignDocument,
  after: DesignDocument,
  grant: Grant,
  made: ReadonlySet<string>,
): Rejection[] {
  const rejected: Rejection[] = [];
  const was = parentIndex(before);
  const now = parentIndex(after);
  for (const id of made) {
    if (!Object.hasOwn(before.nodes, id) || !Object.hasOwn(after.nodes, id)) continue;
    const a = before.nodes[id] as unknown as Record<string, unknown>;
    const b = after.nodes[id] as unknown as Record<string, unknown>;
    const needed = new Set<EditClass | undefined>();
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (field === 'id' || field === 'children' || field === 'locks') continue;
      // Judged together below: an entry may move from one of these to another.
      if (b.type === 'instance' && (OTHER_LAYER_FIELDS as readonly string[]).includes(field))
        continue;
      if (same(a[field], b[field])) continue;
      if (field === 'runs') for (const used of runClasses(a.runs, b.runs)) needed.add(used);
      else needed.add(field === 'type' ? 'content' : classOfField(field));
    }
    if (b.type === 'instance')
      for (const edit of overrideEdits({
        instance: after.nodes[id] as DesignNode,
        nodes: after.nodes,
        document: before,
        before: a,
        after: b,
      }))
        for (const used of edit.classes) needed.add(used);
    const parent = was.get(id) ?? null;
    if ((now.get(id) ?? null) !== parent) needed.add('geometry');
    else {
      const old = childList(before, parent);
      const next = childList(after, parent);
      const at = [old.indexOf(id), next.indexOf(id)] as const;
      const restacked = old.some((other) => {
        const moved = next.indexOf(other);
        return other !== id && moved >= 0 && old.indexOf(other) < at[0] !== moved < at[1];
      });
      if (restacked) needed.add('geometry');
    }
    if (needed.has(undefined))
      collect(rejected, {
        objectId: clip(id),
        reason: 'not-allowed',
        message: 'making it again changes a field an agent may not set',
      });
    const missing = [...needed].filter(
      (name): name is EditClass => name !== undefined && !grant.classes.includes(name),
    );
    if (missing.length > 0)
      collect(rejected, {
        objectId: clip(id),
        reason: 'class',
        message: `making it again changes its ${missing.join(' and ')}, which the grant does not allow`,
      });
  }
  return rejected;
}

/** Everything that decides how a resolved layer looks and where it sits. */
export function looks(scene: ResolvedScene, key: string): string {
  const item = scene.items.get(key);
  if (item === undefined) return '';
  const { x, y, width, height, matrix } = item.shown;
  const { children: _, ...node } = item.node as unknown as Record<string, unknown>;
  return canonicalStringify(
    JSON.parse(JSON.stringify({ x, y, width, height, matrix, node })) as JsonValue,
  );
}

/** `before` with only what the batch did to the granted components and tokens. */
function sharedOnly(
  before: DesignDocument,
  after: DesignDocument,
  changes: readonly Change[],
  grant: Grant,
): DesignDocument {
  const nodes = new Set<string>();
  const tokens = new Set<string>();
  for (const entry of grant.sharedDefinitions) {
    if (entry.startsWith('token:')) tokens.add(entry.slice(6));
    else
      for (const document of [before, after])
        if (Object.hasOwn(document.nodes, entry))
          for (const id of subtreeIds(document, entry)) nodes.add(id);
  }
  return applyChanges(
    before,
    changes.filter((change) =>
      change.section === 'nodes'
        ? nodes.has(change.key)
        : change.section === 'tokens' && tokens.has(change.key),
    ),
    'after',
  );
}

export interface Effects {
  rejected: Rejection[];
  /** Layers outside the grant that a granted component or token changed. */
  also: string[];
}

/**
 * Layers outside the grant that look or sit differently afterwards, such as a
 * sibling that auto layout moves or a parent that grows with its content. One
 * is excused only when the batch's changes to the granted shared definitions,
 * applied alone, give it exactly the same result.
 */
export function checkShifts(
  before: DesignDocument,
  after: DesignDocument,
  changes: readonly Change[],
  grant: Grant,
  scenes: { was: ResolvedScene; now: ResolvedScene },
): Effects {
  const { was, now } = scenes;
  const scope = scopeOf(before, grant);
  let alone: ResolvedScene | undefined;
  const rejected: Rejection[] = [];
  const also: string[] = [];
  const keys = new Set([...was.items.keys(), ...now.items.keys()]);
  // Include modified native records even if layout did not place them.
  for (const change of changes) if (change.section === 'nodes') keys.add(change.key);
  for (const key of keys) {
    // No agent grant includes motion. Check the final expanded layers too:
    // an instance swap, insert or delete can change links without setting them.
    const old = was.items.get(key)?.node ?? before.nodes[key];
    const next = now.items.get(key)?.node ?? after.nodes[key];
    if ((old?.links || next?.links) && !same(movingLinks(old), movingLinks(next))) {
      collect(rejected, {
        objectId: clip(key),
        reason: 'not-allowed',
        message: 'only a person can change a moving prototype transition',
      });
      continue;
    }
    const owner = key.split('/')[0] as string;
    // A layer the commands made, which was judged when they were.
    if (!Object.hasOwn(before.nodes, owner) || scope.covers(owner)) continue;
    const result = looks(now, key);
    if (looks(was, key) === result) continue;
    if (grant.sharedDefinitions.length > 0)
      alone ??= sceneOf(sharedOnly(before, after, changes, grant));
    if (alone && looks(alone, key) === result) also.push(clip(key));
    else
      collect(rejected, {
        objectId: clip(key),
        reason: 'indirect',
        message: 'this layer is outside the grant and the change would alter or move it',
      });
  }
  return { rejected, also: also.slice(0, CANVAS_AGENT_LIMITS.rejections) };
}
