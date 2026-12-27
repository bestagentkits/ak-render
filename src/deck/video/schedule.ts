/**
 * The playback schedule of a deck video: which slide and click each frame
 * shows, where each narration starts and when each caption is up. It is pure
 * arithmetic over the deck, the decoded length of each narration and the
 * rehearsal record, so the same input always gives the same frames.
 *
 * A slide lasts as long as the longest of its trimmed narration and its stated
 * time (the rehearsal record, else `duration`). Each slide starts on a frame
 * boundary, so picture and sound never drift apart over a long talk.
 */

import { type Diagnostic, DiagnosticBag } from '../../diagnostics.js';
import { MOTION_EASINGS } from '../../motion/recipes.js';
import { resolveDeck, resolveDeckTheme } from '../geometry.js';
import { audienceSlides } from '../html/audience.js';
import { slideTimeline } from '../motion/timeline.js';
import type { DeckDocument } from '../types.js';
import type { CaptionSettings } from './narration-schema.js';

export const VIDEO_FPS = 30;
export const AUDIO_RATE = 48_000;
export const SAMPLES_PER_FRAME = AUDIO_RATE / VIDEO_FPS;
/** One hour; it bounds the frames encoded and the audio held on disk. */
export const MAX_VIDEO_SECONDS = 3_600;

export interface Rehearsal {
  /** Seconds spent on each slide, by slide id; slides not timed are absent. */
  seconds: ReadonlyMap<string, number>;
}

/** The timing record the presenter console saves. */
export function parseRehearsal(text: string): Rehearsal | { refused: string } {
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch {
    return { refused: 'is not JSON' };
  }
  const data = record as { kind?: unknown; version?: unknown; slides?: unknown };
  if (data?.kind !== 'ak-deck-rehearsal' || data.version !== 1 || !Array.isArray(data.slides)) {
    return { refused: 'is not a version 1 rehearsal timing file saved by the presenter view' };
  }
  const seconds = new Map<string, number>();
  for (const entry of data.slides as { id?: unknown; seconds?: unknown }[]) {
    const value = entry?.seconds;
    if (typeof entry?.id !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) {
      return { refused: 'has a slide without an id and a number of seconds' };
    }
    if (value < 0 || value > MAX_VIDEO_SECONDS) return { refused: 'has an impossible slide time' };
    if (value > 0) seconds.set(entry.id, value);
  }
  return { seconds };
}

export interface NarrationClip {
  /** Asset id of the recording. */
  asset: string;
  /** First sample used and the number of samples used, at `AUDIO_RATE`. */
  from: number;
  samples: number;
}

export interface ScheduledCaption {
  /** Frames from the start of the video; `end` is the first frame without it. */
  start: number;
  end: number;
  startMs: number;
  endMs: number;
  text: string;
}

export interface ScheduledSlide {
  id: string;
  /** Position in the source deck. */
  source: number;
  /** Objects still shown when the slide ends; with any, a flat last frame is a fault. */
  objects: number;
  start: number;
  frames: number;
  /** Frame, from the start of the video, at which click 1, 2 and so on happens. */
  clicks: number[];
  narration?: NarrationClip;
  captions: ScheduledCaption[];
  /** What set the length of the slide. */
  timedBy: 'narration' | 'rehearsal' | 'duration';
}

export interface Schedule {
  fps: number;
  frames: number;
  slides: ScheduledSlide[];
  /** What the author should know; nothing here stops the export. */
  notes: string[];
}

export type ScheduleResult = { schedule: Schedule } | { diagnostics: Diagnostic[] };

/** Decoded length of each narration asset, in samples at `AUDIO_RATE`. */
export type AudioLengths = ReadonlyMap<string, number>;

const seconds = (ms: number): string => `${Math.round(ms) / 1000} s`;

