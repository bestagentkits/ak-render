// No download support. Require the original LICENSE beside each local set.
// Never emit text, names, GUIDs, file paths or third-party .fig bytes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseFigBuffer } from '@open-pencil/fig';
import { applyCommands, parseDesign, serializeDesign } from '../../../dist/design/index.js';
import { openFixture } from './adapter.mjs';
import { visualProbe } from './pixels.mjs';
import sources from './sources.json' with { type: 'json' };

const { values } = parseArgs({
  options: {
    sketch: { type: 'string' },
    openpencil: { type: 'string' },
    png: { type: 'string' },
    'fallback-copy': { type: 'boolean' },
    record: { type: 'boolean' },
  },
});
if (!values.sketch || !values.openpencil || !values['fallback-copy'])
  throw new Error(
    'Pass --sketch DIR --openpencil DIR --fallback-copy. Read exchange/README.md first.',
  );
const folders = { ...values, ak: fileURLToPath(new URL('../results/samples/', import.meta.url)) };
const target = new URL('../results/fig-exchange.json', import.meta.url);
const digest = (data) => createHash('sha256').update(data).digest('hex');
async function checkedFile(folder, name, expected) {
  const bytes = await readFile(join(folder, name));
  assert.equal(digest(bytes), expected, 'Unexpected SHA-256 for ' + name);
  return bytes;
}

// Apply a real command and replay a string from disk format, never mutate
// the imported design object. An unsupported mask stays a locked projection.
function proposedEdit(session, name) {
  const doc = parseDesign(session.design).document;
  const layer =
    session.layers.find((l) => l.editable.includes('text')) ??
    session.layers.find((l) => l.editable.includes('opacity') && l.mapped.length);
  if (!layer) {
    assert.equal(name, 'mask.fig');
    assert.equal(
      applyCommands(doc, [{ type: 'set', id: 'layer1', props: { opacity: 0.375 } }]).ok,
      false,
    );
    return session.design;
  }
  const { id, editable } = layer;
  const node = doc.nodes[id];
  // Isolate glyph changes. Translation or fading could mask missing text (#444).
  const props = editable.includes('text')
    ? { text: node.text.replace('Việt', 'việt') }
    : { opacity: 0.375, ...(editable.includes('x') ? { x: node.x + 1 } : {}) };
  const edited = applyCommands(doc, [{ type: 'set', id, props }], { allowLockChanges: false });
  assert.ok(edited.ok);
  assert.notEqual(edited.changes.length, 0);
  return serializeDesign(edited.document);
}

async function exercise(probe, source, name, sha256) {
  const input = await checkedFile(folders[source], name, sha256);
  const session = await openFixture(input);
  const archive = parseFigBuffer(session.source().buffer);
  // Count archive records, not just visible or SDK-materialized layers.
  const { layers, sourceOnly } = session;
  const indices = [
    ...layers.filter((l) => l.record !== null).map((l) => l.record),
    ...sourceOnly.map((r) => r.index),
  ];
  assert.deepEqual(
    indices.sort((a, b) => a - b),
    archive.nodeChanges.map((_, i) => i),
  );
  const edited = proposedEdit(session, name);
  const plan = session.plan(edited);
  assert.ok(plan.ok, plan.reason);
  if (name === 'text.fig') assert.deepEqual(plan.edits, [{ id: 'layer1', fields: ['text'] }]);
  assert.deepEqual(await plan.write(), { ok: false, reason: 'cancelled' });
  const result = await plan.write('fallback-copy');
  assert.ok(result.ok, result.reason);
  assert.equal(result.design, edited);
  assert.deepEqual(Buffer.from(session.source()), input);
  const pixels = await probe.compare({
    archive,
    session,
    edited,
    reopened: result.design,
    name,
    out: values.png,
  });
  assert.ok(
    pixels.ink.every((count) => count > 0),
    'Blank AK panel in ' + name,
  );
  assert.equal(
    pixels.editPixels > 0,
    plan.edits.length > 0,
    'Invisible or unexpected AK edit in ' + name,
  );
  assert.equal(pixels.reopenPixels, 0, 'Unexpected AK redraw difference in ' + name);
  const row = {
    sample: source + '/' + name,
    kiwiVersion: archive.figKiwiVersion,
    records: archive.nodeChanges.length,
    blobs: archive.blobs.length,
    images: archive.images.length,
    rawInteractions: archive.nodeChanges.flatMap((r) => r.prototypeInteractions ?? []).length,
    lostBeforeImport: session.missingBeforeImport,
    verifiedEdit: plan.edits,
    sourceRetained: true,
    archiveCompared: true,
    akCompared: true,
    pixels,
    sourceOnly: sourceOnly.map((r) => [r.index, r.kind]),
    layers: layers.map((l) => [
      l.id,
      l.record,
      l.kind,
      l.projection,
      l.mapped,
      l.limitations,
      l.editable,
    ]),
  };
  console.log(row.sample, row.layers.length + ' layers', JSON.stringify(row.pixels));
  return row;
}

const version = async (name) => {
  const file = new URL('../node_modules/' + name + '/package.json', import.meta.url);
  return JSON.parse(await readFile(file, 'utf8')).version;
};
for (const [key, source] of Object.entries(sources)) {
  if (source.license) await checkedFile(folders[key], 'LICENSE', source.license);
}
if (values.png) await mkdir(values.png);
const probe = await visualProbe();
try {
  const report = {
    codec: await version('@open-pencil/fig'),
    kiwi: await version('@open-pencil/kiwi'),
    graph: await version('@open-pencil/scene-graph'),
    chromium: probe.version,
    platform: process.platform + '-' + process.arch,
    viewport: [640, 360],
    scale: 1,
    destinationEditing: 'unverified',
    clipboard: 'unverified',
    production: 'closed',
    layerColumns: [
      'akId',
      'recordIndexOrNull',
      'sceneType',
      'akType',
      'projected',
      'limitations',
      'permittedRootEdits',
    ],
    sourceOnlyColumns: ['recordIndex', 'recordType'],
    samples: [],
  };
  for (const [key, source] of Object.entries(sources)) {
    for (const [name, hash] of Object.entries(source.files))
      report.samples.push(await exercise(probe, key, name, hash));
  }
  assert.equal(report.samples.length, 21);
  // Keep the layer tuples on individual lines for review.
  const formatted =
    JSON.stringify(report, null, 2).replace(
      /^( +)"(sourceOnly|layers)": \[\n[\s\S]*?^\1\]/gm,
      (match, indent, key) => {
        const rows = JSON.parse(match.slice(match.indexOf('[')));
        return (
          indent +
          '"' +
          key +
          '": [\n' +
          rows.map((r) => indent + '  ' + JSON.stringify(r)).join(',\n') +
          '\n' +
          indent +
          ']'
        );
      },
    ) + '\n';
  assert.deepEqual(JSON.parse(formatted), report);
  if (values.record) await writeFile(target, formatted);
  else assert.equal(digest(await readFile(target)), digest(formatted), 'Exchange evidence changed');
} finally {
  await probe.close();
}
