import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { editor, panel } from './build.mjs';
import { connector, lines, links } from './drawing.mjs';
import { apply, graphOf, parse, session, validate } from './graph.mjs';
import { published } from './handoff.mjs';
import { arrange } from './layout.mjs';

const sample = (name) =>
  parse(readFileSync(new URL(`examples/${name}.json`, import.meta.url), 'utf8'));

for (const fixture of ['weather', 'tide', 'mind']) {
  test(`${fixture} retains all relationships, IDs and groups after drag, layout and offline export`, () => {
    const doc = sample(fixture);
    const graph = graphOf(doc);
    const state = session(doc);
    state.commit({ action: 'move', id: doc.nodes[0].id, x: 200, y: 90 }, 0);
    const moved = state.doc;
    assert.throws(() => state.commit({ action: 'dag', enabled: true }, 0), /revision/);
    for (const direction of ['LR', 'TB']) {
      const positions = arrange(moved, direction);
      assert.deepEqual(positions, arrange(moved, direction));
      state.commit({ action: 'arrange', positions }, state.revision);
      assert.deepEqual(graphOf(state.doc), graph);
      assert.deepEqual(state.doc.edges, doc.edges);
      const html = published(state.doc);
      assert.equal(html, published(state.doc));
      assert.doesNotMatch(html, /<script|layout-worker|locked|Save copy/);
      for (const e of doc.edges)
        assert.ok(html.includes(`data-edge-id="${e.id}" data-from="${e.from}" data-to="${e.to}"`));
      const privateFile = editor(state.doc);
      assert.deepEqual(
        parse(privateFile.match(/id="source" type="application\/json">([^<]+)/)[1]),
        state.doc,
      );
      assert.equal(privateFile, editor(state.doc));
      state.undo();
      assert.deepEqual(state.doc, moved);
      state.redo();
      assert.deepEqual(state.doc.edges, doc.edges);
      state.undo();
    }
    state.undo();
    assert.deepEqual(state.doc, doc);
    const page = panel(doc);
    assert.ok(page.includes('data-ak-diagram-contract="2"'));
    for (const [i, e] of graph.edges.entries()) {
      assert.ok(page.includes(`data-ak-edge="${i}" data-ak-from="${e.from}" data-ak-to="${e.to}"`));
    }
  });
}

test('cycles, reciprocal connectors, parallel links and loops survive general layout. DAG rejects them atomically', () => {
  const doc = sample('tide');
  const state = session(doc);
  assert.throws(() => state.commit({ action: 'dag', enabled: true }, 0), /Cycle/);
  assert.deepEqual(state.doc, doc);
  for (const [id, from, to] of [
    ['back', 'sketch', 'visit'],
    ['again2', 'visit', 'sketch'],
    ['loop', 'visit', 'visit'],
  ]) {
    state.commit({ action: 'connect', id, from, to, label: 'A' }, state.revision);
  }
  const routes = links(state.doc).map((link) => connector(link, false));
  assert.equal(new Set(routes).size, routes.length);
  const positions = arrange(state.doc);
  const arranged = apply(state.doc, { action: 'arrange', positions });
  assert.deepEqual(arranged.edges, state.doc.edges);
  assert.throws(
    () =>
      apply(sample('weather'), {
        action: 'connect',
        id: 'loop',
        from: 'alert',
        to: 'waves',
        label: '',
      }),
    /Cycle/,
  );
  const dag = apply(doc, { action: 'remove', id: 'f' });
  assert.equal(apply(dag, { action: 'dag', enabled: true }).dag, true);
  assert.throws(() => apply(doc, { action: 'remove', id: 'sketch' }), /attached/);
});

