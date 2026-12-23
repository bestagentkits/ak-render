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
 * reading gives back the design that was written, less the assets nothing uses.
 * Drafts are never packaged.
 *
 * The designs of a package share one budget of text and values, counted before
 * any of them is parsed, and earlier versions are not kept parsed.
 */
import { createHash } from 'node:crypto';
import type { DesignRevision } from '../../design/commands/store.js';
import { hasFontSignature } from '../../design/font-assets.js';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { parseDesign, scanJson } from '../../design/parse.js';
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
import { CANVAS_IO_LIMITS, SMALLER, stepFor } from './limits.js';
import { unusedWarning, withoutUnusedAssets } from './unused-assets.js';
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

/** One earlier version. Its document is built when asked for and not kept. */
export interface DesignVersion {
  revision: DesignRevision;
  /** `designHash` of the document, when unused assets were left out of it. */
  hash?: string;
  load(): DesignDocument;
}

export interface WriteDesignPackageOptions {
  /** Earlier versions, packaged only when `includeHistory` is true. */
  history?: readonly DesignVersion[];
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
      history: DesignVersion[];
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

/** The ways out of a package limit that the command line has. */
const WITHOUT_HISTORY = 'export the design again without --include-history';
const AS_JSON = 'export the design as JSON';
const nextStep = (versioned: boolean) => (versioned ? WITHOUT_HISTORY : AS_JSON);

function fail(error: unknown): CanvasIoFailure {
  if (!(error instanceof CanvasIoError)) throw error;
  const { code, path } = error;
  let { message } = error;
  if (code === 'PACKAGE_BOUNDS' && !/export the design|make the design smaller/.test(message))
    message += `; ${WITHOUT_HISTORY}, or as JSON`;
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
    `${first?.path}: ${first?.message}${first?.code === 'DESIGN_BOUNDS' ? `; ${stepFor(first.message)}` : ''}`,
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
  cost: ReturnType<typeof budget>,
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
      const path = `assets/${asset.sha256}.${EXTENSIONS[asset.mime]}`;
      const filed = files.get(asset.sha256);
      // One file per hash: bytes also declared as another type stay in the text.
      if (filed && filed.name !== path) continue;
      files.set(asset.sha256, { name: path, bytes });
      const { data: _, ...rest } = asset;
      out[id] = rest;
      embedded.push(id);
      cost.asset(name, JSON.stringify(rest), rest.size);
    }
    assets = out;
  }
  const text = serializeDesign(assets ? { ...document, assets } : document);
  const bytes = utf8.encode(text);
  if (bytes.length > CANVAS_IO_LIMITS.documentBytes)
    throw new CanvasIoError(
      'PACKAGE_BOUNDS',
      name,
      // Changing the current design does nothing for a version of the past.
      `the design is too large to package; ${name === DESIGN ? SMALLER : WITHOUT_HISTORY}`,
    );
  cost.values(name, text);
  return { entry: { name, bytes }, embedded };
}

/**
 * The fields of a revision record and nothing else. Text longer than the limit
 * is refused by name; anything else that is not a record gives undefined.
 */
