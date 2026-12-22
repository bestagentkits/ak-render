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
      items.push({ code, severity, path, message, ...(nodeId === undefined ? {} : { nodeId }) });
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
