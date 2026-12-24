/**
 * The explicit steps between a page and the design files its frames came from:
 * pin a frame, say how a pinned copy compares with its source, refresh one
 * copy, and write a copy back out as a design file. Each call edits at most the
 * one spec it was given, and nothing here runs while a page is built.
 */

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { DesignDocument } from '../../design/types.js';
import { isPlainObject } from '../../json.js';
import { NODE_ID_PATTERN } from '../../registry/prop-schema.js';
import { quote, shellField, shellNote } from '../../shell-quote.js';
import { toPointer } from '../../spec/json-patch.js';
import { parseSpec } from '../../spec/parse.js';
import { type PatchFileResult, patchSpecFile } from '../../spec/patch-file.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { kindOf, loadInput } from '../io/command.js';
import type { CanvasIoDiagnostic } from '../io/diagnostics.js';
import { prepareFrame } from '../io/export-frame.js';
import { reportFrame } from '../io/export-judge.js';
import { warningsOf } from '../io/export-visual.js';
import { writeOutput } from '../io/write-file.js';
import { printable } from '../library/printable.js';
import { nodeDecompressors } from '../text/node-fonts.js';
import { loadSnapshot, readSnapshotAsset } from './asset.js';
import { BridgeError, extractSnapshot, SNAPSHOT_TYPE, type Snapshot } from './snapshot.js';

type Segment = string | number;

const BLOCK = 'canvas-frame';

interface Source {
  document?: string;
  documentId?: string;
  frame?: string;
}

export interface FrameBlock {
  /** The block's id, or its position when it has no usable one. */
  block: string;
  /** The id as written, when it is text. */
  id?: string;
  /** The block has an id that is not one, so no command is built for it. */
  badId: boolean;
  path: Segment[];
  snapshot: string;
  /** Only the parts of `source` that are text. */
  source: Source;
  /** The first part of `source` that is not what it must be. */
  badSource?: string;
  locks: { content?: boolean; geometry?: boolean };
  /** `locks` says something this cannot read, so it is taken to lock. */
  badLocks: boolean;
}

interface Page {
  file: string;
  text: string;
  spec: Record<string, unknown>;
  assets: Record<string, Record<string, string>>;
  frames: FrameBlock[];
  ids: Map<string, number>;
  /** Where a YAML alias contains itself; such a page cannot be rewritten. */
  cycle?: string;
}

export type FrameStatus =
  | 'current'
  | 'changed'
  | 'source-missing'
  | 'source-unreadable'
  | 'source-mismatch'
  | 'frame-gone'
  | 'pin-invalid';

export interface FrameState {
  block: string;
  status: FrameStatus;
  message: string;
  /** The command or step that resolves it, when there is one to take. */
  next?: string;
  /** Set on Windows when only PowerShell reads `next` as meant. */
  shell?: 'powershell';
  source?: string;
}

/** Every map in a value, once per place; a value inside itself is not entered. */
function walk(
  value: unknown,
  path: Segment[],
  visit: (node: Record<string, unknown>, path: Segment[]) => void,
  cycle: (path: Segment[]) => void = () => {},
  above: Set<unknown> = new Set(),
): void {
  if (!Array.isArray(value) && !isPlainObject(value)) return;
  if (above.has(value)) {
    cycle(path);
    return;
  }
  above.add(value);
  if (!Array.isArray(value)) visit(value as Record<string, unknown>, path);
  const entries: Array<[Segment, unknown]> = Array.isArray(value)
    ? [...value.entries()]
    : Object.entries(value as Record<string, unknown>);
  for (const [key, child] of entries) walk(child, [...path, key], visit, cycle, above);
  above.delete(value);
}

function readSource(value: unknown): Pick<FrameBlock, 'source' | 'badSource'> {
  if (value === undefined) return { source: {} };
  if (!isPlainObject(value)) return { source: {}, badSource: 'source' };
  const source: Source = {};
  let badSource: string | undefined;
  for (const key of ['document', 'documentId', 'frame'] as const) {
    const part = (value as Record<string, unknown>)[key];
    if (typeof part === 'string') source[key] = part;
    else if (part !== undefined) badSource ??= `source.${key}`;
  }
  return { source, ...(badSource ? { badSource } : {}) };
}

