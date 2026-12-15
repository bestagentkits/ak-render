/**
 * The local store for `publish`: the page goes to one `.html` file.
 *
 * A file has one fixed location, so a replay can never leave a second copy
 * behind: when the file already holds exactly these bytes nothing is written
 * and the receipt says `replayed`. Otherwise the page is written beside the
 * target and renamed over it, so an interrupted write leaves the old file whole.
 * Share links need the hosted server, so this store refuses `share`.
 *
 * An `idempotencyKey` is remembered like the hosted store remembers it: a small
 * record at `<name>.publish.json` beside the page holds the key's digest, the
 * request's fingerprint and, once verified, the receipt. The same key with a
 * different request is then `IDEMPOTENCY_CONFLICT` and the page is left alone.
 * The record belongs to the file, so it remembers the last key published there.
 *
 * A file at `<name>.publish.json` that is not such a record belongs to someone
 * else: a keyed call refuses it with `BAD_REQUEST` and writes nothing.
 *
 * `retainSpec` writes `<name>.spec.yaml` unless `specOut` names another file,
 * in the format its extension names (JSON for `.json`, YAML otherwise). The
 * default path is often the author's own source, so a different file already
 * there is never replaced. An explicit `specOut` replaces only a file that is
 * itself a Page Spec, and never the page or its record, so a misdirected call
 * cannot turn `package.json` or a workflow file into a spec.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { sha256Hex } from '../hash.js';
import type { PublishFailureInit } from './publish-failure.js';
import { artifactHashOf } from './publish-store-loop.js';
import type {
  PublishArtifact,
  PublishReceipt,
  PublishStore,
  RecalledPublication,
  StoredPublication,
} from './publish-types.js';

export interface FileStoreOptions {
  /** The `.html` or `.htm` file to write. */
  out: string;
  /**
   * Where `retainSpec` keeps the final spec, as JSON for `.json` and YAML
   * otherwise. It replaces only an existing Page Spec. Defaults to
   * `<name>.spec.yaml`, which is never written over a different file.
   */
  specOut?: string;
}

const HTML_FILE = /\.html?$/iu;
const SPEC_FILE = /\.(?:ya?ml|json)$/iu;
const JSON_FILE = /\.json$/iu;

interface FileRecord {
  version: 1;
  /** SHA-256 of the key, so the record never holds the key itself. */
  key: string;
  state: 'pending' | 'committed';
  fingerprint: string;
  receipt?: PublishReceipt;
  stored?: StoredPublication;
}

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function isFileRecord(value: unknown): value is FileRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Partial<FileRecord>;
  return (
    record.version === 1 &&
    typeof record.key === 'string' &&
    typeof record.fingerprint === 'string' &&
    (record.state === 'pending' || record.state === 'committed')
  );
}

/** The parsed record, `undefined` when there is no file, `'foreign'` for any other file. */
function parseRecord(text: string | undefined): FileRecord | 'foreign' | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isFileRecord(value) ? value : 'foreign';
  } catch {
    return 'foreign';
  }
}

/** Whether `text` parses as a Page Spec document: an object with a version and blocks. */
function isPageSpec(text: string): boolean {
  try {
    const value: unknown = parse(text);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const spec = value as Record<string, unknown>;
    return spec['version'] !== undefined && Array.isArray(spec['blocks']);
  } catch {
    return false;
  }
}