test('mind maps require a single parent and root, including reparenting and removal', () => {
  const doc = sample('mind');
  assert.throws(
    () => apply(doc, { action: 'connect', id: 'double', from: 'water', to: 'grass', label: '' }),
    /parent/,
  );
  const bigger = apply(doc, {
    action: 'add',
    id: 'soil',
    x: 40,
    y: 50,
    label: 'Soil',
    shape: 'note',
    color: 'sand',
    parent: 'ground',
    link: 'test',
  });
  assert.deepEqual(bigger.edges.at(-1), { id: 'test', from: 'ground', to: 'soil', label: '' });
  assert.throws(() => apply(bigger, { action: 'remove', id: 'soil' }), /leaf/);
  assert.throws(() => apply(bigger, { action: 'remove', id: 'ground', link: 'test' }), /leaf/);
  assert.deepEqual(apply(bigger, { action: 'remove', id: 'soil', link: 'test' }), doc);
  assert.throws(
    () => apply(doc, { action: 'reconnect', id: 'a', from: 'salt', to: 'water', label: '' }),
    /Cycle/,
  );
  assert.throws(() => apply(doc, { action: 'dag', enabled: false }), /DAG/);
});

test('locked nodes, endpoints and edges refuse changes, even after relayout', () => {
  const doc = sample('weather');
  doc.nodes[0].locked = true;
  const state = session(doc);
  for (const cmd of [
    { action: 'move', id: 'relay', x: 0, y: 100 },
    { action: 'edit', id: 'relay', label: 'New', color: 'sand', shape: 'note' },
    { action: 'arrange', positions: arrange(doc) },
    { action: 'remove', id: 'swell' },
    { action: 'reconnect', id: 'swell', from: 'wind', to: 'archive', label: 'Read' },
    { action: 'connect', id: 'added', from: 'relay', to: 'archive', label: '' },
  ])
    assert.throws(() => state.commit(cmd, 0), /Locked/);
  assert.deepEqual(state.doc, doc);
  assert.equal(state.canUndo, false);
  doc.edges.at(-1).locked = true;
  assert.throws(() => apply(doc, { action: 'remove', id: 'trend' }), /Locked/);
  assert.throws(
    () => apply(doc, { action: 'move', id: 'waves', x: 20, y: 20, locked: true }),
    /Unsupported/,
  );
});

test('unsupported input, broken references and active content never become a graph command', () => {
  const doc = sample('weather');
  for (const change of [
    (d) => {
      d.execute = true;
    },
    (d) => {
      d.type = 'workflow';
    },
    (d) => {
      d.nodes[0].group = 'missing';
    },
    (d) => {
      d.edges[0].to = 'missing';
    },
    (d) => {
      d.edges[0].id = 'relay';
    },
    (d) => {
      d.nodes[0].locked = false;
    },
    (d) => {
      d.nodes[0].x = NaN;
    },
    (d) => {
      d.nodes[1].onclick = 'alert(1)';
    },
  ]) {
    const copy = structuredClone(doc);
    change(copy);
    assert.throws(() => validate(copy));
  }
  assert.throws(() => apply(doc, { action: 'execute' }), /Unknown/);
  doc.nodes[0].label = '</script><img src=x onerror=alert(1)>';
  assert.ok(!published(doc).includes('<img'));
  assert.ok(!editor(doc).includes('<img src=x'));
  const arch = graphOf(doc);
  assert.equal(arch.edges[2].label, 'Log · SQL');
  assert.deepEqual(arch.groups[0].members, ['waves', 'wind']);
});

test('label breaks respect words and Vietnamese combining marks', () => {
  for (const label of [
    'Reading archive',
    'Reading archive service',
    `${'A'.repeat(16)}e\u0302\u0301${'B'.repeat(20)}`,
    'thủy triều ngày mai'.normalize('NFD'),
  ]) {
    const rows = lines(label);
    assert.equal(rows.join('').replaceAll(' ', ''), label.replaceAll(' ', ''));
    assert.ok(rows.every((row) => !/^\p{Mark}/u.test(row)));
    assert.ok(rows.length <= 3);
  }
  assert.ok(
    lines('Reading archive').includes('Reading archive') ||
      lines('Reading archive').includes('archive'),
  );
});