function readLocks(value: unknown): Pick<FrameBlock, 'locks' | 'badLocks'> {
  const locks = (isPlainObject(value) ? value : {}) as Record<string, unknown>;
  const badLocks =
    (value !== undefined && !isPlainObject(value)) ||
    Object.entries(locks).some(
      ([key, flag]) => (key !== 'content' && key !== 'geometry') || typeof flag !== 'boolean',
    );
  return { locks: locks as FrameBlock['locks'], badLocks };
}

function readPage(file: string, missing = 'check the page path'): Page {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'read failed';
    throw new BridgeError(
      'READ_FAILED',
      `cannot read ${file} (${code})${code === 'ENOENT' ? `; ${missing}` : ''}`,
    );
  }
  if (/^\uFEFF?\s*</u.test(text))
    throw new BridgeError(
      'NOT_A_SPEC',
      `${file} is a rendered page; name the Page Spec it was built from, a .yaml or .json file`,
    );
  const spec = parseSpec(text, { source: file });
  if (isPlainObject(spec) && spec.kind === 'deck')
    throw new BridgeError(
      'NOT_A_SPEC',
      `${file} is a deck, and \`canvas frame\` works on Page Specs only`,
    );
  if (!isPlainObject(spec) || !Array.isArray(spec.blocks))
    throw new BridgeError(
      'NOT_A_SPEC',
      `${file} is not a Page Spec; name a .yaml or .json file with \`version\`, \`meta.title\` and \`blocks\``,
    );
  const frames: FrameBlock[] = [];
  const ids = new Map<string, number>();
  let cycle: string | undefined;
  walk(
    spec.blocks,
    ['blocks'],
    (node, path) => {
      const id = typeof node.id === 'string' ? node.id : undefined;
      if (id !== undefined) ids.set(id, (ids.get(id) ?? 0) + 1);
      if (node.type !== BLOCK) return;
      const usable = id !== undefined && NODE_ID_PATTERN.test(id);
      frames.push({
        block: usable ? id : toPointer(path),
        ...(id === undefined ? {} : { id }),
        badId: node.id !== undefined && !usable,
        path,
        snapshot: typeof node.snapshot === 'string' ? node.snapshot : '',
        ...readSource(node.source),
        ...readLocks(node.locks),
      });
    },
    (path) => {
      cycle ??= toPointer(path);
    },
  );
  const assets = (isPlainObject(spec.assets) ? spec.assets : {}) as Page['assets'];
  return {
    file,
    text,
    spec: spec as Record<string, unknown>,
    assets,
    frames,
    ids,
    ...(cycle ? { cycle } : {}),
  };
}

function chosen(page: Page, block: string | undefined): FrameBlock {
  const names = page.frames.map((frame) => frame.block).join(', ');
  if (block === undefined) {
    if (page.frames.length === 1) return page.frames[0] as FrameBlock;
    throw new BridgeError(
      'BLOCK_NEEDED',
      page.frames.length === 0
        ? `${page.file} has no canvas-frame block; add one with \`ak-render canvas frame embed ${quote(page.file)} <design.akdesign> --frame <id> --alt <text>\`${shellNote(quote(page.file))}`
        : `${page.file} has several canvas frames; name one with --block (${names})`,
    );
  }
  const found = page.frames.find((frame) => frame.block === block || frame.id === block);
  if (!found)
    throw new BridgeError(
      'NO_SUCH_BLOCK',
      `${page.file} has no canvas-frame block "${block}"${names ? `; it has ${names}` : ''}`,
    );
  return found;
}

function assetsOf(page: Page) {
  return new Map(
    Object.entries(page.assets).map(([id, asset]) => [
      id,
      { id, ...(asset as { type: string; data: string; sha256?: string }), bytes: 0 },
    ]),
  );
}

function pinned(page: Page, frame: FrameBlock) {
  return loadSnapshot(readSnapshotAsset(frame.snapshot, assetsOf(page) as never));
}

/**
 * A source path recorded in a spec names a file in the spec's folder or below
 * it; anything else, including a link that leads out, is not followed.
 */
function recorded(specFile: string, path: string): string {
  const folder = dirname(resolve(specFile));
  const target = resolve(folder, ...path.split('/'));
  const inside = (from: string, to: string) => {
    const rest = relative(from, to);
    return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
  };
  if (
    isAbsolute(path) ||
    !inside(folder, target) ||
    (existsSync(target) && !inside(realpathSync(folder), realpathSync(target)))
  )
    throw new BridgeError(
      'SOURCE_UNREADABLE',
      `"${path}" leaves the spec's folder, so it is not read; name the design with --source`,
    );
  return target;
}

