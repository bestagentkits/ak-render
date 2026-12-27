import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { mapped } from '../../dist/canvas/render/painted.js';
import { VIDEO_FPS } from '../../dist/deck/video/schedule.js';
import { compile } from '../../dist/render/render.js';
import { freeze, snapshot, validateMotion } from './layers.mjs';
import { project, propose } from './studio.mjs';

const source = readFileSync(new URL('night-flight.json', import.meta.url), 'utf8');
const pristine = JSON.parse(source);
function edit(fn) {
  const doc = structuredClone(pristine);
  fn(doc);
  return JSON.stringify(doc);
}
const hash = (text) => createHash('sha256').update(text).digest('hex');

test('seek out of order, replay a cubic path and morph without changing native layers', () => {
  const doc = project(source);
  const capture = snapshot(doc, 1200);
  for (const [ms, x, y, heading, wing] of [
    [0, 453, 127, -14, 0],
    [2400, 676, 103, -12, 0],
    [600, 498.252, 68.335, 3, 35],
    [1200, 563.289, 34.121, 10, 0],
    [300, 473.335, 95.882, -5.5, 17.5],
  ]) {
    const frame = freeze(doc, ms);
    const { swift } = frame.nodes;
    assert.deepEqual(Object.keys(frame.nodes), Object.keys(doc.design.nodes));
    assert.equal(swift.id, 'swift');
    assert.ok(Math.abs(swift.x - x) < 0.002, swift.x.toString());
    assert.ok(Math.abs(swift.y - y) < 0.002, swift.y.toString());
    assert.equal(swift.rotation, heading);
    assert.equal(swift.subpaths[0].points[0].y, wing);
    assert.equal(frame.nodes.sun.y, doc.design.nodes.sun.y + 15 - (46 * ms) / doc.durationMs);
  }
  assert.equal(hash(snapshot(doc, 1200)), hash(capture));
  assert.notEqual(hash(snapshot(doc, 1201)), hash(capture));
  assert.doesNotMatch(capture, /<script|data-ak-|sceneLocks|keyframes|beacon/);
  assert.deepEqual(doc, pristine);
  assert.throws(() => snapshot(doc, -1), /number/);
  assert.throws(() => snapshot(doc, 2401), /number/);
  assert.equal(freeze({ ...doc, tracks: [] }, 0), doc.design);
});

test('the swift clears the lettering at every video frame and the final seek', () => {
  const doc = project(source);
  const count = (doc.durationMs * VIDEO_FPS) / 1000;
  assert.equal(count, 72);
  for (let i = 0; i <= count; i++) {
    const ms = (i * 1000) / VIDEO_FPS;
    const { layers, width, height } = prepareFrame(freeze(doc, ms), doc.frame, 'svg');
    const bird = layers.get('swift').item.shown.bounds;
    assert.ok(bird.x + bird.width <= width && bird.y >= 0 && bird.y + bird.height <= height);
    // Use the transformed heading ink and the entire rotated layer box,
    // including the wings in either morph state. Text boxes have extra width.
    const title = layers.get('title').item;
    const { top, bottom } = title.text.ink;
    const right = title.text.lines
      .flatMap((line) => line.fragments)
      .map((fragment) => {
        const rect = mapped(title.shown.matrix, {
          x: fragment.x,
          y: top,
          width: fragment.width,
          height: bottom - top,
        });
        return rect.x + rect.width;
      });
    assert.ok(
      right.length && bird.x - Math.max(...right) >= 20,
      `swift too close to heading at ${ms} ms`,
    );
  }
});

test('invalid or ambiguous timelines are refused before the first frame', () => {
  for (const [change, pattern] of [
    [
      (p) => {
        p.tracks[0].layer = 'missing';
      },
      /one track/,
    ],
    [
      (p) => {
        p.tracks.push(p.tracks[0]);
      },
      /one track/,
    ],
    [
      (p) => {
        p.tracks[0].layer = ['swift'];
      },
      /stable layer/,
    ],
    [(p) => p.tracks[0].morph[0].points.pop(), /topology/],
    [
      (p) => {
        p.tracks[0].morph[0].points[0].in = { x: 0, y: 0 };
      },
      /handles/,
    ],
    [
      (p) => {
        p.tracks[0].path[1].c1.x = -5000;
      },
      /number/,
    ],
    [
      (p) => {
        p.tracks[0].keyframes[1].offset = 0.333;
      },
      /whole milliseconds/,
    ],
    [
      (p) => {
        p.tracks[0].keyframes[2].offset = 0.25;
      },
      /increase/,
    ],
    [
      (p) => {
        p.tracks[0].keyframes[1].opacity = null;
      },
      /numeric/,
    ],
    [
      (p) => {
        p.tracks[0].keyframes[1].opacity = 2;
      },
      /number/,
    ],
    [
      (p) => {
        p.tracks[0].keyframes[1].rotation = 361;
      },
      /number/,
    ],
    [
      (p) => {
        p.durationMs = 10001;
      },
      /number/,
    ],
    [
      (p) => {
        p.design.nodes.canvas.width = 199;
      },
      /even dimensions/,
    ],
    [
      (p) => {
        p.design.nodes.canvas.locks = { geometry: true };
      },
      /Geometry is locked/,
    ],
    [
      (p) => {
        p.design.nodes.halo.locks = { style: true };
      },
      /Style is locked/,
    ],
    [
      (p) => {
        p.design.nodes.swift.locks = { content: true };
      },
      /Path is locked/,
    ],
    [
      (p) => {
        p.design.nodes.canvas.children = [];
        p.design.nodes = { canvas: p.design.nodes.canvas };
        p.tracks = [];
      },
      /editable layer/,
    ],
  ])
    assert.throws(() => project(edit(change)), pattern);
  assert.throws(() => project(source + ' '.repeat(512 * 1024)), /512 KiB/);
});

