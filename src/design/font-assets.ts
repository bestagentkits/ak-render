/** Font assets: their file signatures, and which family, weights and style each provides. */
import type { Asset, FontWeight } from './types.js';

/** What a font file of each type starts with. OpenType carries CFF or TrueType outlines. */
const SIGNATURES: Readonly<Record<string, readonly string[]>> = {
  'font/ttf': ['\x00\x01\x00\x00', 'true'],
  'font/otf': ['OTTO', '\x00\x01\x00\x00'],
  'font/woff': ['wOFF'],
  'font/woff2': ['wOF2'],
};

/**
 * Kept apart from the page signature check: pages take no font assets, and their
 * editor code carries that check.
 */
export function hasFontSignature(mime: string, bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, 4));
  return (SIGNATURES[mime] ?? []).includes(head);
}

const FIELDS = ['family', 'weight', 'fontStyle'] as const;

const isWeight = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 1000;

/** One weight, or a range that really is one, so each face has one way to be written. */
export function isFontWeight(value: unknown): value is FontWeight {
  if (!Array.isArray(value)) return isWeight(value);
  return value.length === 2 && value.every(isWeight) && (value[0] as number) < (value[1] as number);
}

const isFont = (mime: unknown) => typeof mime === 'string' && mime.startsWith('font/');

/** Fields a font lacks, or that something other than a font carries. */
export function faceFieldProblems(
  asset: Record<string, unknown>,
): Array<{ field: string; message: string }> {
  const font = isFont(asset.mime);
  return FIELDS.filter((field) => Object.hasOwn(asset, field) !== font).map((field) => ({
    field,
    message: font ? 'is required on a font' : 'belongs to font assets only',
  }));
}

/**
 * Ids of the font assets that provide a face another asset already provides:
 * the same family (letter case aside), the same style and overlapping weights.
 * Of two such assets the one reported is the same however they are listed.
 */
export function duplicateFaces(assets: Record<string, Asset>): string[] {
  const groups = new Map<string, Array<{ id: string; from: number; to: number }>>();
  for (const [id, asset] of Object.entries(assets)) {
    if (!isFont(asset.mime)) continue;
    const key = `${asset.fontStyle} ${String(asset.family).normalize('NFC').toLowerCase()}`;
    const weight = asset.weight as FontWeight;
    const [from, to] = Array.isArray(weight) ? weight : [weight, weight];
    const group = groups.get(key);
    if (group) group.push({ id, from, to });
    else groups.set(key, [{ id, from, to }]);
  }
  const duplicates: string[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => a.from - b.from || (a.id < b.id ? -1 : 1));
    let covered = 0;
    for (const face of group) {
      if (face.from <= covered) duplicates.push(face.id);
      covered = Math.max(covered, face.to);
    }
  }
  return duplicates.sort();
}