/** The path to record for a design, when it sits under the spec's folder. */
function recordable(specFile: string, design: string): string | undefined {
  const path = relative(dirname(resolve(specFile)), resolve(design))
    .split(sep)
    .join('/');
  return path === '' || path === '..' || path.startsWith('../') || isAbsolute(path)
    ? undefined
    : path;
}

function loadDesign(path: string): DesignDocument {
  const kind = kindOf(path);
  if (kind !== 'json' && kind !== 'yaml')
    throw new BridgeError(
      'SOURCE_UNREADABLE',
      `${path} is not a .akdesign, .json or .yaml design; import a package first with \`ak-render canvas import\``,
    );
  if (!existsSync(path))
    throw new BridgeError(
      'SOURCE_UNREADABLE',
      `there is no design file at ${path}; check the path, then run the command again`,
    );
  try {
    return loadInput(path, kind).document;
  } catch (error) {
    throw new BridgeError('SOURCE_UNREADABLE', (error as Error).message);
  }
}

/** Pin a frame of the design read from `file`, naming that file in a refusal. */
function pinFrom(design: DesignDocument, frameId: string, file: string): Snapshot {
  try {
    return extractSnapshot(design, frameId, nodeDecompressors);
  } catch (error) {
    if (!(error instanceof BridgeError)) throw error;
    throw new BridgeError(error.code, `${file}: ${error.message}`);
  }
}

interface Compared {
  state: FrameState;
  fresh?: Snapshot;
  file?: string;
}

const sizeOf = (doc: DesignDocument) => {
  const root = doc.nodes[doc.children[0] as string];
  return `${root?.width} × ${root?.height}`;
};

function compare(page: Page, frame: FrameBlock, override: string | undefined): Compared {
  const spec = quote(page.file);
  const name = `block "${frame.block}"`;
  // A command is only offered when everything in it can be typed safely.
  const unusable = [page.file, override ?? ''].some((name) => printable(name) !== name)
    ? 'give the page and design files names without control characters, then run the status check again'
    : frame.badId
      ? `give the block at ${toPointer(frame.path)} a valid id (lowercase letters, digits and dashes) in ${page.file}, then run the status check again`
      : undefined;
  const at = `${spec} --block ${quote(frame.block)}`;
  const command = (verb: string, more = '') =>
    unusable ?? `ak-render canvas frame ${verb} ${at}${more}`;
  const recover = command('recover', ' --out <new.akdesign>');
  const orRecover = unusable ?? recover;
  // A next step goes on with the design that was compared here.
  const from = override === undefined ? '' : ` --source ${quote(override)}`;
  const designWord = override === undefined ? '<design.akdesign>' : quote(override);
  const state = (status: FrameStatus, message: string, next?: string): Compared => ({
    state: {
      block: frame.block,
      status,
      message,
      ...(next ? { next, ...shellField(next) } : {}),
      ...(frame.source.document ? { source: frame.source.document } : {}),
    },
  });
  /** What has to go first when a lock would refuse the refresh. */
  const unlocked = (next: string, resized: boolean): string => {
    const held = [
      ...(frame.locks.content ? ['locks.content'] : []),
      ...(frame.locks.geometry && resized ? ['locks.geometry'] : []),
    ].join(' and ');
    const lock = frame.badLocks
      ? `correct locks of ${name} in ${page.file} (only content and geometry, each true or false)`
      : held
        ? `remove ${held} from ${name} in ${page.file}`
        : undefined;
    return lock && !unusable ? `${lock}, then run ${next}` : next;
  };
  let pin: ReturnType<typeof pinned>;
  try {
    pin = pinned(page, frame);
  } catch (error) {
    return state(
      'pin-invalid',
      `the pinned copy cannot be read: ${(error as Error).message}`,
      frame.source.frame === undefined
        ? `delete ${name} from ${page.file}, then run ak-render canvas frame embed ${spec} ${designWord} --frame <id> --alt <text>`
        : unlocked(command('refresh', ` --source ${designWord}`), true),
    );
  }
  if (frame.badSource && !(frame.badSource === 'source.document' && override !== undefined))
    return state(
      'source-unreadable',
      `${name}: ${frame.badSource} is not ${frame.badSource === 'source' ? 'a map' : 'text'}; the page still shows the pinned copy`,
      `correct or remove ${frame.badSource} of that block in ${page.file}, then run the status check again`,
    );
  let file: string;
  let design: DesignDocument;
  try {
    if (override === undefined && !frame.source.document)
      return state(
        'source-missing',
        'the block records no design file; the page shows the pinned copy',
        unusable ?? `${command('status', ' --source <design.akdesign>')}, or ${recover}`,
      );
    file = override ?? recorded(page.file, frame.source.document as string);
    if (!existsSync(file) || !statSync(file).isFile())
      return state(
        'source-missing',
        `${override ?? frame.source.document} is not there; the page still shows the pinned copy`,
        `put the file back, name its new place with --source, or run ${orRecover}`,
      );
    design = loadDesign(file);
  } catch (error) {
    if (!(error instanceof BridgeError)) throw error;
    return state(
      'source-unreadable',
      `${error.message}; the page still shows the pinned copy`,
      `repair the file, name another with --source, or run ${orRecover}`,
    );
  }
  const expected = frame.source.documentId ?? pin.document.id;
  if (design.id !== expected)
    return state(
      'source-mismatch',
      `that file is another design (${design.id}), not the one pinned here (${expected}); nothing was changed`,
      `name the right file with --source, or embed the new design as its own block`,
    );
  let fresh: Snapshot;
  try {
    fresh = extractSnapshot(design, frame.source.frame ?? pin.frameId, nodeDecompressors);
  } catch (error) {
    // Whatever a design does wrong stays with its own block.
    const gone = error instanceof BridgeError && error.code === 'FRAME_GONE';
    return state(
      gone ? 'frame-gone' : 'source-unreadable',
      `${(error as Error).message}; the page still shows the pinned copy`,
      `undo that change or repair the design, or run ${orRecover}`,
    );
  }
  const same = fresh.text === pin.text;
  const resized = sizeOf(pin.document) !== sizeOf(fresh.document);
  return {
    ...state(
      same ? 'current' : 'changed',
      same
        ? 'the pinned copy matches the design'
        : 'the design has changed since this copy was pinned',
      same ? undefined : unlocked(command('refresh', from), resized),
    ),
    fresh,
    file,
  };
}

