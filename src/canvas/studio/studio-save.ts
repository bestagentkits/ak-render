/**
 * How the Studio's save and the agent commands write an existing design file,
 * so revision, read-only and changed-underneath checks cannot differ between
 * them. Library commands, and import or export with `--force`, write through
 * their own paths.
 */
import { designHash, serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import {
  assertWritable,
  designText,
  readDesignBytes,
  reason,
  StudioFileError,
  type StudioIo,
} from './studio-files.js';

export type SaveOutcome = { saved: { revision: string } } | { conflict: { head: string } };

export interface SaveRequest {
  /** A path that `confine` returned. */
  path: string;
  baseRevision: unknown;
  /** Reads a design from its text, or throws. */
  parse: (source: string) => DesignDocument;
  /** The design to write, from the one in the file. Throws to refuse. */
  next: (current: DesignDocument) => DesignDocument;
}

/** Save over an existing file, only if it still holds what the writer started from. */
export function saveDesignFile(io: StudioIo, request: SaveRequest): SaveOutcome {
  const { path, parse } = request;
  const revisionOf = (bytes: Buffer): string => {
    try {
      return designHash(parse(bytes.toString('utf8')));
    } catch {
      return '';
    }
  };
  const start = readDesignBytes(path);
  const current = parse(designText(start));
  const revision = designHash(current);
  if (request.baseRevision !== revision) return { conflict: { head: revision } };
  const next = request.next(current);
  const saved = designHash(next);
  if (saved === revision) return { saved: { revision } };
  assertWritable(path);
  let moved: Buffer | undefined;
  try {
    // Bytes only, so that nothing slow stands between this look and the rename.
    io.replace(path, serializeDesign(next), () => {
      const now = readDesignBytes(path);
      if (!now.equals(start)) {
        moved = now;
        throw new Error('the file changed while saving');
      }
    });
  } catch (error) {
    if (moved !== undefined) return { conflict: { head: revisionOf(moved) } };
    throw new StudioFileError('IO', `the file was not written: ${reason(error)}`);
  }
  return { saved: { revision: saved } };
}
