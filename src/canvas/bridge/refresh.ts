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
import { toPointer } from '../../spec/json-patch.js';
import { parseSpec } from '../../spec/parse.js';
import { type PatchFileResult, patchSpecFile } from '../../spec/patch-file.js';
import { sha256Bytes } from '../../spec/sha256.js';
import { kindOf, loadInput } from '../io/command.js';
import { writeOutput } from '../io/write-file.js';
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
  /** The block's id, or its position when it has none. */
  block: string;
  path: Segment[];
  snapshot: string;
  source: Source;
  locks: { content?: boolean; geometry?: boolean };
}

interface Page {
  file: string;
  text: string;
  spec: Record<string, unknown>;
  assets: Record<string, Record<string, string>>;
  frames: FrameBlock[];
  ids: Set<string>;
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
  source?: string;
}

function walk(
  value: unknown,
  path: Segment[],
  visit: (node: Record<string, unknown>, path: Segment[]) => void,
): void {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) walk(item, [...path, i], visit);
  } else if (isPlainObject(value)) {
    visit(value as Record<string, unknown>, path);
    for (const [key, child] of Object.entries(value)) walk(child, [...path, key], visit);
  }
}

function readPage(file: string): Page {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new BridgeError(
      'READ_FAILED',
      `cannot read ${file} (${(error as NodeJS.ErrnoException).code ?? 'read failed'})`,
    );
  }
  const spec = parseSpec(text, { source: file });
  if (!isPlainObject(spec) || !Array.isArray(spec.blocks))
    throw new BridgeError('NOT_A_SPEC', `${file} is not a Page Spec`);
  const frames: FrameBlock[] = [];
  const ids = new Set<string>();
  walk(spec.blocks, ['blocks'], (node, path) => {
    if (typeof node.id === 'string') ids.add(node.id);
    if (node.type !== BLOCK) return;
    frames.push({
      block: typeof node.id === 'string' ? node.id : toPointer(path),
      path,
      snapshot: typeof node.snapshot === 'string' ? node.snapshot : '',
      source: isPlainObject(node.source) ? (node.source as Source) : {},
      locks: isPlainObject(node.locks) ? (node.locks as FrameBlock['locks']) : {},
    });
  });
  const assets = (isPlainObject(spec.assets) ? spec.assets : {}) as Page['assets'];
  return { file, text, spec: spec as Record<string, unknown>, assets, frames, ids };
}

function chosen(page: Page, block: string | undefined): FrameBlock {
  const names = page.frames.map((frame) => frame.block).join(', ');
  if (block === undefined) {
    if (page.frames.length === 1) return page.frames[0] as FrameBlock;
    throw new BridgeError(
      'BLOCK_NEEDED',
      page.frames.length === 0
        ? `${page.file} has no canvas-frame block; add one with \`ak-render canvas frame embed\``
        : `${page.file} has several canvas frames; name one with --block (${names})`,
    );
  }
  const found = page.frames.find((frame) => frame.block === block);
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
  try {
    return loadInput(path, kind).document;
  } catch (error) {
    throw new BridgeError('SOURCE_UNREADABLE', (error as Error).message);
  }
}

const shellWord = (value: string): string =>
  /^[\w./:@-]+$/u.test(value) ? value : `"${value.replaceAll('"', '\\"')}"`;

interface Compared {
  state: FrameState;
  fresh?: Snapshot;
  file?: string;
}

