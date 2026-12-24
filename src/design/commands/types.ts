/** The only ways a design changes. Commands are plain JSON, so UI, SDK and agents send the same ones. */
import type {
  Asset,
  DesignDocument,
  DesignNode,
  LibraryUse,
  LockAspect,
  Locks,
  Token,
} from '../types.js';

export type Command =
  /** `nodes[0]` is the new child of `parent`; the rest are its descendants. */
  | { type: 'insert'; parent: string | null; index?: number; nodes: DesignNode[] }
  | { type: 'delete'; id: string }
  /** Reparent or restack. `index` counts after the node has left its old place. */
  | { type: 'move'; id: string; parent: string | null; index?: number }
  | { type: 'duplicate'; id: string; parent?: string | null; index?: number }
  /** Replace fields; `null` removes an optional one. */
  | { type: 'set'; id: string; props: Record<string, unknown> }
  | { type: 'setLocks'; id: string; locks: Locks }
  | { type: 'setToken'; name: string; token: Token | null }
  | { type: 'setAsset'; id: string; asset: Asset | null }
  | { type: 'setName'; name: string }
  /** The token mode the design is drawn in; `null` for the tokens' own values. */
  | { type: 'setMode'; mode: string | null }
  /** Record or drop which release of a library the design holds definitions from. */
  | { type: 'setLibrary'; id: string; library: LibraryUse | null };

export type CommandErrorCode =
  | 'REVISION_CONFLICT'
  | 'LOCKED'
  | 'INVALID_COMMAND'
  | 'INVALID_DOCUMENT';

export interface LockViolation {
  nodeId: string;
  aspect: LockAspect;
  /** Set on a style violation when a text edit is why. */
  reason?: 'text-restyled' | 'text-too-large';
}

export interface CommandError {
  ok: false;
  code: CommandErrorCode;
  message: string;
  /** Position in the batch of the command that could not apply. */
  index?: number;
  locked?: LockViolation[];
  diagnostics?: import('../diagnostics.js').DesignDiagnostic[];
  /** Hash of the current document, on a conflict. */
  head?: string;
}

/** One replaced entry. A missing `before` or `after` means absent. */
export interface Change {
  section: 'nodes' | 'tokens' | 'assets' | 'root';
  key: string;
  before?: unknown;
  after?: unknown;
}

export type ApplyResult = { ok: true; document: DesignDocument; changes: Change[] } | CommandError;
