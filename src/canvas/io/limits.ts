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
  packageValues: 3_500_000,
  /**
   * Values of one design in a package: the peak memory of writing it grows with
   * the largest design far more than with the total.
   */
  packageDesignValues: 1_200_000,
  /** The same, for each design of a package that carries earlier versions. */
  packageVersionValues: 750_000,
  /** Base64 built for the assets of all designs of a package, each distinct asset once. */
  packageAssetText: 128 * MiB,
  /** A revision's message or actor name, and its id, hashes and time. */
  revisionText: 10_000,
  revisionId: 200,
  /** One design: a package entry, or a `.akdesign`, JSON or YAML file. */
  documentBytes: 64 * MiB,
  assetBytes: DESIGN_LIMITS.assetBytes,
  /** Earlier versions one package may carry. */
  historyRevisions: 100,
  /** Lexer tokens of a YAML source, spaces and line ends included. */
  yamlTokens: 1_500_000,
  /** `[` and `{` of a YAML source; an empty one costs far more than two tokens do. */
  yamlFlows: 400_000,
} as const;