export function frameStatus(
  specFile: string,
  options: { block?: string | undefined; source?: string | undefined } = {},
): FrameState[] {
  const page = readPage(specFile);
  const frames =
    options.block === undefined && options.source === undefined
      ? page.frames
      : [chosen(page, options.block)];
  return frames.map((frame) => compare(page, frame, options.source).state);
}

function assetOf(snapshot: Snapshot) {
  const bytes = new TextEncoder().encode(snapshot.text);
  const sha256 = sha256Bytes(bytes);
  return {
    id: `canvas-${sha256.slice(0, 16)}`,
    entry: { type: SNAPSHOT_TYPE, data: Buffer.from(bytes).toString('base64'), sha256 },
  };
}

/**
 * What the drawing of a pinned copy will not do as the design does, as an HTML
 * export of the same frame would say it.
 */
function drawingWarnings({ document }: Snapshot): CanvasIoDiagnostic[] {
  const frameId = document.children[0] as string;
  const frame = prepareFrame(document, frameId, 'html', nodeDecompressors);
  return [
    ...frame.warnings,
    ...warningsOf(frameId, reportFrame(frame, 'html'), 'html')
      // A widget is a box with a name in the design too, so that is no change.
      .filter(
        ({ path }) =>
          document.nodes[path.slice('nodes.'.length).split('/').at(-1) as string]?.type !==
          'widget',
      )
      // There is no report file here to look names up in.
      .map((found) => ({
        ...found,
        message: found.message.replace('; the report names them', ''),
      })),
  ];
}