function writeAtomically(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' });
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

export function createFileStore(options: FileStoreOptions): PublishStore {
  const out = resolve(options.out);
  // The store only ever writes pages: a misdirected call must not replace a config file.
  if (!HTML_FILE.test(out)) throw new TypeError('"out" must end in .html or .htm');
  const explicitSpecOut = options.specOut !== undefined;
  const specOut = resolve(options.specOut ?? out.replace(HTML_FILE, '.spec.yaml'));
  // An explicit specOut replaces its file, so it too may only name a spec file.
  if (!SPEC_FILE.test(specOut)) throw new TypeError('"specOut" must end in .yaml, .yml or .json');
  const recordPath = out.replace(HTML_FILE, '.publish.json');
  const digest = async (key: string) => `sha256:${await sha256Hex(key)}`;
  const specText = (spec: unknown) =>
    JSON_FILE.test(specOut) ? `${JSON.stringify(spec, null, 2)}\n` : stringify(spec);

  async function readRecord(key: string): Promise<FileRecord | undefined> {
    const record = parseRecord(readText(recordPath));
    // A foreign file is refused by check() before anything is written.
    if (record === undefined || record === 'foreign') return undefined;
    return record.key === (await digest(key)) ? record : undefined;
  }

  function specRefusal(spec: unknown): PublishFailureInit | undefined {
    // Compared case-blind: on macOS and Windows `X.Publish.json` is the record too.
    const target = specOut.toLowerCase();
    if (target === out.toLowerCase() || target === recordPath.toLowerCase()) {
      return {
        code: 'BAD_REQUEST',
        message: `specOut ${specOut} is the page or its publish record, so nothing was written`,
        remediation: 'Pass a specOut of its own, such as <name>.spec.yaml.',
      };
    }
    const existing = readText(specOut);
    if (existing === undefined || existing === specText(spec)) return undefined;
    if (!explicitSpecOut) {
      return {
        code: 'BAD_REQUEST',
        message: `${specOut} already exists with different content, so the spec was not retained there and nothing was written`,
        remediation:
          'Pass specOut (CLI: --spec-out <file>) to choose where the spec goes; an explicit specOut replaces an existing Page Spec. Or move the existing file first.',
      };
    }
    if (!isPageSpec(existing)) {
      return {
        code: 'BAD_REQUEST',
        message: `${specOut} exists and is not a Page Spec, so it was not replaced and nothing was written`,
        remediation: 'Pass a specOut that is new or already holds a Page Spec.',
      };
    }
    return undefined;
  }

  async function writeRecord(key: string, record: Omit<FileRecord, 'version' | 'key'>) {
    const full: FileRecord = { version: 1, key: await digest(key), ...record };
    writeAtomically(recordPath, `${JSON.stringify(full, null, 2)}\n`);
  }

  return {
    shares: false,
    remembers: true,

    async recall(key): Promise<RecalledPublication | undefined> {
      const record = await readRecord(key);
      if (record === undefined) return undefined;
      if (record.state === 'committed' && record.receipt && record.stored) {
        return {
          state: 'committed',
          fingerprint: record.fingerprint,
          receipt: record.receipt,
          stored: record.stored,
        };
      }
      return { state: 'pending', fingerprint: record.fingerprint };
    },

    async check(artifact: PublishArtifact): Promise<PublishFailureInit | undefined> {
      if (
        artifact.idempotencyKey !== undefined &&
        parseRecord(readText(recordPath)) === 'foreign'
      ) {
        return {
          code: 'BAD_REQUEST',
          message: `${recordPath} is not a publish record, so it was left alone and nothing was written`,
          remediation:
            'Choose another out file, or move that file away, then publish again with the same idempotencyKey.',
        };
      }
      return artifact.retainSpec ? specRefusal(artifact.spec) : undefined;
    },

    async put(artifact): Promise<StoredPublication> {
      const key = artifact.idempotencyKey;
      if (key !== undefined) {
        await writeRecord(key, { state: 'pending', fingerprint: artifact.fingerprint });
      }
      let specLocation: string | undefined;
      if (artifact.retainSpec) {
        const text = specText(artifact.spec);
        if (readText(specOut) !== text) writeAtomically(specOut, text);
        specLocation = specOut;
      }
      const existing = readText(out);
      const reused =
        existing !== undefined && (await artifactHashOf(existing)) === artifact.artifactHash;
      if (!reused) writeAtomically(out, artifact.html);
      return {
        location: out,
        shared: false,
        ...(specLocation === undefined ? {} : { specLocation }),
        ...(reused ? { reused: true } : {}),
      };
    },

    async read(stored) {
      return readText(stored.location);
    },

    async commit(artifact, stored, receipt): Promise<void> {
      const key = artifact.idempotencyKey;
      if (key === undefined) return;
      await writeRecord(key, {
        state: 'committed',
        fingerprint: artifact.fingerprint,
        receipt,
        stored,
      });
    },
  };
}
