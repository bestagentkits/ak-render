/**
 * The faces text may be set in: the bundled ones and font assets of a design.
 * There is no system font lookup, so a result does not depend on the machine.
 */
import type { Asset, DesignDocument } from '../../design/types.js';
import { decodeBase64 } from '../../spec/embedded-assets.js';
import { sha256Bytes } from '../../spec/sha256.js';
import {
  FONT_LIMITS,
  type FontBudget,
  type FontDecompressors,
  FontError,
} from './font-container.js';
import { parseFont } from './font-file.js';
import { BUNDLED_FONT_TABLES, type BundledFontTable } from './metrics.generated.js';
import { embeddingRights } from './rights.js';
import type { FontMatch, FontMetrics, FontRegistry } from './types.js';

export const DEFAULT_FAMILY = 'AK Geist';

function bundledFace(table: BundledFontTable): FontMetrics {
  let index: Map<number, number> | undefined;
  const weights = table.weights;
  const first = weights[0] as number;
  const last = weights.at(-1) as number;
  return {
    id: `bundled:${table.family}`,
    family: table.family,
    source: 'bundled',
    unitsPerEm: table.unitsPerEm,
    ascender: table.ascender,
    descender: table.descender,
    ink(weight) {
      const value = Math.min(last, Math.max(first, weight));
      // Between two recorded weights the larger bound holds.
      let high = 0;
      while ((weights[high] as number) < value) high += 1;
      const low = (weights[high] as number) === value ? high : high - 1;
      return {
        top: Math.max(table.inkTop[low] as number, table.inkTop[high] as number),
        bottom: Math.max(table.inkBottom[low] as number, table.inkBottom[high] as number),
      };
    },
    weightMin: first,
    weightMax: last,
    italic: false,
    rights: embeddingRights(table.fsType),
    advance(codePoint, weight) {
      index ??= new Map([...table.chars].map((c, i) => [c.codePointAt(0) as number, i]));
      const at = index.get(codePoint);
      if (at === undefined) return undefined;
      const value = Math.min(last, Math.max(first, weight));
      let low = 0;
      while (low + 2 < weights.length && (weights[low + 1] as number) <= value) low += 1;
      const span = (weights[low + 1] as number) - (weights[low] as number);
      const share = (value - (weights[low] as number)) / span;
      const from = table.widths[low]?.[at] as number;
      const to = table.widths[low + 1]?.[at] as number;
      // The table is unrounded; rasterisers round each advance to a whole unit, once.
      return Math.round(from + (to - from) * share);
    },
  };
}

export const BUNDLED_FACES: readonly FontMetrics[] = BUNDLED_FONT_TABLES.map(bundledFace);

/** The closest face: the right slant first, then the nearest weight range. */
function closest(faces: readonly FontMetrics[], weight: number, italic: boolean): FontMetrics {
  const score = (face: FontMetrics): number =>
    (face.italic === italic ? 0 : 10_000) +
    Math.max(face.weightMin - weight, weight - face.weightMax, 0);
  return [...faces].sort((a, b) => score(a) - score(b) || (a.id < b.id ? -1 : 1))[0] as FontMetrics;
}

/** A registry over the bundled faces and the given local ones, which take precedence. */
export function createFontRegistry(local: readonly FontMetrics[] = []): FontRegistry {
  const families = (faces: readonly FontMetrics[]): Map<string, FontMetrics[]> => {
    const map = new Map<string, FontMetrics[]>();
    for (const face of faces) map.set(face.family, [...(map.get(face.family) ?? []), face]);
    return map;
  };
  const own = families(local);
  const bundled = families(BUNDLED_FACES);
  const byId = new Map([...BUNDLED_FACES, ...local].map((face) => [face.id, face]));
  return {
    face: (id) => byId.get(id),
    resolve(family, weight, italic): FontMatch {
      const wanted = family ?? DEFAULT_FAMILY;
      const exact = own.get(wanted) ?? bundled.get(wanted);
      if (exact) return { face: closest(exact, weight, italic) };
      const alias = bundled.get(`AK ${wanted}`);
      const face = closest(alias ?? (bundled.get(DEFAULT_FAMILY) as FontMetrics[]), weight, italic);
      const reason = alias ? 'alias' : 'missing-family';
      return { face, substitution: { requested: wanted, used: face.family, reason } };
    },
  };
}

/** Measurements of a local font file, registered under `family`. */
export function fontFaceFromBytes(
  family: string,
  bytes: Uint8Array,
  decompress: FontDecompressors,
  budget?: FontBudget,
): FontMetrics {
  const font = parseFont(bytes, decompress, budget);
  if (!font.variableAdvances)
    throw new FontError('a variable font without HVAR cannot be measured; use a static instance');
  return {
    id: `asset:${sha256Bytes(bytes)}`,
    family,
    source: 'asset',
    unitsPerEm: font.unitsPerEm,
    ascender: font.ascender,
    descender: font.descender,
    ink: font.ink,
    weightMin: font.weightMin,
    weightMax: font.weightMax,
    italic: font.italic,
    rights: embeddingRights(font.fsType),
    advance(codePoint, weight) {
      const glyph = font.cmap.get(codePoint);
      return glyph === undefined ? undefined : Math.round(font.advance(glyph, weight));
    },
  };
}

export interface DocumentFonts {
  faces: FontMetrics[];
  /** Font assets that could not be used, with why. */
  problems: Array<{ asset: string; message: string }>;
}

/**
 * The faces of a design's font assets. An asset's `name` is its family name, as
 * in the lock rules. `bytesOf` supplies assets a package stores beside the manifest.
 */
export function documentFonts(
  doc: DesignDocument,
  decompress: FontDecompressors,
  bytesOf?: (id: string, asset: Asset) => Uint8Array | undefined,
): DocumentFonts {
  const out: DocumentFonts = { faces: [], problems: [] };
  const budget: FontBudget = { bytes: FONT_LIMITS.documentBytes };
  /** Faces tried, so that broken ones cannot make a design cost more. */
  let tried = 0;
  for (const [id, asset] of Object.entries(doc.assets ?? {})) {
    if (!asset.mime.startsWith('font/')) continue;
    const problem = (message: string) => out.problems.push({ asset: id, message });
    if (!asset.name) {
      problem('the font asset has no name, so no text can ask for it');
      continue;
    }
    // Both the declared size and the encoded length, before anything is decoded.
    const encoded = asset.data?.length ?? 0;
    if (asset.size > FONT_LIMITS.fileBytes || encoded > (FONT_LIMITS.fileBytes * 4) / 3 + 4) {
      problem('the font file is too large');
      continue;
    }
    if (++tried > FONT_LIMITS.documentFaces) {
      problem(`over the budget of ${FONT_LIMITS.documentFaces} fonts for one design`);
      continue;
    }
    try {
      const bytes = asset.data === undefined ? bytesOf?.(id, asset) : decodeBase64(asset.data);
      if (!bytes) problem('the font file is not available');
      else if (bytes.length !== asset.size || sha256Bytes(bytes) !== asset.sha256)
        problem('the font file does not match its hash');
      else out.faces.push(fontFaceFromBytes(asset.name, bytes, decompress, budget));
    } catch (error) {
      problem((error as Error).message);
    }
  }
  return out;
}
