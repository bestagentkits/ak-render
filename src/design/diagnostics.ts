/** Problems found in a design document. Callers branch on `code`, never on `message`. */
import { DESIGN_LIMITS } from './limits.js';

export type DesignCode =
  | 'DESIGN_PARSE'
  | 'DESIGN_BOUNDS'
  | 'DESIGN_VERSION'
  | 'DESIGN_INVALID'
  | 'DESIGN_UNSAFE'
  | 'DESIGN_TREE'
  | 'DESIGN_MISSING_REF'
  | 'DESIGN_CYCLE'
  | 'DESIGN_ASSET'
  | 'DESIGN_UNKNOWN';

export interface DesignDiagnostic {
  code: DesignCode;
  severity: 'error' | 'warning';
  /** Path into the document, e.g. `$.nodes.title.x`. */
  path: string;
  message: string;
  nodeId?: string;
}

export interface Report {
  error(code: DesignCode, path: string, message: string, nodeId?: string): void;
  warn(code: DesignCode, path: string, message: string, nodeId?: string): void;
  readonly items: DesignDiagnostic[];
  readonly failed: boolean;
}

/** A value from the file, quoted in a message without letting the file size it. */
export function show(value: unknown): string {
  if (typeof value === 'string') return value.length > 64 ? `${value.slice(0, 64)}...` : value;
  if (value === null || typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  return `(${typeof value})`;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text);

export function createReport(): Report {
  const items: DesignDiagnostic[] = [];
  let failed = false;
  const add = (
    severity: 'error' | 'warning',
    code: DesignCode,
    path: string,
    message: string,
    nodeId?: string,
  ) => {
    if (severity === 'error') failed = true;
    if (items.length < DESIGN_LIMITS.diagnostics)
      items.push({
        code,
        severity,
        path: clip(path, 200),
        message: clip(message, 240),
        ...(nodeId === undefined ? {} : { nodeId: clip(nodeId, 64) }),
      });
  };
  return {
    items,
    get failed() {
      return failed;
    },
    error: (code, path, message, nodeId) => add('error', code, path, message, nodeId),
    warn: (code, path, message, nodeId) => add('warning', code, path, message, nodeId),
  };
}
