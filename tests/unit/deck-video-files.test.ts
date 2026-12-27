import { spawnSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stageVideoFiles } from '../../src/export/video-files.js';

describe('video and captions are written together', () => {
  let dir: string;
  let video: string;
  let vtt: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ak-video-files-'));
    video = join(dir, 'talk.webm');
    vtt = join(dir, 'talk.vtt');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses a directory for captions without replacing an earlier video', () => {
    writeFileSync(video, 'previous');
    mkdirSync(vtt);
    expect(() => stageVideoFiles(video, vtt)).toThrow('regular file');
    expect(readFileSync(video, 'utf8')).toBe('previous');
    expect(readdirSync(dir).sort()).toEqual(['talk.vtt', 'talk.webm']);
  });

  it('rejects the same existing file under two names', () => {
    writeFileSync(video, 'previous');
    linkSync(video, vtt);
    expect(() => stageVideoFiles(video, vtt)).toThrow('different output files');
    expect(readFileSync(video, 'utf8')).toBe('previous');
  });

  it.skipIf(process.platform === 'win32')('refuses a dangling link to the other output', () => {
    symlinkSync('talk.webm', vtt);
    expect(() => stageVideoFiles(video, vtt)).toThrow('regular file');
    expect(existsSync(video)).toBe(false);
    expect(readdirSync(dir)).toEqual(['talk.vtt']);
  });

  it.skipIf(process.platform === 'win32')('rejects a pipe without waiting for a reader', () => {
    expect(spawnSync('mkfifo', [vtt]).status).toBe(0);
    expect(() => stageVideoFiles(video, vtt)).toThrow('regular file');
    expect(existsSync(video)).toBe(false);
  });

  it.each([true, false])('rolls captions back if the video commit fails (existing: %s)', (old) => {
    writeFileSync(video, 'previous video');
    if (old) writeFileSync(vtt, 'previous captions');
    const files = stageVideoFiles(video, vtt);
    try {
      if (!files.sidecar) throw new Error('captions were not staged');
      writeFileSync(files.sidecar.partial, 'new captions');
      rmSync(files.target.partial);
      expect(() => files.commit()).toThrow(/ENOENT/u);
    } finally {
      files.discard();
    }
    expect(readFileSync(video, 'utf8')).toBe('previous video');
    if (old) expect(readFileSync(vtt, 'utf8')).toBe('previous captions');
    else expect(existsSync(vtt)).toBe(false);
    expect(readdirSync(dir).filter((name) => name.startsWith('.ak-render'))).toEqual([]);
  });

  it('leaves concurrent edits intact', () => {
    writeFileSync(video, 'previous video');
    const files = stageVideoFiles(video, vtt);
    try {
      writeFileSync(vtt, 'another export');
      expect(() => files.commit()).toThrow('changed during export');
    } finally {
      files.discard();
    }
    expect(readFileSync(video, 'utf8')).toBe('previous video');
    expect(readFileSync(vtt, 'utf8')).toBe('another export');
  });

  it('replaces both outputs and removes the backup after success', () => {
    writeFileSync(video, 'previous video');
    writeFileSync(vtt, 'previous captions');
    const files = stageVideoFiles(video, vtt);
    try {
      if (!files.sidecar) throw new Error('captions were not staged');
      writeFileSync(files.target.partial, 'new');
      writeFileSync(files.sidecar.partial, 'new captions');
      expect(files.commit()).toBe(3);
    } finally {
      files.discard();
    }
    expect(readFileSync(video, 'utf8')).toBe('new');
    expect(readFileSync(vtt, 'utf8')).toBe('new captions');
    expect(readdirSync(dir).sort()).toEqual(['talk.vtt', 'talk.webm']);
  });
});