export function videoSchedule(
  deck: DeckDocument,
  lengths: AudioLengths,
  rehearsal?: Rehearsal,
  captionMode: CaptionSettings['mode'] = deck.captions?.mode ?? 'sidecar',
): ScheduleResult {
  const resolved = resolveDeck(deck);
  const theme = resolveDeckTheme(deck, new DiagnosticBag());
  const easings = { ...MOTION_EASINGS, standard: theme.light['motion-easing'] ?? 'ease' };
  const shown = audienceSlides(resolved);
  const diagnostics: Diagnostic[] = [];
  const notes: string[] = [];
  const slides: ScheduledSlide[] = [];
  let start = 0;
  let spaced = 0;
  let outran = 0;
  const refuse = (path: string, message: string, rule: string, slide?: string): void => {
    diagnostics.push({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'error',
      path,
      message,
      details: { rule, ...(slide === undefined ? {} : { slide }) },
    });
  };
  if (shown.length === 0) {
    refuse('slides', 'every slide is hidden; unhide at least one', 'deck/video-empty');
  }

  if (rehearsal !== undefined) {
    const ids = new Set(shown.map((slide) => slide.id));
    const matched = [...rehearsal.seconds.keys()].filter((id) => ids.has(id)).length;
    if (matched === 0) {
      refuse(
        '$',
        'the rehearsal file times none of the slides of this deck; rehearse this deck again, or leave --rehearsal out',
        'deck/video-rehearsal',
      );
    } else if (matched < rehearsal.seconds.size) {
      notes.push(
        `${rehearsal.seconds.size - matched} rehearsed slide(s) are not in this video and were not used`,
      );
    }
  }

  shown.forEach((slide, index) => {
    const authored = deck.slides[slide.source] as DeckDocument['slides'][number];
    const path = `slides[${slide.source}]`;
    const report = (at: string, message: string, rule: string): void =>
      refuse(at, message, rule, slide.id);
    const narration = authored.narration;
    let clip: NarrationClip | undefined;
    if (narration !== undefined) {
      const asset = narration.audio.slice('asset:'.length);
      const length = lengths.get(asset) ?? 0;
      const sample = (ms: number) => Math.round((ms * AUDIO_RATE) / 1000);
      const from = sample(narration.trimStartMs ?? 0);
      const to = narration.trimEndMs === undefined ? length : sample(narration.trimEndMs);
      if (to > length || from >= to) {
        report(
          `${path}.narration`,
          `the trim goes past the recording, which is ${seconds((length * 1000) / AUDIO_RATE)} long; change trimStartMs or trimEndMs`,
          'deck/video-trim',
        );
        return;
      }
      clip = { asset, from, samples: to - from };
    }
    const spoken = clip === undefined ? 0 : (clip.samples * 1000) / AUDIO_RATE;
    const rehearsed = rehearsal?.seconds.get(slide.id);
    const planned = rehearsed ?? authored.duration;
    if (clip === undefined && planned === undefined) {
      report(
        path,
        `slide "${slide.id}" has no time: set ${path}.duration in seconds, add narration, or pass --rehearsal with a timing file from the presenter view`,
        'deck/video-untimed',
      );
      return;
    }
    const lasts = Math.max(spoken, (planned ?? 0) * 1000);
    const frames = Math.max(1, Math.ceil((lasts * VIDEO_FPS) / 1000 - 1e-6));
    const timedBy =
      clip !== undefined && spoken >= (planned ?? 0) * 1000
        ? 'narration'
        : rehearsed !== undefined
          ? 'rehearsal'
          : 'duration';
    if (clip !== undefined && planned !== undefined && spoken > planned * 1000) outran += 1;

    const timeline = slideTimeline(slide.objects, easings);
    const builds = timeline.builds;
    const at: (number | undefined)[] = new Array(builds).fill(undefined);
    (narration?.cues ?? []).forEach((cue, k) => {
      const named = /^step:([1-9]\d*)$/u.exec(cue.cueId);
      const build = named
        ? Number(named[1])
        : timeline.cues.find((entry) => entry.track === cue.cueId)?.build;
      const where = `${path}.narration.cues[${k}]`;
      if (build === undefined || build < 1 || build > builds) {
        report(
          where,
          builds === 0
            ? `"${cue.cueId}" names no click: this slide has none; remove the cue`
            : `"${cue.cueId}" names no click of this slide; use "step:1" to "step:${builds}" or the id of an animation that a click starts`,
          'deck/video-unknown-cue',
        );
      } else if (at[build - 1] !== undefined && at[build - 1] !== cue.atMs) {
        report(where, `click ${build} already has another time`, 'deck/video-cue-order');
      } else at[build - 1] = cue.atMs;
    });
    if (clip === undefined) {
      /* No recording to align with: the clicks share the slide's time evenly. */
      for (let k = 0; k < builds; k += 1) at[k] = (lasts * (k + 1)) / (builds + 1);
      if (builds > 0) spaced += 1;
    }
    const missing = at.flatMap((time, k) => (time === undefined ? [`step:${k + 1}`] : []));
    if (missing.length > 0) {
      report(
        `${path}.narration.cues`,
        `slide "${slide.id}" is narrated and ${missing.length} of its ${builds} click(s) have no time; add cues such as {cueId: "${missing[0]}", atMs: …}, timed from the start of the slide (missing: ${missing.join(', ')})`,
        'deck/video-missing-cue',
      );
      return;
    }
    const times = at as number[];
    if (times.some((time, k) => time <= (times[k - 1] ?? 0) || time >= lasts)) {
      report(
        `${path}.narration.cues`,
        `click times must rise, and lie after the start and before the end of the slide (${seconds(lasts)})`,
        'deck/video-cue-order',
      );
      return;
    }
    // Every build, including the opening state, needs a frame of its own.
    const frameAt = (ms: number) => start + Math.round((ms * VIDEO_FPS) / 1000);
    const clicks = times.map(frameAt);
    const lost = clicks.findIndex(
      (frame, k) => frame <= (clicks[k - 1] ?? start) || frame >= start + frames,
    );
    if (lost >= 0) {
      report(
        clip ? `${path}.narration.cues` : path,
        `click ${lost + 1} on slide "${slide.id}" leaves a build with no frame at ${VIDEO_FPS} fps; spread clicks apart and leave at least one frame before the first and after the last, or lengthen the slide`,
        'deck/video-cue-frame',
      );
      return;
    }
    // The player finishes earlier animations when advancing. Check every
    // build against its next click, including the transition before build 0.
    if (theme.motionPolicy === 'full') {
      const transition =
        index > 0 && authored.transition !== undefined && authored.transition.kind !== 'none'
          ? authored.transition.durationMs
          : 0;
      const motion = new Array<number>(builds + 1).fill(0);
      motion[0] = transition;
      for (const entry of timeline.cues) {
        const wait = entry.build === 0 ? transition : 0;
        motion[entry.build] = Math.max(
          motion[entry.build] ?? 0,
          wait + entry.start + entry.duration,
        );
      }
      const cut = motion.findIndex((duration, build) => {
        const available = (times[build] ?? lasts) - (times[build - 1] ?? 0);
        const count = (clicks[build] ?? start + frames) - (clicks[build - 1] ?? start);
        return duration > available + 1 || duration * VIDEO_FPS > count * 1000;
      });
      if (cut >= 0) {
        const when = cut === 0 ? 'on entry' : `after click ${cut}`;
        const until = cut === builds ? 'the slide ends' : `click ${cut + 1}`;
        report(
          path,
          `motion ${when} on slide "${slide.id}" needs ${seconds(motion[cut] as number)} before ${until}; shorten the motion or allow more time`,
          'deck/video-motion-cut',
        );
        return;
      }
    }
    const late = (narration?.captions ?? []).findIndex((caption) => caption.endMs > lasts + 1);
    if (late >= 0) {
      report(
        `${path}.narration.captions[${late}]`,
        `the caption ends after its slide, which ends at ${seconds(lasts)}; end it earlier`,
        'deck/video-caption-late',
      );
      return;
    }
    const captions = (narration?.captions ?? []).map((caption) => ({
      start: frameAt(caption.startMs),
      end: frameAt(caption.endMs),
      startMs: (start * 1000) / VIDEO_FPS + caption.startMs,
      endMs: (start * 1000) / VIDEO_FPS + caption.endMs,
      text: caption.text,
    }));
    if (captionMode === 'burned-in') {
      const empty = captions.findIndex((caption) => caption.start >= caption.end);
      if (empty >= 0) {
        report(
          `${path}.narration.captions[${empty}]`,
          `this caption has no frame at ${VIDEO_FPS} fps; lengthen it or choose --captions sidecar`,
          'deck/video-caption-frame',
        );
        return;
      }
    }
    /* The last entrance or exit of an object says whether it stays. */
    const gone = new Map<string, boolean>();
    for (const entry of timeline.cues) {
      if (entry.kind !== 'emphasis') gone.set(entry.object, entry.kind === 'exit');
    }
    slides.push({
      id: slide.id,
      source: slide.source,
      objects: slide.objects.length - [...gone.values()].filter(Boolean).length,
      start,
      frames,
      clicks,
      ...(clip === undefined ? {} : { narration: clip }),
      captions,
      timedBy,
    });
    start += frames;
  });

  if (diagnostics.length === 0 && start > MAX_VIDEO_SECONDS * VIDEO_FPS) {
    refuse(
      'slides',
      `the video would last ${Math.ceil(start / VIDEO_FPS)} s; the limit is ${MAX_VIDEO_SECONDS} s. Export the deck in parts`,
      'deck/video-too-long',
    );
  }
  if (diagnostics.length > 0) return { diagnostics };
  if (spaced > 0) {
    notes.push(
      `${spaced} slide(s) without narration: their clicks are spread evenly over the slide`,
    );
  }
  if (outran > 0) {
    notes.push(`${outran} slide(s): the narration runs past the planned or rehearsed time`);
  }
  const hidden = deck.slides.filter((slide) => slide.hidden === true && slide.narration).length;
  if (hidden > 0) notes.push(`${hidden} hidden narrated slide(s) left out`);
  return { schedule: { fps: VIDEO_FPS, frames: start, slides, notes } };
}

const stamp = (ms: number): string => {
  const whole = Math.round(ms);
  const part = (value: number, size = 2) => String(value).padStart(size, '0');
  return `${part(Math.floor(whole / 3_600_000))}:${part(Math.floor(whole / 60_000) % 60)}:${part(Math.floor(whole / 1000) % 60)}.${part(whole % 1000, 3)}`;
};

/** WebVTT of every caption; the text is written so that it cannot open a tag or a cue. */
export function webVtt(schedule: Schedule): string {
  const safe = (text: string) =>
    text
      .replace(/&/gu, '&amp;')
      .replace(/</gu, '&lt;')
      .replace(/>/gu, '&gt;')
      .split(/\r\n?|\n/u)
      .filter((line) => line.trim() !== '')
      .join('\n');
  return `WEBVTT\n${schedule.slides
    .flatMap((slide) => slide.captions)
    .map((cue) => `\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${safe(cue.text)}\n`)
    .join('')}`;
}
