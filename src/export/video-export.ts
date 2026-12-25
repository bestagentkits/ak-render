/**
 * A deck as an MP4 or WebM file. The compiled player is driven through its
 * clicks in a local browser while its animations are held and moved by hand, so
 * a frame depends on the schedule and never on the machine's clock. Frames go
 * to a local ffmpeg one at a time, and a picture that does not change is
 * captured once. Nothing leaves the machine.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUDIT_ORIGIN, serveVirtualPage } from '../audit/ui-audit-browser.js';
import { STAGE } from '../deck/stage.js';
import type { DeckDocument } from '../deck/types.js';
import {
  AUDIO_RATE,
  MAX_VIDEO_SECONDS,
  type Rehearsal,
  SAMPLES_PER_FRAME,
  type Schedule,
  type ScheduledSlide,
  VIDEO_FPS,
  videoSchedule,
  webVtt,
} from '../deck/video/schedule.js';
import type { Diagnostic } from '../diagnostics.js';
import { assetReferenceId, decodeBase64, parseEmbeddedAssets } from '../spec/embedded-assets.js';
import { isPipeOrDevice, type StagedOutput, stageOutput } from '../write-whole.js';
import { ExportError } from './export-errors.js';
import { type BrowserCandidate, launchExportBrowser } from './page-export.js';
import { isOneColour, readPngTile } from './png-stitch.js';
import { guardSignals } from './signal-guard.js';
import {
  Children,
  CODECS,
  decodeAudio,
  type Encoder,
  encodeArgs,
  findFfmpeg,
  type MixPart,
  mixWav,
  requireEncoders,
  startEncoder,
  type VideoFormat,
} from './video-media.js';

export const DEFAULT_VIDEO_TIMEOUT_MS = 30 * 60_000;
export const MAX_VIDEO_TIMEOUT_MS = 2 * 60 * 60_000;

export const CAPTION_CHOICES = ['off', 'sidecar', 'burned-in'] as const;
export type CaptionChoice = (typeof CAPTION_CHOICES)[number];

export interface VideoOptions {
  /** The compiled audience deck. */
  html: string;
  /** The validated deck it was compiled from, for narration and timing. */
  deck: DeckDocument;
  format: VideoFormat;
  out: string;
  rehearsal?: Rehearsal;
  /** Overrides the deck's `captions.mode`. */
  captions?: CaptionChoice;
  /** Pixels per stage unit: 1 gives 1280x720, 1.5 gives 1920x1080. */
  scale?: number;
  colorScheme?: 'light' | 'dark';
  baseDir?: string;
  ffmpeg?: string;
  executablePath?: string;
  timeoutMs?: number;
}

export interface VideoReceipt {
  format: VideoFormat;
  out: string;
  bytes: number;
  ms: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  seconds: number;
  /** Frames taken from the browser; the rest repeat one of them. */
  captured: number;
  audio: boolean;
  captions: CaptionChoice;
  /** The WebVTT file written beside the video. */
  captionFile?: string;
  slides: ScheduledSlide[];
  notes: string[];
  encoder: { path: string; version: string; video: string; audio?: string };
  browser: { source: BrowserCandidate['source']; path: string; version: string };
}

/** The deck cannot be timed; every reason is listed. */
export class ScheduleError extends Error {
  constructor(readonly diagnostics: Diagnostic[]) {
    super(diagnostics[0]?.message ?? 'the deck has no playback schedule');
  }
}

/** `talk.mp4` to `talk.vtt`. */
export const captionPath = (out: string): string => `${out.replace(/\.(mp4|webm)$/iu, '')}.vtt`;

interface VideoPage {
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg?: A): Promise<R>;
  screenshot(options: { type: 'png' }): Promise<Buffer>;
  addInitScript(script: () => void): Promise<void>;
}