function apply(page: Page, ops: unknown[], dryRun: boolean): PatchFileResult {
  if (page.cycle)
    throw new BridgeError(
      'PAGE_REFUSED',
      `nothing was written: a YAML alias in ${page.file} contains itself at ${page.cycle}; remove that alias`,
    );
  // The ops were worked out from the text as read, and mean nothing elsewhere.
  const result = patchSpecFile(page.file, ops, { dryRun, expect: page.text });
  if (result.diagnostics[0]?.code === 'SPEC_PATCH_CONFLICT')
    throw new BridgeError(
      'PAGE_CHANGED',
      `${page.file} changed while the frame was being prepared; nothing was written; run the command again`,
    );
  if (!result.applied || result.errors > result.baseErrors) {
    const first = result.diagnostics.find((d) => d.severity === 'error');
    const message = first?.message ?? 'the page would not build';
    const full = /a patched spec holds at most (\d+) bytes/u.exec(message);
    throw new BridgeError(
      'PAGE_REFUSED',
      full
        ? `nothing was written: with this copy ${page.file} would hold more than a page can, ${Number(full[1]) / 1024 / 1024} MiB in all; use smaller pictures or fonts in this frame, or remove another frame or embedded file from the page`
        : // A path into the edit this made means nothing to the reader.
          `nothing was written: ${first?.path.startsWith('ops[') ? '' : `${first?.path ?? '$'}: `}${message}`,
    );
  }
  return result;
}

export interface EmbedRequest {
  design: string;
  frame: string;
  alt: string;
  caption?: string | undefined;
  block?: string | undefined;
  dryRun?: boolean | undefined;
}

