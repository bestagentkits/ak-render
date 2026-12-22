/** Bounds enforced before and during parsing, so hostile input fails early. */
export const DESIGN_LIMITS = {
  /** UTF-16 length of the source text. */
  sourceLength: 48 * 1024 * 1024,
  /** Nesting of the JSON itself. */
  jsonDepth: 32,
  /** Values of the JSON, counted as commas and opening brackets before it is parsed. */
  values: 2_000_000,
  nodes: 25_000,
  /** Layers once instances are expanded; nested components multiply. */
  expandedNodes: 100_000,
  /** Layers from the top to the deepest one once instances are expanded. */
  expandedDepth: 128,
  /** Nesting of the scene tree. */
  treeDepth: 64,
  stringLength: 100_000,
  pathPoints: 20_000,
  runs: 2_000,
  /** UTF-16 length of a link target in a text run. */
  hrefLength: 2_048,
  tokens: 5_000,
  assets: 2_000,
  assetBytes: 16 * 1024 * 1024,
  totalAssetBytes: 32 * 1024 * 1024,
  coordinate: 1_000_000,
  diagnostics: 100,
} as const;