type CaptureWindow = Window & {
  akDeck?: { ready: Promise<unknown>; goTo(id: string, step: number): boolean };
  /** Animations of earlier slides and clicks, which are left as they ended. */
  akVideoSeen?: WeakSet<Animation>;
};

/** Animations of the player are born paused, so none runs on the clock. */
function holdAnimations(): void {
  const native = Element.prototype.animate;
  Element.prototype.animate = function animate(frames, options) {
    const animation = native.call(this, frames, options);
    animation.pause();
    return animation;
  };
}

/** Waits for the player, and takes its toolbar and pointer out of the picture. */
async function preparePage(page: VideoPage): Promise<void> {
  const ready = await page.evaluate(async () => {
    const view = window as unknown as CaptureWindow;
    if (view.akDeck === undefined) return { player: false, fonts: 0, images: 0, box: '' };
    await view.akDeck.ready;
    await Promise.all([...document.fonts].map((face) => face.load().catch(() => undefined)));
    await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)));
    const sheet = document.styleSheets[0] as CSSStyleSheet;
    for (const rule of [
      'body>.ak-bar,.ak-toast,.ak-progress{display:none!important}',
      '*{cursor:none!important}',
      'html,body,.ak-doc>.ak-slide.is-current{background:var(--ak-video-back)!important}',
      '.ak-video-caption{position:fixed;left:50%;bottom:26px;translate:-50% 0;z-index:9;box-sizing:border-box;width:max-content;max-width:1040px;padding:10px 24px;border-radius:12px;background:rgba(8,10,16,.86);box-shadow:0 8px 28px rgba(0,0,0,.28);color:#fff;font-family:var(--ak-font-body,system-ui,sans-serif);font-size:27px;font-weight:500;line-height:1.35;text-align:center;text-wrap:balance;white-space:pre-line}',
    ]) {
      sheet.insertRule(rule, sheet.cssRules.length);
    }
    document.documentElement.classList.add('ak-immersive');
    window.dispatchEvent(new Event('resize'));
    view.akVideoSeen = new WeakSet();
    const rect = document
      .querySelector('.ak-doc > .ak-slide.is-current .ak-frame')
      ?.getBoundingClientRect();
    return {
      player: true,
      fonts: [...document.fonts].filter((face) => face.status === 'error').length,
      images: [...document.images].filter((image) => image.naturalWidth === 0).length,
      box: rect ? [rect.width, rect.height].map(Math.round).join('x') : '',
    };
  });
  if (!ready.player) throw new ExportError('load-failed', 'the deck player did not start');
  if (ready.fonts > 0 || ready.images > 0) {
    throw new ExportError(
      'load-failed',
      'a font or a picture did not load; a video with a hole in it is not exported as success',
    );
  }
  if (ready.box !== `${STAGE.width}x${STAGE.height}`) {
    throw new ExportError('capture-failed', `the slide is drawn at ${ready.box}, not the stage`);
  }
}

/**
 * Puts the animations this slide or click started at `time` ms and returns
 * when the last of them ends.
 */
async function seek(page: VideoPage, time: number): Promise<number> {
  return page.evaluate(async (at: number) => {
    const { akVideoSeen } = window as unknown as CaptureWindow;
    let end = 0;
    for (const animation of document.getAnimations()) {
      if (akVideoSeen?.has(animation)) continue;
      // The player draws earlier clicks again as finished animations; moving one
      // would play it a second time. A style animation that the clock has
      // already ended is still this slide's own, and is moved like the others.
      if (animation.playState === 'finished' && !(animation instanceof CSSAnimation)) continue;
      const last = Number(animation.effect?.getComputedTiming().endTime ?? 0);
      animation.pause();
      // A loop without end holds its first pose.
      if (!Number.isFinite(last)) {
        animation.currentTime = 0;
        continue;
      }
      end = Math.max(end, last);
      if (at >= last) animation.finish();
      else animation.currentTime = at;
    }
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return end;
  }, time);
}