export function embedFrame(specFile: string, request: EmbedRequest) {
  const page = readPage(
    specFile,
    'create the page first, a Page Spec with `version`, `meta.title` and `blocks`, then run this again',
  );
  const design = loadDesign(request.design);
  const snapshot = pinFrom(design, request.frame, request.design);
  const { id, entry } = assetOf(snapshot);
  const base =
    request.block ??
    (`design-${request.frame}`
      .toLowerCase()
      .replace(/[^a-z0-9-]+/gu, '-')
      .slice(0, 48) ||
      'design');
  if (request.block !== undefined && page.ids.has(request.block)) {
    const frame = page.frames.some((f) => f.id === request.block);
    throw new BridgeError(
      'BLOCK_ID_TAKEN',
      `the page already has a block "${request.block}"; choose another --block${frame ? `, or update that drawing with \`ak-render canvas frame refresh ${quote(specFile)} --block ${quote(request.block)}\`${shellNote(quote(specFile))}` : ''}`,
    );
  }
  let block = base;
  for (let n = 2; page.ids.has(block); n += 1) block = `${base}-${n}`;
  const path = recordable(specFile, request.design);
  const ops = [
    ...(page.spec.assets === undefined ? [{ op: 'add', path: '/assets', value: {} }] : []),
    { op: 'add', path: `/assets/${id}`, value: entry },
    {
      op: 'add',
      path: '/blocks/-',
      value: {
        type: BLOCK,
        id: block,
        alt: request.alt,
        ...(request.caption ? { caption: request.caption } : {}),
        snapshot: `asset:${id}`,
        source: {
          ...(path ? { document: path } : {}),
          documentId: design.id,
          frame: request.frame,
        },
      },
    },
  ];
  const result = apply(page, ops, request.dryRun === true);
  return {
    block,
    asset: id,
    recorded: path,
    written: result.written,
    warnings: drawingWarnings(snapshot),
  };
}

export function refreshFrame(
  specFile: string,
  options: {
    block?: string | undefined;
    source?: string | undefined;
    dryRun?: boolean | undefined;
  } = {},
) {
  const page = readPage(specFile);
  const frame = chosen(page, options.block);
  if (frame.badLocks)
    throw new BridgeError(
      'LOCKED',
      `block "${frame.block}": locks must hold only content and geometry, each true or false; correct it in ${page.file} before refreshing`,
    );
  if (frame.locks.content) {
    const { state } = compare(page, frame, options.source);
    // For a changed design the status names every lock that is in the way.
    const next = state.status === 'changed' ? state.next : undefined;
    throw new BridgeError(
      'LOCKED',
      `block "${frame.block}" has a content lock. Next${next ? shellNote(next) : ''}: ${next ?? 'remove locks.content from it to refresh'}`,
    );
  }
  // A pin that cannot be read is replaced from the design it names.
  let compared = compare(page, frame, options.source);
  if (
    compared.state.status === 'pin-invalid' &&
    options.source &&
    frame.source.frame !== undefined &&
    !frame.badSource
  ) {
    const design = loadDesign(options.source);
    const id = frame.source.frame;
    if (frame.source.documentId && design.id !== frame.source.documentId)
      throw new BridgeError(
        'SOURCE_MISMATCH',
        'that design is not the one this block records; name the right file with --source, or embed the new design as its own block',
      );
    compared = {
      state: { ...compared.state, status: 'changed' },
      fresh: pinFrom(design, id, options.source),
      file: options.source,
    };
  }
  const { state, fresh, file } = compared;
  if (!fresh || !file) {
    const design = options.source ?? frame.source.document;
    throw new BridgeError(
      state.status.toUpperCase().replaceAll('-', '_'),
      `${design && state.status === 'source-unreadable' ? `${design}: ` : ''}${state.message}${state.next ? `. Next${shellNote(state.next)}: ${state.next}` : ''}`,
    );
  }
  const { id, entry } = assetOf(fresh);
  const moved = options.source ? recordable(specFile, options.source) : undefined;
  if (state.status === 'current' && (moved === undefined || moved === frame.source.document))
    return {
      block: frame.block,
      changed: false,
      written: false,
      layers: [] as string[],
      warnings: [] as CanvasIoDiagnostic[],
    };

  let before: DesignDocument | undefined;
  try {
    before = pinned(page, frame).document;
  } catch {
    before = undefined;
  }
  if (frame.locks.geometry && !before)
    throw new BridgeError(
      'LOCKED',
      `block "${frame.block}" has a geometry lock and its pinned copy cannot be read to compare sizes; remove locks.geometry to take the new size`,
    );
  if (frame.locks.geometry && before && sizeOf(before) !== sizeOf(fresh.document))
    throw new BridgeError(
      'LOCKED',
      `block "${frame.block}" has a geometry lock and the frame changed from ${sizeOf(before)} to ${sizeOf(fresh.document)}; remove locks.geometry to take it`,
    );
  const old = frame.snapshot.slice('asset:'.length);
  let users = 0;
  walk(page.spec.blocks, [], (node) => {
    for (const value of Object.values(node)) if (value === frame.snapshot) users += 1;
  });
  // By id where it names one block, so the ops cannot land on a neighbour.
  const at =
    !frame.badId && frame.id !== undefined && page.ids.get(frame.id) === 1
      ? `/blocks/@${frame.id}`
      : toPointer(frame.path);
  const ops = [
    ...(page.spec.assets === undefined ? [{ op: 'add', path: '/assets', value: {} }] : []),
    // The old copy goes first, so that it does not count against the page's size.
    ...(users === 1 && old !== id && Object.hasOwn(page.assets, old)
      ? [{ op: 'remove', path: `/assets/${old}` }]
      : []),
    { op: 'add', path: `/assets/${id}`, value: entry },
    { op: 'add', path: `${at}/snapshot`, value: `asset:${id}` },
    ...(moved === undefined
      ? []
      : [{ op: 'add', path: `${at}/source`, value: { ...frame.source, document: moved } }]),
  ];
  const result = apply(page, ops, options.dryRun === true);
  return {
    block: frame.block,
    changed: true,
    written: result.written,
    layers: before ? changedLayers(before, fresh.document) : [],
    warnings: drawingWarnings(fresh),
  };
}

/** Which layers differ between two pinned copies, by id. */
function changedLayers(before: DesignDocument, after: DesignDocument): string[] {
  const ids = new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)]);
  return [...ids]
    .sort()
    .filter((id) => JSON.stringify(before.nodes[id]) !== JSON.stringify(after.nodes[id]));
}

/**
 * Write a pinned copy out as a design file of its own, so a lost source can be
 * opened and edited again. The design keeps its id, so `--source` accepts it.
 */
export function recoverFrame(
  specFile: string,
  options: { out: string; block?: string | undefined; dryRun?: boolean | undefined },
) {
  const page = readPage(specFile);
  const frame = chosen(page, options.block);
  const pin = pinned(page, frame);
  const kind = kindOf(options.out);
  if (kind !== 'json' && kind !== 'yaml')
    throw new BridgeError(
      'OUTPUT_REFUSED',
      `${options.out} was not written; end the --out name in .akdesign, .json or .yaml, so that it can be read back`,
    );
  if (!options.dryRun) {
    const problem = writeOutput(options.out, new TextEncoder().encode(pin.text), false, specFile);
    if (problem)
      throw new BridgeError(
        'OUTPUT_REFUSED',
        `${options.out} was not written (${problem}); name a new file in an existing folder with --out`,
      );
  }
  return { block: frame.block, output: options.out, written: !options.dryRun };
}
