/** The embedding protocol and the native file format evolve separately. */
import type { Command, CommandErrorCode } from '../../design/commands/types.js';
import type { CanvasIoDiagnostic } from '../io/diagnostics.js';
import type { ExportReport } from '../io/report.js';

export type Capability = 'edit' | 'assets' | 'save' | 'export';
export interface MountOptions {
  /** The embedding protocols understood by the host. */
  versions: readonly number[];
  /** No implicit privileges. Load and selection are always available. */
  capabilities?: readonly Capability[];
  /** Overrides edit even if the host normally offers it. */
  readOnly?: boolean;
  /** A host can own the undo buttons and shortcuts. Each instance still owns its steps. */
  history?: 'local' | 'host';
  /** Accessible name of this instance. */
  label?: string;
}

export type ErrorCode =
  | CommandErrorCode
  | 'VERSION'
  | 'INVALID_OPTIONS'
  | 'ALREADY_MOUNTED'
  | 'DISPOSED'
  | 'BUSY'
  | 'NO_DOCUMENT'
  | 'DENIED'
  | 'NO_HISTORY'
  | 'INVALID_SELECTION'
  | 'INVALID_ASSET'
  | 'DRAW_FAILED'
  | 'EXPORT_FAILED'
  | 'PENDING_TEXT';

export class CanvasError extends Error {
  override name = 'CanvasError';
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function negotiate(versions: readonly number[]): 1 {
  if (!Array.isArray(versions) || !versions.every(Number.isSafeInteger) || !versions.includes(1))
    throw new CanvasError('VERSION', 'Offer Canvas SDK protocol 1.');
  return 1;
}

export function policy(options: MountOptions) {
  const version = negotiate(options?.versions);
  const { capabilities = [], history = 'local', readOnly = false, label = 'Canvas' } = options;
  const offered: Capability[] = ['edit', 'assets', 'save', 'export'];
  if (
    !Array.isArray(capabilities) ||
    !capabilities.every((c) => offered.includes(c)) ||
    (history !== 'local' && history !== 'host') ||
    typeof readOnly !== 'boolean' ||
    typeof label !== 'string' ||
    !label.trim()
  )
    throw new CanvasError(
      'INVALID_OPTIONS',
      'Use named capabilities, a history mode and an accessible label.',
    );
  const allowed = new Set(capabilities);
  if (readOnly) allowed.delete('edit');
  return {
    version,
    history,
    label,
    readOnly: !allowed.has('edit'),
    require(capability: Capability) {
      if (!allowed.has(capability))
        throw new CanvasError('DENIED', `This embed does not allow ${capability}.`);
    },
  };
}
export type Policy = ReturnType<typeof policy>;

export interface CanvasState {
  readonly revision: string | null;
  readonly documentId: string | null;
  readonly readOnly: boolean;
  readonly selection: readonly string[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly warnings: readonly string[];
}

export interface CanvasEvent {
  readonly type: 'load' | 'selection' | 'change' | 'undo' | 'redo' | 'save' | 'export' | 'dispose';
  readonly state: CanvasState;
}
export interface CanvasExport {
  revision: string;
  format: 'svg' | 'html';
  content: string;
  report: ExportReport;
  warnings: CanvasIoDiagnostic[];
}
export interface CanvasEmbed {
  readonly version: 1;
  state(): CanvasState;
  /** Reloading replaces this document and its undo history. Supply the current revision. */
  load(source: string, replaceRevision?: string): Promise<CanvasState>;
  select(ids: readonly string[]): CanvasState;
  /** One atomic batch, one undo step. */
  apply(commands: readonly Command[], baseRevision: string): Promise<CanvasState>;
  undo(baseRevision: string): Promise<CanvasState>;
  redo(baseRevision: string): Promise<CanvasState>;
  save(): { revision: string; source: string };
  export(frameId: string, format: 'svg' | 'html'): CanvasExport;
  subscribe(observer: (event: CanvasEvent) => void): () => void;
  dispose(): void;
}
