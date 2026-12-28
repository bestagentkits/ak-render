/** What the Studio page and its server say to each other. Shared by both sides. */

import type { Command } from '../../../design/commands/types.js';
import { stableHash } from '../../../hash.js';

/** Names one compressed font table, so the page can look up what it inflates to. */
export const fontTableKey = (base64: string): string => `${base64.length}:${stableHash(base64)}`;

export const DESIGN_EXTENSION = '.akdesign';

export interface FileList {
  cloud?: true;
  /** More designs than these are under the folder: it is searched only so deep and so far. */
  truncated?: boolean;
  root: string;
  /** Tells this folder's files apart from the same names in another folder. */
  folder: string;
  /** The command that starts this Studio again, on the same port. */
  restart: string;
  /** Set on Windows when only PowerShell reads `restart` as meant. */
  shell?: 'powershell';
  files: string[];
  /** The file named on the command line. */
  open?: string;
}

export interface CloudFile {
  revision: number;
  role: string;
  canExport: boolean;
}

export interface LoadedFile {
  cloud?: CloudFile;
  file: string;
  revision: string;
  source: string;
  /** Compressed tables of the design's own fonts and their inflated bytes, in base64. */
  fontTables: Array<[string, string]>;
}

/** Exactly one of `document` (the whole design as text) and `commands`. */
export interface SaveRequest {
  file: string;
  baseRevision: string;
  document?: string;
  commands?: Command[];
}

export interface SaveAsRequest {
  file: string;
  document: string;
}

export interface SaveError {
  code: string;
  path?: string;
  message: string;
}

export type SaveReply =
  | { saved: { revision: string; cloudRevision?: number } }
  | { conflict: { head: string; changed?: string[]; frame?: boolean } }
  | { error: SaveError };

export type SaveAsReply = { saved: LoadedFile } | { error: SaveError };
