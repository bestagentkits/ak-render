/**
 * Narration of a deck: a recorded voice per slide with cue times and captions,
 * plus document-wide caption and soundtrack settings. All of it is private to
 * the author unless an audience copy asks for it.
 */

import type { EmbeddedAsset } from '../../spec/embedded-assets.js';
import { assetReferenceId } from '../../spec/embedded-assets.js';
import type { Schema } from '../schema.js';
import type { DeckDocument } from '../types.js';

export const CAPTION_MODES = ['off', 'sidecar', 'burned-in'] as const;

export interface Narration {
  /** `asset:<id>` of an embedded audio file. */
  audio: string;
  trimStartMs?: number;
  trimEndMs?: number;
  cues?: { cueId: string; atMs: number }[];
  captions?: { startMs: number; endMs: number; text: string }[];
}

export interface CaptionSettings {
  mode: (typeof CAPTION_MODES)[number];
  lang?: string;
}

export interface Soundtrack {
  /** `asset:<id>` of an embedded audio file. */
  src: string;
  gainDb?: number;
}

/** One day, far above any talk. */
const ms: Schema = { type: 'integer', minimum: 0, maximum: 86_400_000 };
const reference: Schema = { type: 'string', description: 'asset:<id> of embedded audio.' };

export const NARRATION_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['audio'],
  properties: {
    audio: reference,
    trimStartMs: ms,
    trimEndMs: ms,
    cues: {
      type: 'array',
      maxItems: 200,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['cueId', 'atMs'],
        properties: { cueId: { type: 'string', minLength: 1, maxLength: 200 }, atMs: ms },
      },
    },
    captions: {
      type: 'array',
      maxItems: 1000,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['startMs', 'endMs', 'text'],
        properties: { startMs: ms, endMs: ms, text: { type: 'string', maxLength: 500 } },
      },
    },
  },
};

export const CAPTION_SETTINGS_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['mode'],
  properties: {
    mode: { type: 'string', enum: CAPTION_MODES },
    lang: { type: 'string', pattern: '^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$' },
  },
};

export const SOUNDTRACK_SCHEMA: Schema = {
  type: 'object',
  additionalProperties: false,
  required: ['src'],
  properties: { src: reference, gainDb: { type: 'number', minimum: -60, maximum: 12 } },
};

export function checkNarration(
  deck: DeckDocument,
  assets: ReadonlyMap<string, EmbeddedAsset>,
  report: (path: string, message: string, rule: string) => void,
): void {
  const audio = (value: string, path: string): void => {
    const id = assetReferenceId(value);
    if (id === undefined) report(path, 'must be asset:<id>', 'deck/remote-media');
    else if (assets.get(id)?.kind !== 'audio') {
      report(path, `no audio asset "${id}" in assets`, 'deck/dangling-reference');
    }
  };
  if (deck.audio !== undefined) audio(deck.audio.src, 'audio.src');
  deck.slides.forEach((slide, i) => {
    const narration = slide.narration;
    if (narration === undefined) return;
    const path = `slides[${i}].narration`;
    audio(narration.audio, `${path}.audio`);
    const { trimStartMs = 0, trimEndMs } = narration;
    if (trimEndMs !== undefined && trimEndMs <= trimStartMs) {
      report(`${path}.trimEndMs`, 'must be after trimStartMs', 'deck/time-order');
    }
    let end = 0;
    (narration.captions ?? []).forEach((caption, k) => {
      if (caption.endMs <= caption.startMs || caption.startMs < end) {
        report(
          `${path}.captions[${k}]`,
          'captions must not overlap and each must end after it starts',
          'deck/time-order',
        );
      }
      end = caption.endMs;
    });
    const cues = (narration.cues ?? []).map((cue) => cue.cueId);
    if (new Set(cues).size !== cues.length) {
      report(`${path}.cues`, 'each cue has one time', 'deck/duplicate');
    }
  });
}
