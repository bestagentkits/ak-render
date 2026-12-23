/**
 * Libraries: shared components, tokens and assets in a file of their own. A
 * design takes copies of the definitions, as ordinary layers, tokens and assets,
 * and records which release it holds, so it never needs the file to open.
 */
import type {
  Asset,
  DesignNode,
  LibraryLicense,
  LibraryNotice,
  LibraryUse,
  Token,
  TokenType,
} from '../../design/types.js';

export const LIBRARY_KIND = 'ak-library';
export const LIBRARY_VERSION = 1;
export const LIBRARY_EXTENSION = '.aklib.json';
/** Library ids prefix the ids of what they bring, so they are short and hold no `:`. */
export const LIBRARY_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;

export interface LibraryFile {
  kind: typeof LIBRARY_KIND;
  version: typeof LIBRARY_VERSION;
  id: string;
  release: number;
  name?: string;
  license?: LibraryLicense;
  provenance?: LibraryUse['provenance'];
  /** Content under another library's terms, which `license` does not cover. */
  notices?: LibraryNotice[];
  /** Tokens the definitions use and the library does not hold. */
  requires?: Array<{ name: string; type: TokenType }>;
  /** Root ids of the components, in order. */
  children: string[];
  nodes: Record<string, DesignNode>;
  tokens?: Record<string, Token>;
  assets?: Record<string, Asset>;
}

/** A library that passed validation, with the hash of its content. */
export interface Library extends LibraryFile {
  sha256: string;
}

export interface LibraryProblem {
  code: string;
  severity: 'error' | 'warning';
  path: string;
  message: string;
}
