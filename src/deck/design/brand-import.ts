/**
 * Read an approved brand kit from a folder of local files into a deck. Only
 * files beside the kit are read, nothing is fetched, and a kit that does not
 * say `approved: true` is refused. Reference pictures are stored for the author
 * and the compiler never reads them.
 */

import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { confinedFile } from '../../assets/local-asset-check.js';
import { isPlainObject } from '../../json.js';
import { contentAssetId } from '../../spec/embedded-assets.js';
import { parseSpec } from '../../spec/parse.js';
import type { DeckDocument } from '../types.js';
import { validateDeck } from '../validate.js';

const FIELDS = ['name', 'approved', 'palette', 'heading', 'body', 'logos', 'references'];

const TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const MAX_FILE = 2 * 1024 * 1024;

export type BrandImport =
  /** `files` are the pictures read, which the caller must not write over. */
  { ok: true; deck: DeckDocument; files: string[] } | { ok: false; message: string };

class Refused extends Error {}

function picture(dir: string, reference: unknown): [string, unknown, string] {
  const named = JSON.stringify(reference);
  if (typeof reference !== 'string' || /^[a-z][a-z0-9+.-]*:/iu.test(reference)) {
    throw new Refused(`${named} is not a file beside the kit; nothing is fetched`);
  }
  const type = TYPES[extname(reference).toLowerCase()];
  if (type === undefined) throw new Refused(`${named} is not a PNG, JPEG, GIF or WebP`);
  const file = confinedFile(dir, reference);
  if (file.status === 'outside') throw new Refused(`${named} leaves the folder of the kit`);
  if (file.status === 'missing') throw new Refused(`${named} is not beside the kit`);
  if (statSync(file.path).size > MAX_FILE) throw new Refused(`${named} is over 2 MB`);
  const data = readFileSync(file.path);
  const id = contentAssetId('image', createHash('sha256').update(data).digest('hex'));
  return [id, { type, data: data.toString('base64') }, file.path];
}

/** `kit` is the kit file's text and `dir` its folder. */
export function importBrand(deckInput: unknown, kit: string, dir: string): BrandImport {
  const checked = validateDeck(deckInput);
  if (checked.deck === undefined) {
    const first = checked.diagnostics.find((d) => d.severity === 'error');
    return { ok: false, message: `the deck is not valid: ${first?.path}: ${first?.message}` };
  }
  try {
    const source = parseSpec(kit);
    if (!isPlainObject(source)) throw new Refused('the kit must be a mapping');
    const unknown = Object.keys(source).find((key) => !FIELDS.includes(key));
    if (unknown !== undefined) throw new Refused(`unknown field "${unknown.slice(0, 40)}"`);
    if (source.approved !== true) {
      throw new Refused('the kit does not say `approved: true`; only its owner may approve it');
    }
    const assets: Record<string, unknown> = { ...checked.deck.assets };
    const brand: Record<string, unknown> = { ...source };
    const files: string[] = [];
    for (const key of ['logos', 'references']) {
      const list = source[key];
      if (list === undefined) continue;
      if (!Array.isArray(list)) throw new Refused(`${key} must be a list of files`);
      brand[key] = [
        ...new Set(
          list.map((reference) => {
            const [id, asset, path] = picture(dir, reference);
            assets[id] = asset;
            files.push(path);
            return id;
          }),
        ),
      ];
    }
    const deck = {
      ...checked.deck,
      ...(Object.keys(assets).length === 0 ? {} : { assets }),
      brand,
    };
    const result = validateDeck(deck);
    if (result.deck === undefined) {
      const first = result.diagnostics.find((d) => d.severity === 'error');
      throw new Refused(`${first?.path}: ${first?.message}`);
    }
    return { ok: true, deck: result.deck, files };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, message: error.message };
    return {
      ok: false,
      message: `cannot read the kit: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
