/** The video and its optional WebVTT file are one export. */
import { constants, copyFileSync, lstatSync, renameSync, rmSync } from 'node:fs';
import type { DeckDocument } from '../deck/types.js';
import type { CaptionSettings } from '../deck/video/narration-schema.js';
import { isPipeOrDevice, type StagedOutput, stageOutput } from '../write-whole.js';
import { ExportError } from './export-errors.js';

/** `talk.mp4` to `talk.vtt`. */
export const captionPath = (out: string): string => `${out.replace(/\.(mp4|webm)$/iu, '')}.vtt`;

export function videoSidecar(
  out: string,
  deck: DeckDocument,
  captions?: CaptionSettings['mode'],
): string | undefined {
  if ((captions ?? deck.captions?.mode ?? 'sidecar') !== 'sidecar') return undefined;
  const any = deck.slides.some((s) => !s.hidden && (s.narration?.captions?.length ?? 0) > 0);
  return any ? captionPath(out) : undefined;
}

function fileAt(path: string) {
  // Never follow a link at either destination, even one whose target will
  // only exist once the other file has been committed.
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  if ((file !== undefined && !file.isFile()) || isPipeOrDevice(path)) {
    throw new ExportError(
      'write-failed',
      `choose a regular file for ${path}, not a link, directory, pipe or device`,
    );
  }
  return file;
}

function asWriteFailure(error: unknown): ExportError {
  return error instanceof ExportError
    ? error
    : new ExportError('write-failed', error instanceof Error ? error.message : String(error));
}

/** Check both files before encoding, and refuse to replace a concurrent edit. */
export function stageVideoFiles(out: string, vtt?: string) {
  const staged: StagedOutput[] = [];
  const discard = () => {
    for (const file of staged) file.discard();
  };
  try {
    const video = fileAt(out);
    const caption = vtt === undefined ? undefined : fileAt(vtt);
    if (
      out === vtt ||
      (video && caption && video.dev === caption.dev && video.ino === caption.ino)
    ) {
      throw new ExportError('usage', 'the video and its captions need different output files');
    }
    const stage = (path: string) => {
      const file = stageOutput(path, '.partial');
      staged.push(file);
      return file;
    };
    const target = stage(out);
    const sidecar = vtt === undefined ? undefined : stage(vtt);
    const unchanged = (path: string, before: typeof video) => {
      const now = fileAt(path);
      if (
        now?.ino !== before?.ino ||
        now?.dev !== before?.dev ||
        now?.ctimeNs !== before?.ctimeNs
      ) {
        throw new ExportError(
          'write-failed',
          `${path} changed during export; choose another output`,
        );
      }
    };
    return {
      target,
      sidecar,
      discard,
      commit(): number {
        try {
          unchanged(out, video);
          if (sidecar === undefined || vtt === undefined) return target.commit();
          unchanged(vtt, caption);
          // Keep the old captions until the video rename succeeds. Only the
          // sidecar needs a backup, never the potentially very large video.
          const backup = `${sidecar.partial}.previous`;
          if (caption) copyFileSync(vtt, backup, constants.COPYFILE_EXCL);
          let restore = false;
          try {
            sidecar.commit();
            restore = true;
            const bytes = target.commit();
            restore = false;
            return bytes;
          } finally {
            if (restore) {
              if (caption) renameSync(backup, vtt);
              else rmSync(vtt);
            } else if (caption) rmSync(backup);
          }
        } catch (error) {
          throw asWriteFailure(error);
        }
      },
    };
  } catch (error) {
    discard();
    throw asWriteFailure(error);
  }
}
