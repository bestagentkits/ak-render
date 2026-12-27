/**
 * Turning a write into a revision body: apply the JSON Patch (or take the
 * whole spec), validate, compile with the same compiler and budgets as
 * `POST /v1/render`, and name the result by the SHA-256 of its canonical JSON.
 * A write that does not validate and compile never becomes a revision.
 *
 * Bodies are stored create-only and read back before a head moves.
 *
 * No Node-only import: the Worker bundles this module.
 */

import { unportableReferences } from '../../../src/cloud/cloud-assets.js';
import { compileDeck, everySlide } from '../../../src/deck/html/compile.js';
import { deckNodes } from '../../../src/deck/outline.js';
import type { DeckDocument } from '../../../src/deck/types.js';
import { isDeckSpec } from '../../../src/document/document-kind.js';
import { isRenderError } from '../../../src/errors.js';
import { sha256Hex } from '../../../src/hash.js';
import { canonicalStringify, isPlainObject, type JsonValue } from '../../../src/json.js';
import { patch } from '../../../src/spec/patch.js';
import type { R2Bucket } from './bindings.js';
import { checkNodes, checkOutputBytes } from './config.js';
import { bodyKey, type DocRefusal, DOCUMENT_LIMITS, docRefusal } from './document-contract.js';
import { canvasSpec, isCanvas } from './document-canvas.js';
import { renderArtifact } from './render.js';

export interface PreparedSpec {
  spec: JsonValue;
  /** Canonical JSON, the exact bytes stored. */
  canonical: string;
  specHash: string;
  specBytes: number;
}

const utf8 = new TextEncoder();

export async function hashSpec(spec: JsonValue): Promise<Omit<PreparedSpec, 'spec'>> {
  const canonical = canonicalStringify(spec);
  return {
    canonical,
    specHash: `sha256:${await sha256Hex(canonical)}`,
    specBytes: utf8.encode(canonical).length,
  };
}

/**
 * The spec a write produces. `ops` applies to `base` (the head); otherwise
 * `spec` replaces it. Validation errors and compile failures are
 * `DOC_REJECTED` with diagnostics; an oversized spec is `DOC_QUOTA`.
 */
