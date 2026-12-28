// Root: pnpm exec tsc -p tsconfig.build.json. Here: node --test exchange/adapter.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseFigBuffer } from '@open-pencil/fig';
import { parseDesign } from '../../../dist/design/index.js';
import { openFixture } from './adapter.mjs';
import sources from './sources.json' with { type: 'json' };

const fixture = (name) =>
  readFileSync(new URL('../results/samples/' + name + '.fig', import.meta.url));
const edit = (session, change) => {
  const doc = JSON.parse(session.design);
  change(doc.nodes.layer1, doc);
  return session.plan(JSON.stringify(doc));
};

const checks = {
  text(n) {
    assert.equal(n.text, 'Đường dẫn tiếng Việt ỹ ợ');
    assert.equal(n.runs[0].textStyle.fontWeight, 700);
    assert.equal(n.runs[0].end, 5);
    assert.equal(n.textStyle.color, '#3366ccff');
    assert.equal(n.fills, undefined);
  },
  path(n) {
    assert.equal(n.subpaths[0].points.length, 3);
    assert.ok(n.subpaths[0].points[0].out);
    assert.ok(n.subpaths[0].points[1].in);
  },
  mask(n, _d, s) {
    assert.equal(n.locks.style, true);
    assert.deepEqual(s.layers[0].editable, []);
    assert.ok(s.layers[0].limitations.includes('mask'));
  },
  gradient(n) {
    assert.equal(n.fills[0].kind, 'linear');
    assert.equal(n.fills[0].stops.length, 2);
  },
  variables(n, d) {
    assert.equal(d.tokens[n.fills[0].color.token].value, '#3366ccff');
  },
  variants(n, d) {
    assert.deepEqual(
      n.children.map((id) => d.nodes[id].variant.values[0].value),
      ['On', 'Off'],
    );
  },
  constraints(n) {
    assert.deepEqual(n.constraints, { horizontal: 'left-right', vertical: 'center' });
  },
  autoLayout(n) {
    assert.equal(n.layout.mode, 'row');
    assert.equal(n.layout.wrap, true);
    assert.equal(n.layoutItem.minWidth, 40);
  },
  effects(n) {
    assert.equal(n.shadows[0].blur, 8);
    assert.equal(n.opacity, 0.5);
  },
  prototype(_n, d, s) {
    assert.deepEqual(s.missingBeforeImport, ['reactions']);
    assert.ok(s.plan(s.design).risks.some((warning) => warning.includes('reactions')));
    assert.equal(d.nodes.layer2.links, undefined);
  },
};

for (const file of Object.keys(sources.ak.files)) {
  const name = file.slice(0, -4);
  test(
    name + ' projects through the AK parser and preserves the archive on re-encode',
    async () => {
      const input = fixture(name);
      const session = await openFixture(input);
      const parsed = parseDesign(session.design);
      assert.ok(parsed.ok);
      checks[name](parsed.document.nodes.layer1, parsed.document, session);
      const plan = session.plan(session.design);
      assert.ok(plan.ok);
      assert.equal((await plan.write()).reason, 'cancelled');
      const result = await plan.write('fallback-copy');
      assert.ok(result.ok, result.reason);
      assert.equal(result.design, session.design);
      assert.deepEqual(parseFigBuffer(result.copy.buffer), parseFigBuffer(session.source().buffer));
      assert.deepEqual(Buffer.from(session.source()), input);
    },
  );
}

test('reject unknown bytes, including a one-byte change, before codec import', async () => {
  const changed = fixture('path');
  changed[changed.length - 1] ^= 1;
  await assert.rejects(openFixture(changed), /Unverified/);
  await assert.rejects(openFixture(new Uint8Array(130 * 1024)), /pinned fixture/);
});

