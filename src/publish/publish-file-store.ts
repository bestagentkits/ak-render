/**
 * The local store for `publish`: the page goes to one `.html` file.
 *
 * A file has one fixed location, so a replay can never leave a second copy
 * behind: when the file already holds exactly these bytes nothing is written
 * and the receipt says `replayed`. Otherwise the page is written beside the
 * target and renamed over it, so an interrupted write leaves the old file whole.
 * Share links need the hosted server, so this store refuses `share`. Keys are
 * not remembered across calls: the file's bytes are the record.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { artifactHashOf } from './publish-store-loop.js';
import type { PublishStore, StoredPublication } from './publish-types.js';

export interface FileStoreOptions {
  /** The `.html` or `.htm` file to write. */
  out: string;
  /** Where `retainSpec` keeps the final spec as YAML; defaults to `<out>.spec.yaml`. */
  specOut?: string;
}

const HTML_FILE = /\.html?$/iu;

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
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
  const specOut = resolve(options.specOut ?? out.replace(HTML_FILE, '.spec.yaml'));
  return {
    shares: false,
    remembers: false,
    async put(artifact): Promise<StoredPublication> {
      let specLocation: string | undefined;
      if (artifact.retainSpec) {
        writeAtomically(specOut, stringify(artifact.spec));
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
  };
}
