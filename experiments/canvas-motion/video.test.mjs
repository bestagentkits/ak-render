import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { snapshot } from './layers.mjs';
import { project } from './studio.mjs';
import { renderVideo } from './video.mjs';

const source = readFileSync(new URL('night-flight.json', import.meta.url), 'utf8');
const cli = fileURLToPath(new URL('cli.mjs', import.meta.url));
function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'flight-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name) => join(dir, name);
}

test('CLI freeze matches the native snapshot and existing outputs are never overwritten', async (t) => {
  const path = workspace(t);
  const file = path('project.json');
  const out = path('frame.svg');
  writeFileSync(file, source);
  execFileSync(process.execPath, [cli, 'freeze', file, '1200', out]);
  const model = project(source);
  const bytes = snapshot(model, 1200);
  assert.equal(readFileSync(out, 'utf8'), bytes);
  assert.equal(spawnSync(process.execPath, [cli, 'freeze', file, '0', out]).status, 1);
  assert.equal(readFileSync(out, 'utf8'), bytes);
  const destination = path('flight.webm');
  await assert.rejects(renderVideo(model, destination, AbortSignal.abort()), {
    name: 'AbortError',
  });
  assert.deepEqual(readdirSync(path('.')).sort(), ['frame.svg', 'project.json']);
  writeFileSync(destination, 'prior');
  await assert.rejects(renderVideo(model, destination), /new output file/);
  assert.equal(readFileSync(destination, 'utf8'), 'prior');
  assert.equal(readFileSync(file, 'utf8'), source);
});

for (const [format, policy] of [
  ['mp4', 'full'],
  ['webm', 'reduced'],
]) {
  test(`${format} uses the deck encoder and ${policy} frame policy at 30 fps`, async (t) => {
    const path = workspace(t);
    const doc = project(source);
    doc.durationMs = 200;
    doc.policy = policy;
    const out = path(`movie.${format}`);
    const receipt = await renderVideo(doc, out);
    assert.equal(receipt.frames, 6);
    assert.equal(receipt.still, policy !== 'full');
    const info = execFileSync('ffprobe', [
      '-v',
      'error',
      '-count_frames',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,r_frame_rate,nb_read_frames',
      '-of',
      'json',
      out,
    ]);
    assert.deepEqual(JSON.parse(info).streams, [
      { width: 800, height: 480, r_frame_rate: '30/1', nb_read_frames: '6' },
    ]);
    // Compare a small luminance sample. Lossy compression changes individual
    // pixels even if the encoder receives six copies of one screenshot.
    const size = 100 * 60;
    const pixels = execFileSync('ffmpeg', [
      '-v',
      'error',
      '-i',
      out,
      '-vf',
      'scale=100:60',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
      'pipe:1',
    ]);
    assert.equal(pixels.length, size * 6);
    let changed = 0;
    for (let i = 0; i < size; i++) if (Math.abs(pixels[i] - pixels[5 * size + i]) > 32) changed++;
    assert.equal(changed > 16, policy === 'full');
    assert.deepEqual(readdirSync(path('.')), [`movie.${format}`]);
  });
}