test('a motion lock preserves playback and protects new, changed or deleted tracks', () => {
  const locked = edit((p) => {
    p.design.nodes.canvas.locks = { motion: true };
  });
  const open = propose(locked, { mode: 'motion' });
  assert.equal(open.text, locked);
  assert.equal(hash(snapshot(open.state, 600)), hash(snapshot(pristine, 600)));
  for (const mutate of [
    (tracks) => tracks.pop(),
    (tracks) => {
      tracks[0].keyframes[1].x = 5;
    },
    (tracks) => tracks.push({ layer: 'sky', keyframes: [{ offset: 0 }, { offset: 1, x: 8 }] }),
  ]) {
    const changes = structuredClone(pristine.tracks);
    mutate(changes);
    assert.throws(() => propose(locked, { mode: 'motion', changes }), /Motion is locked/);
  }
  const changes = structuredClone(pristine.tracks);
  changes[0].keyframes[1].rotation = 18;
  const proposal = propose(source, { mode: 'motion', changes });
  validateMotion(proposal.state);
  assert.deepEqual(project(proposal.text), { ...pristine, tracks: changes });
  assert.throws(() => propose(source, { mode: 'motion', changes, design: {} }), /Unknown field/);
});

test('only typed geometry, camera and materials can change in the scene', () => {
  const scene = structuredClone(pristine.scene);
  scene.camera.position[0] = 5;
  scene.objects[0].material = 'wireframe';
  const { preview, text, state } = propose(source, { mode: 'scene', changes: scene });
  assert.match(preview, /ak-3d-stage/);
  assert.match(preview, /West satellite/);
  assert.deepEqual(state.scene, scene);
  assert.deepEqual(project(text), { ...pristine, scene });
  for (const [change, pattern] of [
    [
      (s) => {
        s.objects[0].id = 'different';
      },
      /identity/,
    ],
    [(s) => s.objects.reverse(), /identity/],
    [
      (s) => {
        s.objects.at(-1).size = 9;
      },
      /Object is locked/,
    ],
    [
      (s) => {
        s.objects[0].material = 'unsafe';
      },
      /not one of/,
    ],
    [
      (s) => {
        s.objects[0].size = 0;
      },
      /0.01/,
    ],
    [
      (s) => {
        s.camera.target = s.camera.position;
      },
      /direction/,
    ],
    [
      (s) => {
        s.shader = 'blocked';
      },
      /Unknown field/,
    ],
    [
      (s) => {
        s.camera.script = 'blocked';
      },
      /Unknown field/,
    ],
  ]) {
    const changes = structuredClone(scene);
    change(changes);
    assert.throws(() => propose(source, { mode: 'scene', changes }), pattern);
  }
  const locked = edit((p) => p.sceneLocks.push('beacon'));
  assert.throws(() => propose(locked, { mode: 'scene', changes: scene }), /Scene is locked/);
  const without = edit((p) => {
    delete p.scene;
    delete p.sceneLocks;
  });
  assert.throws(() => propose(without, { mode: 'scene' }), /no 3D scene/);
  assert.deepEqual(propose(without, { mode: 'motion' }).state.tracks, pristine.tracks);
});

test('ordinary render output is byte-identical to the 32 pre-SDK Canvas baselines', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const { samples } = JSON.parse(read('docs/artifacts/canvas-pages.json'));
  assert.equal(samples.length, 32);
  for (const { file, source: original, before, bytes } of samples) {
    const yaml = read(`fixtures/pages/${file}`);
    assert.equal(hash(yaml), original, file);
    const { html } = compile(yaml);
    assert.equal(hash(html), before, file);
    assert.equal(Buffer.byteLength(html), bytes, file);
    assert.equal(hash(compile(yaml, { editable: false }).html), before, file);
    assert.doesNotMatch(
      html,
      /Motion inspector|canvas-motion|Insert at playhead|scene-client\.mjs/,
    );
  }
});
