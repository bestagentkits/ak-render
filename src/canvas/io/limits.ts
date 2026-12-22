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
  manifestBytes: MiB,
  /** One design: a package entry, or a `.akdesign`, JSON or YAML file. */
  documentBytes: 64 * MiB,
  assetBytes: DESIGN_LIMITS.assetBytes,
  /** Earlier versions one package may carry. */
  historyRevisions: 100,
  /** Lines, commas, opening brackets and list markers of a YAML source. */
  yamlItems: 600_000,
} as const;