function revisionFields(value: unknown, path: string): DesignRevision | undefined {
  if (!isPlainObject(value) || !isPlainObject(value.actor)) return undefined;
  const { id, documentId, parent, hash, at, message, actor } = value;
  const { kind, name } = actor;
  const { revisionId, revisionText } = CANVAS_IO_LIMITS;
  const bounded = (field: string, text: unknown, max: number): text is string => {
    if (typeof text !== 'string') return false;
    if (text.length > max)
      throw new CanvasIoError(
        'PACKAGE_BOUNDS',
        path,
        `the revision's ${field} is longer than ${max} characters`,
      );
    return true;
  };
  if (!bounded('id', id, revisionId) || !bounded('documentId', documentId, revisionId))
    return undefined;
  if (!bounded('hash', hash, revisionId) || !bounded('time', at, revisionId)) return undefined;
  if (parent !== null && !bounded('parent', parent, revisionId)) return undefined;
  if (kind !== 'person' && kind !== 'agent' && kind !== 'system') return undefined;
  if (name !== undefined && !bounded('actor name', name, revisionText)) return undefined;
  if (message !== undefined && !bounded('message', message, revisionText)) return undefined;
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

/**
 * What the designs of one package cost, refused before it is spent. Memory goes
 * with one design at a time, since no version is kept parsed; the total is
 * bounded for the time it takes, and in bytes by the zip.
 */
function budget(versioned: boolean) {
  let values = 0;
  let assetText = 0;
  const seen = new Set<string>();
  // Leaving versions out does not help a design that is too large by itself.
  const over = (path: string, what: string) =>
    new CanvasIoError(
      'PACKAGE_BOUNDS',
      path,
      `the designs of the package ${what}; ${nextStep(versioned && path !== DESIGN)}`,
    );
  return {
    values(path: string, source: string): void {
      const own = scanJson(source).values;
      if (own > CANVAS_IO_LIMITS.packageDesignValues)
        throw over(path, `include one of more than ${CANVAS_IO_LIMITS.packageDesignValues} values`);
      values += own;
      if (values > CANVAS_IO_LIMITS.packageValues) throw over(path, 'hold too many values');
    },
    /** `key` is the asset as its design file holds it. */
    asset(path: string, key: string, size: number): void {
      // A digest, so that nothing of a version's own text is held.
      const digest = sha256(utf8.encode(key));
      if (seen.has(digest)) return;
      seen.add(digest);
      assetText += Math.ceil(size / 3) * 4;
      if (assetText > CANVAS_IO_LIMITS.packageAssetText)
        throw over(path, 'hold too many different assets');
    },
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
        `more than ${CANVAS_IO_LIMITS.historyRevisions} versions; ${WITHOUT_HISTORY}`,
      );
    const cost = budget(history.length > 0);
    const files = new Map<string, ZipEntry>();
    const used = withoutUnusedAssets(current.document);
    const main = strip(used.document, DESIGN, files, cost);
    const entries: ZipEntry[] = [main.entry];
    const versions: Array<ListedDesign & { revision: DesignRevision; prunedHash?: string }> = [];
    let prunedAssets = 0;
    let designBytes = main.entry.bytes.length;
    /** Refused as soon as it is known, so that no further version is loaded. */
    const fits = (more = 0) => {
      let total = designBytes + more;
      for (const file of files.values()) total += file.bytes.length;
      if (total > CANVAS_IO_LIMITS.packageTotalBytes)
        throw new CanvasIoError(
          'PACKAGE_BOUNDS',
          '$',
          `the package would be larger than the limit; ${nextStep(history.length > 0)}`,
        );
    };
    history.forEach((version, index) => {
      const name = `history/${String(index + 1).padStart(4, '0')}.akdesign`;
      // A version is a parsed document already, and its hash is checked below;
      // parsing it again would double the peak memory.
      const loaded = version.load();
      // A version that does not validate would make the whole package unreadable.
      const broken = validateDesign(loaded).find((d) => d.severity === 'error');
      if (broken) {
        const step = broken.code === 'DESIGN_BOUNDS' ? `; ${WITHOUT_HISTORY}` : '';
        throw new CanvasIoError(broken.code, name, `${broken.path}: ${broken.message}${step}`);
      }
      const revision = revisionFields(version.revision, name);
      if (!revision || revision.documentId !== loaded.id || loaded.id !== current.document.id)
        throw new CanvasIoError(
          'PACKAGE_INTEGRITY',
          name,
          'the version does not belong to this design',
        );
      const loadedHash = designHash(loaded);
      if (loadedHash !== (version.hash ?? revision.hash))
        throw new CanvasIoError(
          'PACKAGE_INTEGRITY',
          name,
          'the version does not match its revision hash',
        );
      const pruned = withoutUnusedAssets(loaded);
      prunedAssets += pruned.left;
      const hash = pruned.left === 0 ? loadedHash : designHash(pruned.document);
      const stripped = strip(pruned.document, name, files, cost);
      entries.push(stripped.entry);
      designBytes += stripped.entry.bytes.length;
      fits();
      versions.push({
        ...listed(stripped.entry),
        embedded: stripped.embedded,
        revision,
        ...(hash === revision.hash ? {} : { prunedHash: hash }),
      });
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
      throw new CanvasIoError(
        'PACKAGE_BOUNDS',
        '$',
        `too many files for one package; ${nextStep(versions.length > 0)}`,
      );
    fits(bytes.length);
    const diagnostics = contentWarnings(used.document, current.diagnostics);
    if (used.left > 0) diagnostics.push(unusedWarning(used.left));
    if (prunedAssets > 0)
      diagnostics.push(
        warning(
          'DESIGN_ASSET',
          'history',
          `earlier versions keep the assets they use; ${prunedAssets} unused one(s) are left out of them`,
        ),
      );
    if (versions.length > 0)
      diagnostics.push(
        warning(
          'PACKAGE_HISTORY',
          'history',
          `${versions.length} earlier version(s) are included, with the assets they use, removed content, authors and notes that may be private`,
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
      anchor: MANIFEST,
      // Folder entries, the manifest `jar` adds, and what macOS Finder adds.
      ignored: (name, size) =>
        (['assets/', 'history/', 'META-INF/'].includes(name) && size === 0) ||
        name === 'META-INF/MANIFEST.MF' ||
        name.startsWith('__MACOSX/') ||
        /(^|\/)\.DS_Store$/.test(name),
    });
    const text = zip.get(MANIFEST);
    if (!text) throw new CanvasIoError('PACKAGE_PARSE', MANIFEST, 'there is no manifest');
    let manifest: unknown;
    const written = decodeText(text, MANIFEST);
    const found = scanJson(written, CANVAS_IO_LIMITS.manifestValues).problem;
    if (found === 'many')
      throw new CanvasIoError('PACKAGE_BOUNDS', MANIFEST, 'the manifest holds too many values');
    if (found === 'deep')
      throw new CanvasIoError('PACKAGE_BOUNDS', MANIFEST, 'the manifest is nested too deeply');
    if (found) throw new CanvasIoError('PACKAGE_PARSE', MANIFEST, 'the manifest repeats a key');
    try {
      manifest = JSON.parse(written);
    } catch {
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
      if (files.has(hash)) throw integrity(path, 'holds the bytes of another asset file');
      files.set(hash, { path, bytes, used: false });
    }

    // All designs are counted before the first is parsed.
    const cost = budget(history.length > 0);
    const designs = [design, ...history].map((item, index) =>
      take(
        item,
        index === 0 ? DESIGN : HISTORY_NAME,
        index === 0 ? ['embedded'] : ['embedded', 'revision', 'prunedHash'],
      ),
    );
    for (const { path, bytes } of designs) cost.values(path, decodeText(bytes, path));

    /** One base64 string per file is all that loading a design leaves behind. */
    const encoded = new Map<string, string>();
    const load = ({ path, bytes, entry }: (typeof designs)[number]) => {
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
        if (!file.path.endsWith(`.${EXTENSIONS[asset.mime]}`))
          throw integrity(path, `the file of asset "${id}" has the ending of another type`);
        const matches = asset.mime.startsWith('font/')
          ? hasFontSignature(asset.mime, file.bytes)
          : signatureMatches(asset.mime, file.bytes);
        if (file.bytes.length !== asset.size || !matches)
          throw integrity(path, `the file of asset "${id}" is not what the design declares`);
        cost.asset(path, JSON.stringify(asset), asset.size);
        let data = encoded.get(asset.sha256);
        if (data === undefined) {
          data = Buffer.from(file.bytes).toString('base64');
          encoded.set(asset.sha256, data);
        }
        table[id as string] = { ...asset, data };
        length += data.length;
      }
      // With its bytes back the design must still be one that loads.
      if (length > DESIGN_LIMITS.sourceLength)
        throw new CanvasIoError(
          'PACKAGE_BOUNDS',
          path,
          `the design with its assets is too large; ${path === DESIGN ? SMALLER : WITHOUT_HISTORY}`,
        );
      const document: DesignDocument = parsed.document.assets
        ? { ...parsed.document, assets: table }
        : parsed.document;
      return { document, diagnostics: parsed.diagnostics };
    };

    const [current, ...earlier] = designs as [(typeof designs)[number], ...typeof designs];
    const main = load(current);
    const broken = validateDesign(main.document).find((d) => d.severity === 'error');
    if (broken) throw new CanvasIoError(broken.code, DESIGN, `${broken.path}: ${broken.message}`);
    // Each version is checked and let go; `load` builds it again when asked for.
    const versions = earlier.map((item): DesignVersion => {
      const { document } = load(item);
      const revision = revisionFields(item.entry.revision, item.path);
      if (!revision || revision.documentId !== document.id)
        throw integrity(item.path, 'the revision record does not belong to the design');
      if (document.id !== main.document.id)
        throw integrity(item.path, 'is a version of another design');
      const { prunedHash } = item.entry;
      if (prunedHash !== undefined && typeof prunedHash !== 'string') throw malformed();
      if (designHash(document) !== (prunedHash ?? revision.hash))
        throw integrity(item.path, 'does not match its revision hash');
      return {
        revision,
        ...(prunedHash === undefined ? {} : { hash: prunedHash }),
        load: () => load(item).document,
      };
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