/** Ends what is still playing and remembers it, before the next click. */
async function settle(page: VideoPage): Promise<void> {
  await page.evaluate(async () => {
    const { akVideoSeen } = window as unknown as CaptureWindow;
    for (const animation of document.getAnimations()) {
      const last = Number(animation.effect?.getComputedTiming().endTime ?? 0);
      if (Number.isFinite(last) && !akVideoSeen?.has(animation)) animation.finish();
      akVideoSeen?.add(animation);
    }
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

/**
 * A slide fades in over what is behind it. The letterbox of a screen would
 * flash dark between slides, so the colour behind is that of the slide left.
 */
async function backdrop(page: VideoPage): Promise<void> {
  await page.evaluate(() => {
    const frame = document.querySelector('.ak-doc > .ak-slide.is-current .ak-frame');
    if (frame === null) return;
    const color = getComputedStyle(frame).backgroundColor;
    // Not the slide a morph is leaving, which must stay clear above the new one.
    document.documentElement.style.setProperty('--ak-video-back', color);
  });
}

async function showCaption(page: VideoPage, text: string): Promise<void> {
  await page.evaluate((words: string) => {
    let box = document.querySelector<HTMLElement>('.ak-video-caption');
    if (words === '') {
      box?.remove();
      return;
    }
    if (box === null) {
      box = document.createElement('div');
      box.className = 'ak-video-caption';
      document.body.appendChild(box);
    }
    box.textContent = words;
  }, text);
}

async function captureFrames(
  page: VideoPage,
  schedule: Schedule,
  burnIn: boolean,
  encoder: Encoder,
  check: () => void,
): Promise<number> {
  let captured = 0;
  for (const [index, slide] of schedule.slides.entries()) {
    const clicks = [slide.start, ...slide.clicks];
    let last: Buffer | undefined;
    for (const [step, from] of clicks.entries()) {
      const to = clicks[step + 1] ?? slide.start + slide.frames;
      check();
      // The first slide is on screen already, its animations waiting.
      if (index > 0 || step > 0) {
        await settle(page);
        if (step === 0) await backdrop(page);
        // Held in the same task as the click, before the clock can move what
        // the styles start.
        await page.evaluate(
          ([id, at]: [string, number]) => {
            const view = window as unknown as CaptureWindow;
            view.akDeck?.goTo(id, at);
            for (const animation of document.getAnimations()) {
              if (view.akVideoSeen?.has(animation) || animation.playState === 'finished') continue;
              animation.pause();
              animation.currentTime = 0;
            }
          },
          [slide.id, step] as [string, number],
        );
      }
      let moving = true;
      let held: { png: Buffer; caption: string; times: number } | undefined;
      for (let frame = from; frame < to; frame += 1) {
        const caption = burnIn
          ? (slide.captions.find((c) => c.start <= frame && frame < c.end)?.text ?? '')
          : '';
        if (held !== undefined && !moving && held.caption === caption) {
          held.times += 1;
          continue;
        }
        if (held !== undefined) await encoder.frame(held.png, held.times);
        check();
        await showCaption(page, caption);
        // Each frame shows the end of its own thirtieth of a second.
        const time = ((frame - from + 1) * 1000) / schedule.fps;
        moving = time < (await seek(page, time));
        held = { png: await page.screenshot({ type: 'png' }), caption, times: 1 };
        captured += 1;
      }
      if (held !== undefined) {
        await encoder.frame(held.png, held.times);
        last = held.png;
      }
    }
    if (slide.objects > 0 && last !== undefined && isOneColour(readPngTile(last))) {
      throw new ExportError(
        'capture-failed',
        `slide ${index + 1} (${slide.id}) has ${slide.objects} object(s) but its frame is blank`,
      );
    }
  }
  return captured;
}

export async function exportVideo(options: VideoOptions): Promise<VideoReceipt> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_VIDEO_TIMEOUT_MS;
  const scale = options.scale ?? 1.5;
  const width = STAGE.width * scale;
  const height = STAGE.height * scale;
  if (![width, height].every((side) => Number.isInteger(side) && side % 2 === 0)) {
    throw new ExportError('usage', `--scale ${scale} gives ${width}x${height}; try 1, 1.5 or 2`);
  }
  if (isPipeOrDevice(options.out)) {
    throw new ExportError('write-failed', 'a video is written to a file, not a pipe or a device');
  }
  const signals = guardSignals();
  const children = new Children();
  const work = mkdtempSync(join(tmpdir(), '.ak-render-video-'));
  const drop = () => rmSync(work, { recursive: true, force: true });
  process.once('exit', drop);
  let browser: Awaited<ReturnType<typeof launchExportBrowser>> | undefined;
  let closing: Promise<void> | undefined;
  let expired = false;
  const stop = () => {
    children.stop();
    closing ??= browser?.browser.close().catch(() => undefined);
  };
  signals.onSignal(stop);
  const watchdog = setTimeout(() => {
    expired = true;
    stop();
  }, timeoutMs);
  const check = () => {
    if (signals.interrupted() || expired) {
      throw new ExportError('capture-failed', 'the export was interrupted');
    }
  };
  const staged: StagedOutput[] = [];
  try {
    const ffmpeg = await findFfmpeg(children, options.ffmpeg);
    const deck = options.deck;
    const shown = deck.slides.filter((slide) => slide.hidden !== true);
    const narrated = shown.flatMap((slide) => slide.narration?.audio ?? []);
    const sounds = [...narrated, ...(deck.audio === undefined ? [] : [deck.audio.src])];
    requireEncoders(ffmpeg, options.format, sounds.length > 0);

    const assets = parseEmbeddedAssets(deck.assets).assets;
    const pcm = new Map<string, { file: string; samples: number }>();
    for (const reference of sounds) {
      const id = assetReferenceId(reference) as string;
      if (pcm.has(id)) continue;
      check();
      const asset = assets.get(id);
      if (asset === undefined) throw new ExportError('load-failed', `no audio asset "${id}"`);
      const file = join(work, `${pcm.size}.pcm`);
      const samples = await decodeAudio(
        children,
        ffmpeg,
        {
          bytes: decodeBase64(asset.data),
          type: asset.type,
          source: join(work, `${pcm.size}.audio`),
          pcm: file,
          name: id,
        },
        MAX_VIDEO_SECONDS * AUDIO_RATE,
      );
      pcm.set(id, { file, samples });
    }

    const planned = videoSchedule(
      deck,
      new Map([...pcm].map(([id, decoded]) => [id, decoded.samples])),
      options.rehearsal,
    );
    if ('diagnostics' in planned) throw new ScheduleError(planned.diagnostics);
    const { schedule } = planned;
    const notes = [...schedule.notes];
    const decoded = (reference: string) =>
      pcm.get(assetReferenceId(reference) as string) as { file: string; samples: number };

    let audio: string | undefined;
    if (sounds.length > 0) {
      const total = schedule.frames * SAMPLES_PER_FRAME;
      const parts: MixPart[] = schedule.slides.flatMap((slide) =>
        slide.narration === undefined
          ? []
          : [
              {
                pcm: decoded(`asset:${slide.narration.asset}`).file,
                from: slide.narration.from,
                samples: slide.narration.samples,
                at: slide.start * SAMPLES_PER_FRAME,
                gain: 1,
              },
            ],
      );
      if (deck.audio !== undefined) {
        const track = decoded(deck.audio.src);
        parts.push({
          pcm: track.file,
          from: 0,
          samples: Math.min(track.samples, total),
          at: 0,
          gain: 10 ** ((deck.audio.gainDb ?? 0) / 20),
        });
        if (track.samples > total) notes.push('the soundtrack is cut where the video ends');
        if (track.samples < total) {
          notes.push('the soundtrack ends before the video does; it is not repeated');
        }
      }
      audio = join(work, 'mix.wav');
      mixWav(audio, total, parts);
    } else {
      notes.push('the deck has no narration or soundtrack: the video has no audio track');
    }

    const hasCaptions = schedule.slides.some((slide) => slide.captions.length > 0);
    const captions = options.captions ?? deck.captions?.mode ?? 'sidecar';
    if (captions === 'off' && hasCaptions) notes.push('captions are turned off and left out');

    const target = stageOutput(options.out, '.partial');
    staged.push(target);
    check();
    browser = await launchExportBrowser(options.executablePath, timeoutMs);
    check();
    const page = await browser.browser.newPage({
      viewport: { width: STAGE.width, height: STAGE.height },
      deviceScaleFactor: scale,
      colorScheme: options.colorScheme ?? 'light',
      reducedMotion: 'no-preference',
      serviceWorkers: 'block',
      acceptDownloads: false,
      locale: 'en-US',
      timezoneId: 'UTC',
    });
    await page.route('**/*', (handle) =>
      serveVirtualPage(handle, options.html, options.baseDir, {
        blocked: () => {},
        missing: () => {},
      }),
    );
    const view = page as unknown as VideoPage;
    await view.addInitScript(holdAnimations);
    await page.goto(`${AUDIT_ORIGIN}/`, { waitUntil: 'load', timeout: timeoutMs });
    await preparePage(view);
    await backdrop(view);
    const encoder = startEncoder(
      children,
      ffmpeg,
      encodeArgs(options.format, schedule.fps, audio, target.partial),
    );
    const captured = await captureFrames(view, schedule, captions === 'burned-in', encoder, check);
    const encoded = await encoder.finish();
    check();
    if (encoded !== schedule.frames) {
      throw new ExportError(
        'capture-failed',
        `ffmpeg wrote ${encoded} frames of ${schedule.frames}; the file is not kept`,
      );
    }
    let captionFile: string | undefined;
    let sidecar: StagedOutput | undefined;
    if (captions === 'sidecar' && hasCaptions) {
      captionFile = captionPath(options.out);
      sidecar = stageOutput(captionFile, '.partial');
      staged.push(sidecar);
      writeFileSync(sidecar.partial, webVtt(schedule));
    }
    const bytes = target.commit();
    sidecar?.commit();
    return {
      format: options.format,
      out: options.out,
      bytes,
      ms: Date.now() - started,
      width,
      height,
      fps: schedule.fps,
      frames: schedule.frames,
      seconds: schedule.frames / VIDEO_FPS,
      captured,
      audio: audio !== undefined,
      captions: hasCaptions ? captions : 'off',
      ...(captionFile === undefined ? {} : { captionFile }),
      slides: schedule.slides,
      notes,
      encoder: {
        path: ffmpeg.path,
        version: ffmpeg.version,
        video: CODECS[options.format].video,
        ...(audio === undefined ? {} : { audio: CODECS[options.format].audio }),
      },
      browser: {
        source: browser.choice.source,
        path: browser.choice.path,
        version: browser.browser.version(),
      },
    };
  } catch (error) {
    if (expired) {
      throw new ExportError(
        'timeout',
        `the video was not finished within ${timeoutMs}ms: raise --timeout (at most ${MAX_VIDEO_TIMEOUT_MS})`,
      );
    }
    if (signals.interrupted()) {
      throw new ExportError('capture-failed', 'the export was interrupted');
    }
    if (error instanceof ExportError || error instanceof ScheduleError) throw error;
    throw new ExportError(
      'capture-failed',
      (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'unknown error',
    );
  } finally {
    clearTimeout(watchdog);
    stop();
    await closing;
    for (const target of staged) target.discard();
    drop();
    process.off('exit', drop);
    await signals.end();
  }
}
