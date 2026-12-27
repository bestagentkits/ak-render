/** Why a file was not read or written. Callers branch on `code`, never on `message`. */
import type { DesignCode } from '../../design/diagnostics.js';

export type CanvasIoCode =
  | DesignCode
  | 'EDITABLE_HTML'
  | 'PACKAGE_PARSE'
  | 'PACKAGE_BOUNDS'
  | 'PACKAGE_UNSAFE'
  | 'PACKAGE_INTEGRITY'
  | 'PACKAGE_HISTORY'
  | 'FONT_FILE'
  | 'CROPPED_PICTURE'
  | 'OUTSIDE_FRAME'
  | 'LAYER_CHANGED'
  | 'FONT_STYLE'
  | 'JOINED_WIDTH_ESTIMATED'
  | 'FRAME_PAINT_CUT'
  | 'PICTURE_METADATA'
  | 'SHADOW_RASTERIZED';

export interface CanvasIoDiagnostic {
  code: CanvasIoCode;
  severity: 'error' | 'warning';
  /** Path into the design, or the name of a package entry. */
  path: string;
  message: string;
  nodeId?: string;
}

export interface CanvasIoFailure {
  ok: false;
  diagnostics: CanvasIoDiagnostic[];
}

export const failure = (code: CanvasIoCode, path: string, message: string): CanvasIoFailure => ({
  ok: false,
  diagnostics: [{ code, severity: 'error', path, message }],
});

export const warning = (code: CanvasIoCode, path: string, message: string): CanvasIoDiagnostic => ({
  code,
  severity: 'warning',
  path,
  message,
});

/** Thrown inside the package code and turned into a failure at its boundary. */
export class CanvasIoError extends Error {
  constructor(
    readonly code: CanvasIoCode,
    readonly path: string,
    message: string,
  ) {
    super(message);
    this.name = 'CanvasIoError';
  }
}

/** The diagnostic that explains a refusal; warnings may come before it. */
export const firstError = <T extends { severity: 'error' | 'warning' }>(all: readonly T[]) =>
  all.find((d) => d.severity === 'error') ?? all[0];