export async function prepareSpec(input: {
  base?: JsonValue;
  ops?: unknown;
  spec?: unknown;
}): Promise<PreparedSpec | DocRefusal> {
  if (isCanvas(input.base)) return docRefusal('DOC_REJECTED', 'save the validated design as a whole');
  if (isCanvas(input.spec)) {
    const checked = canvasSpec(input.spec);
    if ('code' in checked) return checked;
    const hashed = await hashSpec(checked.spec);
    if (hashed.specBytes > DOCUMENT_LIMITS.specBytes) return docRefusal('DOC_QUOTA', 'the design exceeds the revision budget');
    return { ...checked, ...hashed };
  }
  const usePatch = input.ops !== undefined;
  if (usePatch && input.base === undefined) {
    return docRefusal('DOC_BAD_REQUEST', 'ops need an existing revision to apply to');
  }
  if (!usePatch && (input.spec === undefined || input.spec === null)) {
    return docRefusal('DOC_BAD_REQUEST', 'send ops or a spec');
  }
  const result = usePatch ? patch(input.base, input.ops) : patch(input.spec, []);
  if (!result.applied || !result.ok) {
    return docRefusal(
      'DOC_REJECTED',
      result.applied ? 'the resulting spec does not validate' : 'the patch could not be applied',
      { diagnostics: result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').slice(0, 20) },
    );
  }
  if (!isPlainObject(result.spec)) {
    return docRefusal('DOC_REJECTED', 'a Page Spec is an object');
  }
  const hashed = await hashSpec(result.spec);
  if (hashed.specBytes > DOCUMENT_LIMITS.specBytes) {
    return docRefusal(
      'DOC_QUOTA',
      `a revision's spec is at most ${DOCUMENT_LIMITS.specBytes} bytes of JSON, this one is ${hashed.specBytes}`,
    );
  }
  if (isDeckSpec(result.spec)) {
    // The editor must draw hidden slides too. Never resolve files against the
    // machine running Studio, or accept an artifact that needs a network.
    try {
      if (unportableReferences(result.spec).length > 0) {
        return docRefusal('DOC_REJECTED', 'embed all deck media before uploading');
      }
      const deck = result.spec as unknown as DeckDocument;
      // Check the actual presentation first. Drawing all slides alone would
      // allow a document with no visible slide, which cannot even be opened.
      const audience = compileDeck(deck, { allowOverflow: true });
      const editor = deck.slides.some((slide) => slide.hidden)
        ? compileDeck(everySlide(deck), { allowOverflow: true })
        : audience;
      const limit = checkNodes(deckNodes(deck).length) ?? checkOutputBytes(Math.max(audience.bytes, editor.bytes));
      if (limit) return docRefusal('DOC_QUOTA', `the deck exceeds the ${limit.budget} budget`);
      return { spec: result.spec, ...hashed };
    } catch (error) {
      return docRefusal('DOC_REJECTED', isRenderError(error) ? error.message : 'the deck could not be compiled');
    }
  }
  const compiled = renderArtifact({ spec: result.spec });
  if (!compiled.ok) {
    return docRefusal('DOC_REJECTED', `the spec does not compile: ${compiled.message}`, {
      diagnostics: [
        {
          code: compiled.code,
          message: compiled.message,
          ...(compiled.details === undefined ? {} : { details: compiled.details }),
        },
      ],
    });
  }
  return { spec: result.spec, ...hashed };
}

/** The document title: the spec's `title`, else its `meta.title`, trimmed to the limit. */
export function titleOf(spec: JsonValue): string {
  if (isCanvas(spec)) return (spec.name?.trim() || 'Untitled design').slice(0, DOCUMENT_LIMITS.titleChars);
  const meta = isPlainObject(spec) && isPlainObject(spec.meta) ? spec.meta : undefined;
  for (const value of [isPlainObject(spec) ? spec.title : undefined, meta?.title]) {
    const title = typeof value === 'string' ? value.trim() : '';
    if (title !== '') return title.slice(0, DOCUMENT_LIMITS.titleChars);
  }
  return 'Untitled';
}

/** Whether a body is already stored, so a restore or a repeat costs no bytes. */
export async function bodyExists(bucket: R2Bucket, documentId: string, specHash: string): Promise<boolean> {
  return (await bucket.head(bodyKey(documentId, specHash))) !== null;
}

/**
 * Store one body create-only and read it back. An existing body with the
 * same key is the same bytes by construction (content addressing), and the
 * readback proves it either way.
 */
export async function storeBody(
  bucket: R2Bucket,
  documentId: string,
  prepared: Omit<PreparedSpec, 'spec'>,
): Promise<boolean> {
  const key = bodyKey(documentId, prepared.specHash);
  try {
    await bucket.put(key, prepared.canonical, {
      httpMetadata: { contentType: 'application/json' },
      onlyIf: { etagDoesNotMatch: '*' },
    });
    const stored = await bucket.get(key);
    if (stored === null) return false;
    return `sha256:${await sha256Hex(await stored.text())}` === prepared.specHash;
  } catch {
    return false;
  }
}

/** Delete bodies no revision will name. False when the bucket refused; never throws. */
export async function discardBodies(bucket: R2Bucket, documentId: string, specHashes: string[]): Promise<boolean> {
  if (specHashes.length === 0) return true;
  try {
    await bucket.delete([...new Set(specHashes)].map((specHash) => bodyKey(documentId, specHash)));
    return true;
  } catch {
    return false;
  }
}

/** Read one body back as a spec, checking its hash. */
export async function readBody(
  bucket: R2Bucket,
  documentId: string,
  specHash: string,
): Promise<JsonValue | undefined> {
  try {
    const stored = await bucket.get(bodyKey(documentId, specHash));
    if (stored === null) return undefined;
    const text = await stored.text();
    if (`sha256:${await sha256Hex(text)}` !== specHash) return undefined;
    return JSON.parse(text) as JsonValue;
  } catch {
    return undefined;
  }
}
