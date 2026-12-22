/**
 * The portable package: one zip holding a design, the bytes of its assets and,
 * only when asked for, earlier versions of it.
 *
 *   manifest.json
 *   design.akdesign            the design file, asset bytes taken out
 *   assets/<sha256>.<ext>
 *   history/<nnnn>.akdesign    only with `includeHistory`
 *
 * The manifest says which assets of each design had their bytes taken out, so
 * reading gives back the design that was written. Drafts are never packaged.
 */
import { createHash } from 'node:crypto';
import type { DesignRevision } from '../../design/commands/store.js';
import { hasFontSignature } from '../../design/font-assets.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { parseDesign } from '../../design/parse.js';
import { designHash, serializeDesign } from '../../design/serialize.js';
import type { Asset, DesignDocument } from '../../design/types.js';
import { validateDesign } from '../../design/validate.js';
import { isPlainObject } from '../../json.js';
import { signatureMatches } from '../../spec/embedded-assets.js';
import {
  type CanvasIoDiagnostic,
  CanvasIoError,
  type CanvasIoFailure,
  firstError,
  warning,
} from './diagnostics.js';
import { CANVAS_IO_LIMITS } from './limits.js';
import { readZip, writeZip, type ZipEntry } from './zip.js';

export const DESIGN_PACKAGE_EXTENSION = '.akdesign.zip';
const FORMAT = 'akdesign-package';
const VERSION = 1;
const MANIFEST = 'manifest.json';
const DESIGN = 'design.akdesign';

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'font/woff2': 'woff2',
  'font/woff': 'woff',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
};
const ASSET_NAME = /^assets\/[0-9a-f]{64}\.(png|jpg|webp|gif|woff2|woff|ttf|otf)$/;
const HISTORY_NAME = /^history\/[0-9]{4}\.akdesign$/;

/** One earlier version, as the revision store lists and loads it. */
export interface DesignHistoryEntry {
  revision: DesignRevision;
  document: DesignDocument;
}

export interface WriteDesignPackageOptions {
  /** Earlier versions, packaged only when `includeHistory` is true. */
  history?: readonly DesignHistoryEntry[];
  includeHistory?: boolean;
}

export type WriteDesignPackageResult =
  | { ok: true; bytes: Uint8Array; revisions: number; diagnostics: CanvasIoDiagnostic[] }
  | CanvasIoFailure;

export type ReadDesignPackageResult =
  | {
      ok: true;
      document: DesignDocument;
      /** Earlier versions the package carries, in its order. */
      history: DesignHistoryEntry[];
      diagnostics: CanvasIoDiagnostic[];
    }
  | CanvasIoFailure;