function compare(page: Page, frame: FrameBlock, override: string | undefined): Compared {
  const spec = shellWord(page.file);
  const at = `${spec} --block ${shellWord(frame.block)}`;
  const recover = `ak-render canvas frame recover ${at} --out <new.akdesign>`;
  const state = (status: FrameStatus, message: string, next?: string): Compared => ({
    state: {
      block: frame.block,
      status,
      message,
      ...(next ? { next } : {}),
      ...(frame.source.document ? { source: frame.source.document } : {}),
    },
  });
  let pin: ReturnType<typeof pinned>;
  try {
    pin = pinned(page, frame);
  } catch (error) {
    return state(
      'pin-invalid',
      `the pinned copy cannot be read: ${(error as Error).message}`,
      `ak-render canvas frame refresh ${at} --source <design.akdesign>`,
    );
  }
  let file: string;
  let design: DesignDocument;
  try {
    if (override === undefined && !frame.source.document)
      return state(
        'source-missing',
        'the block records no design file; the page shows the pinned copy',
        `ak-render canvas frame status ${at} --source <design.akdesign>, or ${recover}`,
      );
    file = override ?? recorded(page.file, frame.source.document as string);
    if (!existsSync(file) || !statSync(file).isFile())
      return state(
        'source-missing',
        `${frame.source.document ?? file} is not there; the page still shows the pinned copy`,
        `put the file back, name its new place with --source, or run ${recover}`,
      );
    design = loadDesign(file);
  } catch (error) {
    if (!(error instanceof BridgeError)) throw error;
    return state(
      'source-unreadable',
      `${error.message}; the page still shows the pinned copy`,
      `repair the file, name another with --source, or run ${recover}`,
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
    if (!(error instanceof BridgeError)) throw error;
    return state(
      error.code === 'FRAME_GONE' ? 'frame-gone' : 'source-unreadable',
      `${error.message}; the page still shows the pinned copy`,
      `undo that change in the design, or run ${recover}`,
    );
  }
  const same = fresh.text === pin.text;
  return {
    ...state(
      same ? 'current' : 'changed',
      same
        ? 'the pinned copy matches the design'
        : 'the design has changed since this copy was pinned',
      same ? undefined : `ak-render canvas frame refresh ${at}`,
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

function apply(page: Page, ops: unknown[], dryRun: boolean): PatchFileResult {
  const result = patchSpecFile(page.file, ops, { dryRun });
  if (!result.applied || result.errors > result.baseErrors) {
    const first = result.diagnostics.find((d) => d.severity === 'error');
    throw new BridgeError(
      'PAGE_REFUSED',
      `nothing was written: ${first?.path ?? '$'}: ${first?.message ?? 'the page would not build'}`,
    );
  }
  if (!dryRun && !result.written)
    throw new BridgeError('PAGE_REFUSED', result.diagnostics[0]?.message ?? 'nothing was written');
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
  const page = readPage(specFile);
  const design = loadDesign(request.design);
  const snapshot = extractSnapshot(design, request.frame, nodeDecompressors);
  const { id, entry } = assetOf(snapshot);
  const base =
    request.block ??
    (`design-${request.frame}`
      .toLowerCase()
      .replace(/[^a-z0-9-]+/gu, '-')
      .slice(0, 48) ||
      'design');
  if (request.block !== undefined && page.ids.has(request.block))
    throw new BridgeError('BLOCK_ID_TAKEN', `the page already has a block "${request.block}"`);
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
  return { block, asset: id, recorded: path, written: result.written };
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
  if (frame.locks.content)
    throw new BridgeError(
      'LOCKED',
      `block "${frame.block}" has a content lock; remove locks.content from it to refresh`,
    );
  // A pin that cannot be read is replaced from the design it names.
  let compared = compare(page, frame, options.source);
  if (compared.state.status === 'pin-invalid' && options.source) {
    const design = loadDesign(options.source);
    const id = frame.source.frame;
    if (!id || (frame.source.documentId && design.id !== frame.source.documentId))
      throw new BridgeError('SOURCE_MISMATCH', 'that design is not the one this block records');
    compared = {
      state: { ...compared.state, status: 'changed' },
      fresh: extractSnapshot(design, id, nodeDecompressors),
      file: options.source,
    };
  }
  const { state, fresh, file } = compared;
  if (!fresh || !file)
    throw new BridgeError(
      state.status.toUpperCase().replaceAll('-', '_'),
      `${state.message}${state.next ? `. Next: ${state.next}` : ''}`,
    );
  const { id, entry } = assetOf(fresh);
  const moved = options.source ? recordable(specFile, options.source) : undefined;
  if (state.status === 'current' && (moved === undefined || moved === frame.source.document))
    return { block: frame.block, changed: false, written: false, layers: [] as string[] };

  const size = (doc: DesignDocument) => {
    const root = doc.nodes[doc.children[0] as string];
    return `${root?.width} × ${root?.height}`;
  };
  let before: DesignDocument | undefined;
  try {
    before = pinned(page, frame).document;
  } catch {
    before = undefined;
  }
  if (frame.locks.geometry && before && size(before) !== size(fresh.document))
    throw new BridgeError(
      'LOCKED',
      `block "${frame.block}" has a geometry lock and the frame changed from ${size(before)} to ${size(fresh.document)}; remove locks.geometry to take it`,
    );
  const old = frame.snapshot.slice('asset:'.length);
  let users = 0;
  walk(page.spec.blocks, [], (node) => {
    for (const value of Object.values(node)) if (value === frame.snapshot) users += 1;
  });
  const at = toPointer(frame.path);
  const ops = [
    ...(page.spec.assets === undefined ? [{ op: 'add', path: '/assets', value: {} }] : []),
    { op: 'add', path: `/assets/${id}`, value: entry },
    { op: 'add', path: `${at}/snapshot`, value: `asset:${id}` },
    ...(users === 1 && old !== id && Object.hasOwn(page.assets, old)
      ? [{ op: 'remove', path: `/assets/${old}` }]
      : []),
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
