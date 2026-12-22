/**
 * Every bound of the canvas package and text formats. The writer applies the
 * same ones as the reader, so nothing is written that cannot be read back.
 * `docs/canvas-export.md` shows them as a table.
 */
import { DESIGN_LIMITS } from '../../design/limits.js';

const MiB = 1024 * 1024;

export const CANVAS_IO_LIMITS = {
  /** A package file on disk. */
  packageBytes: 200 * MiB,
  /** All entries of a package together, as declared and as read. */
  packageTotalBytes: 192 * MiB,
  /** Entries in a package, the manifest included. */
  packageEntries: 4_096,
  manifestBytes: 8 * MiB,
  manifestValues: 500_000,
  /** The designs of one package together, current and earlier versions: text, then values. */
  packageTextBytes: 128 * MiB,
  packageValues: 6_000_000,
  /** Base64 built for the assets of all designs of a package, each distinct asset once. */
  packageAssetText: 512 * MiB,
  /** A revision's message or actor name, and its id, hashes and time. */
  revisionText: 10_000,
  revisionId: 200,
  /** One design: a package entry, or a `.akdesign`, JSON or YAML file. */
  documentBytes: 64 * MiB,
  assetBytes: DESIGN_LIMITS.assetBytes,
  /** Earlier versions one package may carry. */
  historyRevisions: 100,
  /** Lexer tokens of a YAML source, spaces and line ends included. */
  yamlTokens: 3_000_000,
} as const;
