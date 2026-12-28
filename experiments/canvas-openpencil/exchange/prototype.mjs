// #272. An additional opt-in check for three pinned Sketch fixtures. No
// downloads, clipboard, source writes or third-party content in the report.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseFigBuffer } from '@open-pencil/fig';
import { applyCommands, parseDesign, serializeDesign } from '../../../dist/design/index.js';
import { openFixture } from './adapter.mjs';
import sources from './sources.json' with { type: 'json' };

const { values } = parseArgs({
  options: { sketch: { type: 'string' }, 'fallback-copy': { type: 'boolean' } },
});
if (!values.sketch || !values['fallback-copy'])
  throw new Error('Pass --sketch DIR --fallback-copy. Read exchange/README.md first.');

async function checked(name, digest) {
  const bytes = await readFile(join(values.sketch, name));
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    digest,
    'Unexpected SHA-256 for ' + name,
  );
  return bytes;
}

const baseline = {
  'prototyping.fig': [19, 1, 14, 0, 1, 3],
  'prototyping_components.fig': [2, 0, 2, 2, 0, 0],
  'prototyping_swaps_and_instances.fig': [4, 0, 3, 2, 1, 0],
};
const report = [];
await checked('LICENSE', sources.sketch.license);
for (const [name, expected] of Object.entries(baseline)) {
  const bytes = await checked(name, sources.sketch.files[name]);
  const session = await openFixture(bytes, { prototype: true });
  const archive = parseFigBuffer(session.source().buffer);
  const document = parseDesign(session.design).document;
  const raw = session.layers.filter(
    (l) => archive.nodeChanges[l.record]?.prototypeInteractions?.length,
  );
  const reactions = archive.nodeChanges.flatMap((r) => r.prototypeInteractions ?? []);
  assert.equal(reactions.length, raw.length);
  const projected = Object.values(document.nodes).flatMap((n) => n.links ?? []);
  const counts = {
    total: reactions.length,
    navigate: projected.filter((l) => !l.action).length,
    overlay: projected.filter((l) => l.action === 'overlay').length,
    dissolve: projected.filter((l) => l.transition === 'dissolve').length,
    swapSourceOnly: reactions.filter((e) => e.actions[0].navigationType === 'SWAP').length,
    closeSourceOnly: reactions.filter((e) => e.actions[0].connectionType === 'CLOSE').length,
  };
  assert.deepEqual(Object.values(counts), expected);
  for (const layer of raw) {
    const [edge] = archive.nodeChanges[layer.record].prototypeInteractions;
    const action = edge.actions[0];
    const link = document.nodes[layer.id].links?.[0];
    const limitations = layer.limitations;
    assert.ok(limitations.includes('prototype-behaviour'));
    if (!link) {
      assert.ok(limitations.includes('interaction-source-only'));
      assert.ok(action.navigationType === 'SWAP' || action.connectionType === 'CLOSE');
      continue;
    }
    assert.equal(link.on, 'click');
    assert.equal(edge.event.interactionType, 'ON_CLICK');
    const target = session.layers.find((l) => l.id === link.to);
    assert.deepEqual(action.transitionNodeID, archive.nodeChanges[target.record].guid);
    assert.ok(limitations.includes('grouped-page-target'));
    assert.equal(limitations.includes('not-a-screen'), target.projection !== 'frame');
    assert.equal(link.action === 'overlay', action.navigationType === 'OVERLAY');
    assert.equal(link.transition === 'dissolve', action.transitionType === 'DISSOLVE');
    if (link.action) assert.ok(limitations.includes('overlay-position-and-dismissal'));
    if (link.transition) assert.ok(limitations.includes('transition-timing'));
  }

  // A real command against the validated native design. Independently
  // construct the only permitted delta in the original decoded .fig archive.
  const redirects = [];
  const ops = [];
  if (name === 'prototyping.fig') {
    const target = 'layer46';
    const destination = archive.nodeChanges[36];
    assert.equal(destination.type, 'FRAME');
    for (const [id, index] of [
      ['layer29', 49],
      ['layer43', 61],
    ]) {
      const layer = session.layers.find((l) => l.id === id);
      assert.equal(layer.record, index);
      assert.ok(layer.redirectTo.includes(target));
      const [link] = document.nodes[id].links;
      const action = archive.nodeChanges[index].prototypeInteractions[0].actions[0];
      assert.notDeepEqual(action.transitionNodeID, destination.guid);
      action.transitionNodeID = destination.guid;
      const bad = structuredClone(document);
      for (const patch of [
        { to: 'layer29' },
        { transition: 'slide-left' },
        { action: 'back' },
        { on: 'hover' },
      ]) {
        bad.nodes[id].links = [{ ...link, ...patch }];
        assert.deepEqual(session.plan(serializeDesign(bad)), {
          ok: false,
          reason: 'unsupported-edit',
        });
      }
      ops.push({ type: 'set', id, props: { links: [{ ...link, to: target }] } });
      redirects.push({ id, index, target, action: action.navigationType });
    }
  }
  const edited = applyCommands(document, ops, { allowLockChanges: false });
  assert.ok(edited.ok);
  const design = serializeDesign(edited.document);
  const plan = session.plan(design);
  assert.ok(plan.ok);
  assert.ok(plan.risks.some((r) => r.includes('Grouped pages')));
  assert.deepEqual(await plan.write(), { ok: false, reason: 'cancelled' });
  assert.deepEqual(await plan.write('overwrite'), { ok: false, reason: 'cancelled' });
  const result = await plan.write('fallback-copy');
  assert.ok(result.ok, result.reason);
  assert.deepEqual(parseFigBuffer(result.copy.buffer), archive);
  assert.equal(result.design, design);
  assert.deepEqual(Buffer.from(session.source()), bytes);
  report.push({ name, ...counts, redirects, copyVerified: true });
}
console.log(JSON.stringify({ report, figmaPlayback: 'unverified' }, null, 2));
