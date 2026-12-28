import { linkSync, lstatSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { withDrawnPage } from '../../dist/canvas/io/export-browser.js';
import { VIDEO_FPS } from '../../dist/deck/video/schedule.js';
import { stageVideoFiles } from '../../dist/export/video-files.js';
import {
  Children,
  encodeArgs,
  findFfmpeg,
  requireEncoders,
  startEncoder,
} from '../../dist/export/video-media.js';
import { check, snapshot } from './layers.mjs';

// Use the same SVG that a manual seek displays. No browser animation clock
// or 3D device can affect which instant is sent to the deck video encoder.
export async function renderVideo(project, destination, signal) {
  const out = resolve(destination);
  const format = extname(out).slice(1);
  check(['mp4', 'webm'].includes(format), 'Choose an MP4 or WebM file');
  check(!lstatSync(out, { throwIfNoEntry: false }), 'Choose a new output file');
  const { width, height } = project.design.nodes[project.frame];
  const count = Math.ceil((project.durationMs * VIDEO_FPS) / 1000);
  const still = project.policy !== 'full';
  signal?.throwIfAborted();
  const children = new Children();
  const staged = stageVideoFiles(out);
  const cancel = () => children.stop();
  const budget = 120_000;
  const deadline = AbortSignal.timeout(budget);
  deadline.addEventListener('abort', cancel);
  signal?.addEventListener('abort', cancel);
  try {
    const ffmpeg = await findFfmpeg(children);
    requireEncoders(ffmpeg, format, false);
    const encoder = startEncoder(
      children,
      ffmpeg,
      encodeArgs(format, VIDEO_FPS, undefined, staged.target.partial),
    );
    await withDrawnPage(
      {
        html: '<!doctype html><style>body{margin:0}img{display:block}</style><img alt="">',
        viewport: { width, height },
        faces: [],
        scale: 1,
        timeoutMs: budget,
        signal,
        executablePath: chromium.executablePath(),
      },
      async (page, remaining) => {
        for (let i = 0; i < (still ? 1 : count); i++) {
          signal?.throwIfAborted();
          deadline.throwIfAborted();
          const bytes = Buffer.from(snapshot(project, (1000 * i) / VIDEO_FPS)).toString('base64');
          await page.evaluate(async (data) => {
            const image = document.querySelector('img');
            image.src = `data:image/svg+xml;base64,${data}`;
            await image.decode();
            if (image.naturalWidth !== innerWidth || image.naturalHeight !== innerHeight)
              throw new Error('Unexpected frame dimensions');
          }, bytes);
          const png = await page.screenshot({ type: 'png', timeout: remaining() });
          await encoder.frame(png, still ? count : 1);
        }
      },
    );
    const frames = await encoder.finish();
    check(frames === count, 'Encoder returned an incomplete frame count');
    signal?.throwIfAborted();
    deadline.throwIfAborted();
    // Unlike replacement exports, this opt-in command only creates new files.
    linkSync(staged.target.partial, out);
    return { format, width, height, frames, fps: VIDEO_FPS, still, ffmpeg: ffmpeg.version };
  } finally {
    signal?.removeEventListener('abort', cancel);
    deadline.removeEventListener('abort', cancel);
    children.stop();
    staged.discard();
  }
}