interface Listed {
  path: string;
  sha256: string;
  size: number;
}
interface ListedDesign extends Listed {
  /** Ids of the assets whose bytes are files of the package. */
  embedded: string[];
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const utf8 = new TextEncoder();

const listed = ({ name, bytes }: ZipEntry): Listed => ({
  path: name,
  sha256: sha256(bytes),
  size: bytes.length,
});

function fail(error: unknown): CanvasIoFailure {
  if (!(error instanceof CanvasIoError)) throw error;
  const { code, path, message } = error;
  return { ok: false, diagnostics: [{ code, severity: 'error', path, message }] };
}

/** What a reader of the package should know that the design itself does not say. */
function contentWarnings(
  document: DesignDocument,
  parsed: readonly CanvasIoDiagnostic[],
): CanvasIoDiagnostic[] {
  const out = parsed.filter((d) => d.severity === 'warning');
  const missing = Object.entries(document.assets ?? {})
    .filter(([, asset]) => asset.data === undefined)
    .map(([id]) => id);
  if (missing.length > 0)
    out.push(
      warning(
        'DESIGN_ASSET',
        `$.assets.${missing[0]}`,
        `${missing.length} asset(s) have no bytes in the design, so it is not complete offline`,
      ),
    );
  const widgets = Object.values(document.nodes).filter((node) => node.type === 'widget').length;
  if (widgets > 0)
    out.push(
      warning(
        'DESIGN_MISSING_REF',
        '$.nodes',
        `${widgets} widget layer(s) point to other files, which are not part of the design`,
      ),
    );
  return out;
}

/** A design that loads again, or the reason it does not. */
function reload(document: DesignDocument, path: string) {
  const parsed = parseDesign(serializeDesign(document));
  if (parsed.ok) return parsed;
  const first = firstError(parsed.diagnostics);
  throw new CanvasIoError(
    first?.code ?? 'DESIGN_INVALID',
    path,
    `${first?.path}: ${first?.message}`,
  );
}

/**
 * The design file of one version: its text with the asset bytes moved into
 * `files`. Bytes that would not come back as the same base64 stay in the text.
 */
function strip(
  document: DesignDocument,
  name: string,
  files: Map<string, ZipEntry>,
): { entry: ZipEntry; embedded: string[] } {
  const embedded: string[] = [];
  let assets = document.assets;
  if (assets) {
    const out: Record<string, Asset> = {};
    for (const id of Object.keys(assets).sort()) {
      const asset = assets[id] as Asset;
      out[id] = asset;
      if (asset.data === undefined) continue;
      const bytes = Buffer.from(asset.data, 'base64');
      if (bytes.length !== asset.size || bytes.toString('base64') !== asset.data) continue;
      if (!files.has(asset.sha256))
        files.set(asset.sha256, {
          name: `assets/${asset.sha256}.${EXTENSIONS[asset.mime]}`,
          bytes,
        });
      const { data: _, ...rest } = asset;
      out[id] = rest;
      embedded.push(id);
    }
    assets = out;
  }
  const text = serializeDesign(assets ? { ...document, assets } : document);
  const bytes = utf8.encode(text);
  if (bytes.length > CANVAS_IO_LIMITS.documentBytes)
    throw new CanvasIoError('PACKAGE_BOUNDS', name, 'the design is too large to package');
  return { entry: { name, bytes }, embedded };
}

function isText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

/** The fields of a revision record and nothing else, or undefined when it is not one. */
function revisionFields(value: unknown): DesignRevision | undefined {
  if (!isPlainObject(value) || !isPlainObject(value.actor)) return undefined;
  const { id, documentId, parent, hash, at, message, actor } = value;
  const { kind, name } = actor;
  if (!isText(id, 200) || !isText(documentId, 200) || !isText(hash, 200) || !isText(at, 64))
    return undefined;
  if (parent !== null && !isText(parent, 200)) return undefined;
  if (kind !== 'person' && kind !== 'agent' && kind !== 'system') return undefined;
  if (name !== undefined && !isText(name, 200)) return undefined;
  if (message !== undefined && !isText(message, 2_000)) return undefined;
  return {
    id,
    documentId,
    parent,
    hash,
    actor: name === undefined ? { kind } : { kind, name },
    at,
    ...(message === undefined ? {} : { message }),
  };
}

export function writeDesignPackage(
  document: DesignDocument,
  options: WriteDesignPackageOptions = {},
): WriteDesignPackageResult {
  try {
    const current = reload(document, '$');
    const history = options.includeHistory ? (options.history ?? []) : [];
    if (history.length > CANVAS_IO_LIMITS.historyRevisions)
      throw new CanvasIoError(
        'PACKAGE_BOUNDS',
        'history',
        `more than ${CANVAS_IO_LIMITS.historyRevisions} versions; select fewer`,
      );
    const files = new Map<string, ZipEntry>();
    const main = strip(current.document, DESIGN, files);
    const entries: ZipEntry[] = [main.entry];
    const versions: Array<ListedDesign & { revision: DesignRevision }> = [];
    history.forEach((version, index) => {
      const name = `history/${String(index + 1).padStart(4, '0')}.akdesign`;
      const loaded = reload(version.document, name).document;
      const revision = revisionFields(version.revision);
      if (!revision || revision.documentId !== loaded.id || loaded.id !== current.document.id)
        throw new CanvasIoError(
          'PACKAGE_INTEGRITY',
          name,
          'the version does not belong to this design',
        );
      if (designHash(loaded) !== revision.hash)
        throw new CanvasIoError(
          'PACKAGE_INTEGRITY',
          name,
          'the version does not match its revision hash',
        );
      const stripped = strip(loaded, name, files);
      entries.push(stripped.entry);
      versions.push({ ...listed(stripped.entry), embedded: stripped.embedded, revision });
    });
    const assets = [...files.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
    entries.push(...assets);
    const manifest = {
      format: FORMAT,
      version: VERSION,
      design: { ...listed(main.entry), embedded: main.embedded },
      assets: assets.map(listed),
      ...(versions.length > 0 ? { history: versions } : {}),
    };
    const bytes = utf8.encode(`${JSON.stringify(manifest, null, 2)}\n`);
    entries.push({ name: MANIFEST, bytes });
    if (bytes.length > CANVAS_IO_LIMITS.manifestBytes)
      throw new CanvasIoError('PACKAGE_BOUNDS', MANIFEST, 'the manifest is too large');
    if (entries.length > CANVAS_IO_LIMITS.packageEntries)
      throw new CanvasIoError('PACKAGE_BOUNDS', '$', 'too many files for one package');
    if (
      entries.reduce((sum, entry) => sum + entry.bytes.length, 0) >
      CANVAS_IO_LIMITS.packageTotalBytes
    )
      throw new CanvasIoError('PACKAGE_BOUNDS', '$', 'the package would be larger than the limit');
    const diagnostics = contentWarnings(current.document, current.diagnostics);
    if (versions.length > 0)
      diagnostics.push(
        warning(
          'PACKAGE_HISTORY',
          'history',
          `${versions.length} earlier version(s) are included, with removed content, authors and notes that may be private`,
        ),
      );
    return { ok: true, bytes: writeZip(entries), revisions: versions.length, diagnostics };
  } catch (error) {
    return fail(error);
  }
}

const integrity = (path: string, message: string) =>
  new CanvasIoError('PACKAGE_INTEGRITY', path, message);
const malformed = () =>
  new CanvasIoError('PACKAGE_PARSE', MANIFEST, 'the manifest is not one this version reads');

const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

function decodeText(bytes: Uint8Array, path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new CanvasIoError('PACKAGE_PARSE', path, 'is not UTF-8 text');
  }
}

export function readDesignPackage(source: Uint8Array): ReadDesignPackageResult {
  try {
    if (source.length > CANVAS_IO_LIMITS.packageBytes)
      throw new CanvasIoError('PACKAGE_BOUNDS', '$', 'the package is larger than the limit');
    const zip = readZip(source, {
      entries: CANVAS_IO_LIMITS.packageEntries,
      totalBytes: CANVAS_IO_LIMITS.packageTotalBytes,
      entryBytes: (name) => {
        if (name === MANIFEST) return CANVAS_IO_LIMITS.manifestBytes;
        if (name === DESIGN || HISTORY_NAME.test(name)) return CANVAS_IO_LIMITS.documentBytes;
        return ASSET_NAME.test(name) ? CANVAS_IO_LIMITS.assetBytes : undefined;
      },
    });
    const text = zip.get(MANIFEST);
    if (!text) throw new CanvasIoError('PACKAGE_PARSE', MANIFEST, 'there is no manifest');
    let manifest: unknown;
    try {
      manifest = JSON.parse(decodeText(text, MANIFEST));
    } catch (error) {
      if (error instanceof CanvasIoError) throw error;
      throw malformed();
    }
    if (!isPlainObject(manifest) || manifest.format !== FORMAT) throw malformed();
    if (manifest.version !== VERSION)
      throw new CanvasIoError(
        'DESIGN_VERSION',
        MANIFEST,
        `this build reads package version ${VERSION}; update ak-render`,
      );
    const { design, assets, history = [] } = manifest;
    if (
      !onlyKeys(manifest, ['format', 'version', 'design', 'assets', 'history']) ||
      !Array.isArray(assets) ||
      !Array.isArray(history)
    )
      throw malformed();
    if (history.length > CANVAS_IO_LIMITS.historyRevisions)
      throw new CanvasIoError('PACKAGE_BOUNDS', MANIFEST, 'too many versions');

    // Every entry is listed once, with its hash and size, and nothing else is there.
    const seen = new Set([MANIFEST]);
    const take = (entry: unknown, name: RegExp | string, keys: readonly string[] = []) => {
      if (!isPlainObject(entry) || !onlyKeys(entry, ['path', 'sha256', 'size', ...keys]))
        throw malformed();
      const { path } = entry;
      if (typeof path !== 'string' || (typeof name === 'string' ? path !== name : !name.test(path)))
        throw malformed();
      const bytes = zip.get(path);
      if (!bytes) throw integrity(path, 'is listed by the manifest and missing');
      if (seen.has(path)) throw integrity(path, 'is listed twice');
      seen.add(path);
      if (entry.size !== bytes.length || entry.sha256 !== sha256(bytes))
        throw integrity(path, 'does not match the hash in the manifest');
      return { path, bytes, entry };
    };

    const files = new Map<string, { path: string; bytes: Uint8Array; used: boolean }>();
    for (const item of assets) {
      const { path, bytes, entry } = take(item, ASSET_NAME);
      const hash = path.slice('assets/'.length, path.lastIndexOf('.'));
      if (entry.sha256 !== hash) throw integrity(path, 'is not named by its hash');
      files.set(hash, { path, bytes, used: false });
    }

    /** One asset object per distinct entry, shared by every version that holds it. */
    const hydrated = new Map<string, Asset>();
    const load = (item: unknown, name: RegExp | string, keys: readonly string[]) => {
      const { path, bytes, entry } = take(item, name, ['embedded', ...keys]);
      const source = decodeText(bytes, path);
      const parsed = parseDesign(source);
      if (!parsed.ok) {
        const first = firstError(parsed.diagnostics);
        throw new CanvasIoError(
          first?.code ?? 'DESIGN_INVALID',
          path,
          `${first?.path}: ${first?.message}`,
        );
      }
      const ids = entry.embedded;
      if (!Array.isArray(ids) || ids.length > DESIGN_LIMITS.assets) throw malformed();
      let length = source.length;
      const table: Record<string, Asset> = { ...parsed.document.assets };
      const done = new Set<string>();
      for (const id of ids) {
        const asset = typeof id === 'string' && Object.hasOwn(table, id) ? table[id] : undefined;
        if (!asset || asset.data !== undefined || done.has(id as string))
          throw integrity(path, 'the manifest names an asset the design does not expect');
        done.add(id as string);
        const file = files.get(asset.sha256);
        if (!file) throw integrity(path, `the file of asset "${id}" is missing`);
        file.used = true;
        const key = JSON.stringify(asset);
        let whole = hydrated.get(key);
        if (!whole) {
          const matches = asset.mime.startsWith('font/')
            ? hasFontSignature(asset.mime, file.bytes)
            : signatureMatches(asset.mime, file.bytes);
          if (file.bytes.length !== asset.size || !matches)
            throw integrity(path, `the file of asset "${id}" is not what the design declares`);
          whole = { ...asset, data: Buffer.from(file.bytes).toString('base64') };
          hydrated.set(key, whole);
        }
        table[id as string] = whole;
        length += (whole.data as string).length;
      }
      // With its bytes back the design must still be one that loads.
      if (length > DESIGN_LIMITS.sourceLength)
        throw new CanvasIoError('PACKAGE_BOUNDS', path, 'the design with its assets is too large');
      const document: DesignDocument = parsed.document.assets
        ? { ...parsed.document, assets: table }
        : parsed.document;
      return { document, entry, path, diagnostics: parsed.diagnostics };
    };

    const main = load(design, DESIGN, []);
    const broken = validateDesign(main.document).find((d) => d.severity === 'error');
    if (broken) throw new CanvasIoError(broken.code, DESIGN, `${broken.path}: ${broken.message}`);
    const versions = history.map((item): DesignHistoryEntry => {
      const version = load(item, HISTORY_NAME, ['revision']);
      const revision = revisionFields(version.entry.revision);
      if (!revision || revision.documentId !== version.document.id)
        throw integrity(version.path, 'the revision record does not belong to the design');
      if (version.document.id !== main.document.id)
        throw integrity(version.path, 'is a version of another design');
      if (designHash(version.document) !== revision.hash)
        throw integrity(version.path, 'does not match its revision hash');
      return { revision, document: version.document };
    });
    for (const name of zip.keys())
      if (!seen.has(name)) throw integrity(name, 'is not listed by the manifest');
    for (const file of files.values())
      if (!file.used) throw integrity(file.path, 'no design uses this file');
    return {
      ok: true,
      document: main.document,
      history: versions,
      diagnostics: contentWarnings(main.document, main.diagnostics),
    };
  } catch (error) {
    return fail(error);
  }
}