test('the plan is bound to a validated revision and never exposes mutable source bytes', async () => {
  const input = fixture('text');
  const session = await openFixture(input);
  input.fill(0);
  session.source().fill(0);
  const plan = edit(session, (n) => {
    n.text = n.text.replace('Việt', 'việt');
    n.x += 4;
    n.y -= 1;
    n.opacity = 0.75;
  });
  assert.ok(plan.ok);
  plan.edits.length = 0;
  assert.equal((await plan.write(true)).reason, 'cancelled');
  const result = await plan.write('fallback-copy');
  assert.ok(result.ok, result.reason);
  const before = parseFigBuffer(session.source().buffer);
  const after = parseFigBuffer(result.copy.buffer);
  const text = before.nodeChanges.find((n) => n.type === 'TEXT');
  text.opacity = 0.75;
  text.transform.m02 += 4;
  text.transform.m12 -= 1;
  text.textData.characters = text.textData.characters.replace('Việt', 'việt');
  assert.deepEqual(after, before);
  result.copy.fill(0);
  assert.deepEqual(Buffer.from(session.source()), fixture('text'));
});

test('refuse an unsupported change even alongside an otherwise valid edit', async () => {
  const session = await openFixture(fixture('text'));
  assert.equal(session.plan('{"id":"a","id":"b"}').reason, 'invalid-design');
  assert.equal(
    edit(session, (n) => {
      n.opacity = 0.25;
      n.width += 1;
    }).reason,
    'unsupported-edit',
  );
  assert.equal(
    edit(session, (n) => {
      n.text += 'x';
    }).reason,
    'text-ranges',
  );
  // Same UTF-16 length, one fewer grapheme as the mark joins its neighbour.
  assert.equal(
    edit(session, (n) => {
      n.text = n.text.replace('ư', '\u0301');
    }).reason,
    'text-ranges',
  );
  assert.equal(
    edit(session, (n) => {
      n.opacity = 0.123456789;
    }).reason,
    'not-exact-float32',
  );
  assert.equal(
    edit(session, (_n, d) => {
      d.nodes.page1.name = 'Edited';
    }).reason,
    'unsupported-edit',
  );
  assert.equal(
    session.plan((await openFixture(fixture('path'))).design).reason,
    'unsupported-edit',
  );
});

test('a modified manifest, removed locks or reparenting cannot make a mask editable', async () => {
  const session = await openFixture(fixture('mask'));
  session.layers[0].editable.push('opacity');
  assert.equal(
    edit(session, (n) => {
      delete n.locks;
      n.opacity = 0.25;
    }).reason,
    'unsupported-edit',
  );
  assert.equal(
    edit(session, (n, d) => {
      d.children.push(n.id);
      d.nodes.page1.children = [];
    }).reason,
    'unsupported-edit',
  );
  assert.deepEqual(Buffer.from(session.source()), fixture('mask'));
});

test('the original SDK writer loses the prototype before our adapter can read it', async () => {
  const { samples } = await import('../fig-samples.mjs');
  const { SceneGraph } = await import('@open-pencil/scene-graph');
  const { IORegistry, BUILTIN_IO_FORMATS } = await import('@open-pencil/core/io');
  const graph = new SceneGraph();
  const node = samples.prototype(graph, graph.getPages()[0].id);
  assert.equal(node.reactions[0].actions[0].navigation, 'NAVIGATE');
  const io = new IORegistry(BUILTIN_IO_FORMATS);
  const saved = await io.writeDocument('fig', graph, {});
  const data = Uint8Array.from(saved instanceof Uint8Array ? saved : saved.data);
  const raw = parseFigBuffer(data.buffer);
  assert.equal(raw.nodeChanges.flatMap((n) => n.prototypeInteractions ?? []).length, 0);
  const reread = await io.readDocument({ name: 'prototype.fig', data });
  const back = [...reread.graph.getAllNodes()].find((n) => n.name === node.name);
  assert.ok(back);
  assert.equal(back.reactions?.length ?? 0, 0);
});
