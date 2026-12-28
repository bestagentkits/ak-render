// An opt-in Motion Studio workspace. Only these local modules can run.
// The project file supplies data, never scripts, module paths or markup.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual as equal } from 'node:util';
import { buildSync } from 'esbuild';
import { LIGHTING, MATERIALS, SHAPES, TONES } from '../../dist/blocks/three/scene-ir.js';
import { effectiveLocks } from '../../dist/design/commands/locks.js';
import { startMotionStudio } from '../../dist/motion/studio/studio-server.js';
import { compile } from '../../dist/render/render.js';
import { check, keys, snapshot, validateMotion } from './layers.mjs';

const local = (name) => new URL(name, import.meta.url);
const text = (name) => readFileSync(local(name), 'utf8');
const editable = ['material', 'tone', 'position', 'rotation', 'size', 'shape'];
const fixed = (object) =>
  Object.fromEntries(Object.entries(object).filter(([key]) => !editable.includes(key)));

export function project(source) {
  check(Buffer.byteLength(source) <= 512 * 1024, 'Project exceeds 512 KiB');
  const doc = JSON.parse(source);
  keys(doc, [
    'version',
    'title',
    'durationMs',
    'policy',
    'design',
    'frame',
    'tracks',
    'scene',
    'sceneLocks',
  ]);
  check(
    doc.version === 1 &&
      typeof doc.title === 'string' &&
      doc.title.length > 0 &&
      doc.title.length <= 80,
    'Expected a version 1 project with title',
  );
  validateMotion(doc);
  if (doc.scene !== undefined) {
    const { scene } = doc;
    keys(scene, ['id', 'type', 'summary', 'lighting', 'camera', 'objects']);
    check(
      scene.type === 'scene-3d' &&
        typeof scene.id === 'string' &&
        Array.isArray(scene.objects) &&
        scene.objects.length > 0 &&
        scene.objects.length <= 64,
      'Expected a scene with 1–64 primitives',
    );
    keys(scene.camera, ['position', 'target']);
    for (const v of [scene.camera.position, scene.camera.target])
      check(
        Array.isArray(v) && v.length === 3 && v.every(Number.isFinite),
        'Enter camera position and target',
      );
    check(!equal(scene.camera.position, scene.camera.target), 'The camera needs a direction');
    const ids = new Set([scene.id]);
    for (const object of scene.objects) {
      keys(object, ['id', 'label', 'scale', ...editable]);
      check(
        typeof object.id === 'string' && !ids.has(object.id) && object.shape !== 'group',
        'Use distinct IDs and non-group shapes',
      );
      ids.add(object.id);
    }
    check(
      Array.isArray(doc.sceneLocks) && doc.sceneLocks.every((id) => ids.has(id)),
      'Unknown scene lock',
    );
  } else check(doc.sceneLocks === undefined, 'Scene locks need a scene');
  return doc;
}

function checkEdits(doc, mode, changes) {
  if (mode === 'motion') {
    check(Array.isArray(changes), 'Expected a track list');
    const before = new Map(doc.tracks.map((track) => [track.layer, track]));
    const after = new Map(changes.map((track) => [track.layer, track]));
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (!equal(before.get(id), after.get(id)))
        check(!effectiveLocks(doc.design, id).includes('motion'), `Motion is locked on ${id}`);
    }
    doc.tracks = changes;
  } else {
    const { scene, sceneLocks } = doc;
    check(
      scene &&
        changes.id === scene.id &&
        changes.type === scene.type &&
        changes.summary === scene.summary &&
        changes.objects?.length === scene.objects.length,
      'Scene identity changed',
    );
    if (!equal(scene, changes)) check(!sceneLocks.includes(scene.id), 'Scene is locked');
    scene.objects.forEach((object, i) => {
      const next = changes.objects[i];
      check(equal(fixed(object), fixed(next)), 'Object identity changed');
      if (!equal(object, next))
        check(!sceneLocks.includes(object.id), `Object is locked on ${object.id}`);
    });
    doc.scene = changes;
  }
}

export function propose(source, body) {
  keys(body, ['mode', 'changes', 'hash']);
  check(['motion', 'scene'].includes(body.mode), 'Select Motion or 3D');
  const current = project(source);
  const changed = body.changes !== undefined;
  if (changed) checkEdits(current, body.mode, body.changes);
  const next = changed ? `${JSON.stringify(current, null, 2)}\n` : source;
  const { title, design, frame, durationMs, policy, tracks, scene, sceneLocks } = project(next);
  if (body.mode === 'motion') {
    const state = { title, design, frame, durationMs, policy, tracks };
    snapshot(state, 0);
    snapshot(state, durationMs);
    return { state, text: next };
  }
  check(scene, 'This project has no 3D scene');
  const spec = {
    version: 1,
    meta: { title },
    theme: { tokens: { 'motion-policy': policy } },
    blocks: [scene],
  };
  const preview = compile(spec, { themeToggle: false }).html;
  return {
    state: {
      scene,
      sceneLocks,
      lighting: LIGHTING,
      materials: MATERIALS,
      tones: TONES,
      shapes: SHAPES.filter((s) => s !== 'group'),
    },
    text: next,
    preview,
  };
}

function motionBundle() {
  const built = buildSync({
    entryPoints: [fileURLToPath(local('motion-client.mjs'))],
    bundle: true,
    write: false,
    minify: true,
    platform: 'browser',
    format: 'esm',
    metafile: true,
  });
  for (const file of Object.keys(built.metafile.inputs))
    check(
      !file.includes('/blocks/three/') && !file.includes('/editor/'),
      'Unexpected editor or 3D runtime in the scrubber',
    );
  return built.outputFiles[0].text;
}

export function studio(file) {
  const html = text('studio.html');
  let bundle;
  return startMotionStudio({
    file,
    canvas: {
      shell(source) {
        const data = project(source);
        const poster = Buffer.from(snapshot(data, 0)).toString('base64');
        return html
          .replace('POSTER_BYTES', poster)
          .replace('SCENE_OPTION', data.scene ? '' : 'disabled')
          .replace('PROJECT_TITLE', () =>
            data.title.replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
          );
      },
      css: text('studio.css'),
      modules: new Map([
        ['studio.js', () => text('shell.mjs')],
        ['motion.js', () => (bundle ??= motionBundle())],
        ['scene.js', () => text('scene-client.mjs')],
      ]),
      propose,
    },
  });
}
