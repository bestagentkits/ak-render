/**
 * Every bound of the canvas package and text formats. The writer applies the
 * same ones as the reader, so nothing is written that cannot be read back.
 * `docs/canvas-export.md` shows them as a table.
 */
import { DESIGN_LIMITS } from '../../design/limits.js';

const MiB = 1024 * 1024;

/** The way out of a limit on a single design: nothing here can convert what it cannot read. */
export const SMALLER = 'make the design smaller or split it into several designs';

/** The way out of a file nested too deeply, which no design is, however large. */
export const SHALLOWER = 'no design nests that far, so take out the deeply nested value';

/** What to do about a refused bound. */
export const stepFor = (message: string): string =>
  message.includes('file is nested too deeply') ? SHALLOWER : SMALLER;

export const CANVAS_IO_LIMITS = {
  /** A package file on disk. */
  packageBytes: 264 * MiB,
  /** All entries of a package together, as declared and as read. */
  packageTotalBytes: 256 * MiB,
  /** Entries in a package, the manifest included. */
  packageEntries: 4_096,
  manifestBytes: 8 * MiB,
  manifestValues: 500_000,
  /**
   * Values of all the designs of one package together. No version is kept parsed,
   * so this bounds the time a package takes; its bytes are bounded above.
   */
  packageValues: 10_000_000,
  /** Values of one design in a package: peak memory goes with the largest one. */
  packageDesignValues: 1_200_000,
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
  /** Characters of all double-quoted scalars; `yaml` spends up to 70 bytes on each. */
  yamlQuoted: 8_000_000,
} as const;

/** Bounds of the pictures, pages and PDF of one frame. */
export const CANVAS_EXPORT_LIMITS = {
  /** Width of a picture in device pixels: the widest surface a capture can hold. */
  imageWidth: 16_384,
  imageHeight: 65_535,
  /** Device pixels of a PNG, which is captured in bands above one capture. */
  pngPixels: 16_384 * 16_384,
  /** Side of a PDF page in CSS pixels, the largest page of the PDF format (200 in). */
  pdfSide: 19_200,
  /** Characters of the fonts and pictures written into one SVG or HTML file. */
  embeddedText: 192 * MiB,
  timeoutMs: 60_000,
} as const;
