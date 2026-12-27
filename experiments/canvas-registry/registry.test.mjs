import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { expandNode } from '../../dist/design/index.js';
import { record } from './catalog.mjs';
import { board, family, json, laboratory, palette, shop } from './fixture/lab.mjs';
import { inspect } from './packages.mjs';

function demo(t) {
  const lab = laboratory();
  t.after(lab.close);
  lab.setup();
  return lab;
}
function query(lab, statement, ...args) {
  const db = new DatabaseSync(join(lab.store, 'registry.db'));
  try {
    return db.prepare(statement).all(...args);
  } finally {
    db.close();
  }
}

const tint = ['shape.recolor', 'accent', '#123456'];

test('accepts native licensed data and strict manifests, never plugin sources or unknown permissions', () => {
  const ext = palette();
  const lib = shop(1);
  const cycle = shop('cycle');
  assert.equal(inspect(JSON.stringify(lib)).library.children[0], 'button');
  for (const invalid of [
    { ...ext, version: 2 },
    { ...ext, id: 'missingowner' },
    { ...ext, release: 'latest' },
    { ...ext, capabilities: [] },
    { ...ext, capabilities: ['network'] },
    { ...ext, capabilities: ['document.summary', 'document.summary'] },
    { ...ext, capabilities: ['*'] },
    { ...ext, script: 'run.js' },
    { ...ext, license: { ...ext.license, code: 'exec' } },
    { ...ext, provenance: { source: 'missing author' } },
    { ...ext, provenance: { author: 'A', source: '<script/>' } },
    { ...lib, license: undefined },
    { ...lib, license: { holder: 'Publisher' } },
    { ...lib, provenance: undefined },
    { ...lib, plugin: 'index.js' },
    { ...lib, notices: [{ library: 'aa', release: 1, components: ['card'] }] },
    { ...lib, nodes: { ...lib.nodes, face: { ...lib.nodes.face, onload: 'exec' } } },
    cycle,
  ]) {
    assert.throws(() => inspect(JSON.stringify(invalid)));
  }
  assert.throws(() =>
    inspect(JSON.stringify(ext).replace('"version":1', '"version":1,"version":1')),
  );
});

test('library listings accept required token pairs and reject extra nested fields', () => {
  const lib = shop(1);
  delete lib.tokens;
  const brand = { name: 'brand', type: 'color' };
  const notice = {
    library: 'base',
    release: 1,
    components: ['button'],
    license: lib.license,
    provenance: lib.provenance,
  };
  const input = { ...lib, requires: [brand], notices: [notice] };
  const { metadata } = inspect(JSON.stringify(input));
  assert.deepEqual(metadata.requires, [brand]);
  assert.deepEqual(metadata.notices, [notice]);
  const legacy = JSON.stringify({ ...metadata, requires: [{ ...brand, extra: 'hidden' }] });
  assert.deepEqual(record({ kind: lib.kind, metadata: legacy }).requires, [brand]);
  for (const fields of [
    { requires: [{ ...brand, capabilities: ['shape.recolor'] }] },
    { requires: [brand, { name: 'caption', type: 'font', extra: 'hidden' }] },
    { requires: [{ name: 'brand' }] },
    { requires: [{ type: 'color' }] },
    { requires: null },
    { notices: [{ ...notice, extra: 'hidden' }] },
    { notices: [{ ...notice, license: { ...notice.license, extra: 'hidden' } }] },
    { notices: [{ ...notice, provenance: { ...notice.provenance, extra: 'hidden' } }] },
  ]) {
    assert.throws(() => inspect(JSON.stringify({ ...input, ...fields })));
  }
});

test('private organization review and caller-bound discovery recheck current roles before every operation', (t) => {
  const lab = demo(t);
  const { save, run, denied } = lab;
  const file = save('studio.json', shop(1));
  const read = lab.discover('nam');
  denied('nam', 'member', 'studio', 'nam', 'publisher');
  denied('nam', 'person', 'newuser', 'curator', lab.at('extra'));
  denied('owner', 'person', 'studio', 'user', lab.at('org-as-person'));
  denied('owner', 'org', 'mai');
  denied('nam', 'submit', 'private', 'lan', file);
  denied('mai', 'submit', 'private', 'mai', file);
  denied('mai', 'submit', 'private', 'hue', file);
  const { ref, digest } = run('mai', 'submit', 'private', 'lan', file);
  assert.deepEqual(read(), []);
  denied('nam', 'inspect', ref);
  denied('mai', 'approve', ref, digest);
  denied('hue', 'inspect', ref);
  denied('hue', 'approve', ref, digest);
  denied('lan', 'approve', ref, '');
  const copy = lab.at('review.json');
  run('lan', 'inspect', ref, copy);
  assert.deepEqual(json(copy), shop(1));
  run('owner', 'member', 'studio', 'lan', 'reader');
  denied('lan', 'approve', ref, digest);
  run('owner', 'member', 'studio', 'lan', 'reviewer');
  run('owner', 'member', 'studio', 'mai', 'remove');
  denied('lan', 'approve', ref, digest);
  run('owner', 'member', 'studio', 'mai', 'publisher');
  const item = run('lan', 'approve', ref, digest);
  assert.equal(item.publisher, 'mai');
  assert.equal(item.reviewer, 'lan');
  assert.equal(item.license.spdx, 'MIT');
  assert.deepEqual(read('SHOP card'), [item]);
  assert.deepEqual(read('no match'), []);
  assert.throws(() => read({ person: 'lan' }));
  assert.deepEqual(lab.discover('owner')(), []);
  assert.deepEqual(lab.discover('hue')(), []);
  const hidden = denied('hue', 'inspect', ref);
  assert.equal(hidden, denied('hue', 'inspect', 'unknown.pack@1'));
  denied('hue', 'install', ref, digest);
  denied('mai', 'submit', 'private', 'lan', file);
  denied('mai', 'submit', 'community', 'hue', save('v2.json', shop(2)));
  run('nam', 'install', ref, digest);
  const receipt = run('nam', 'preview', ref, board).receipt;
  run('owner', 'member', 'studio', 'nam', 'remove');
  assert.deepEqual(read(), []);
  denied('nam', 'apply', ref, board, receipt, lab.at('after'));
  run('owner', 'member', 'studio', 'nam', 'reader');
  assert.deepEqual(run('nam', 'pins'), []);
  assert.deepEqual(query(lab, "SELECT ref FROM cache WHERE person='nam'"), []);
});

test('personal namespace, review denial, tampered payload and reserved release numbers', (t) => {
  const lab = demo(t);
  const { save, run, denied } = lab;
  const first = save('ink.json', palette());
  denied('hue', 'submit', 'community', 'owner', first);
  const { ref, digest } = run('mai', 'submit', 'private', 'hue', first);
  denied('owner', 'approve', ref, digest);
  const source = join(lab.store, 'packages', `${digest}.json`);
  writeFileSync(source, JSON.stringify(palette()));
  denied('hue', 'approve', ref, digest);
  run('hue', 'reject', ref, digest);
  denied('mai', 'submit', 'private', 'hue', first);
  denied('hue', 'approve', ref, digest);
  const second = lab.publish({ ...palette(), release: 2 }, 'private', 'mai', 'hue');
  assert.deepEqual(lab.discover('hue')(), []);
  assert.deepEqual(lab.discover('mai')(), [second]);
  denied('nam', 'inspect', second.ref);
  denied('nam', 'grant', second.ref, second.digest, 'shape.recolor');
  denied(
    'mai',
    'submit',
    'private',
    'hue',
    save('other-kind.json', { ...shop(2), id: 'mai.palette', release: 3 }),
  );
  const wrong = save('profile-wrong', '0'.repeat(64));
  denied('wrong', 'recommend');
  assert.equal(readFileSync(wrong, 'utf8').length, 64);
});

test('version pins, native previews, locks, offline rollback and package revocation', (t) => {
  const lab = demo(t);
  const { run, denied, publish, apply, save } = lab;
  const one = publish(shop(1));
  const two = publish(shop(2));
  denied('nam', 'install', 'studio.shop', one.digest);
  denied('nam', 'install', one.ref, '');
  denied('nam', 'install', one.ref, two.digest);
  run('nam', 'install', one.ref, one.digest);
  const v1 = apply('nam', one.ref, board, 'first');
  const sample = save('sample', family(v1.output));
  const bad = json(sample);
  bad.libraries[0].sha256 = '0'.repeat(64);
  const pinned = json(sample);
  pinned.libraries[0].pinned = true;
  const locked = json(sample);
  locked.nodes.family.locks = { content: true };
  const changed = run('nam', 'install', two.ref, two.digest);
  assert.equal(changed.previous, one.ref);
  denied('nam', 'install', one.ref, one.digest);
  denied('nam', 'rollback', one.ref, '');
  denied('nam', 'rollback', one.ref, two.digest);
  denied('nam', 'preview', one.ref, sample);
  assert.match(denied('nam', 'preview', two.ref, save('bad', bad)), /origin/u);
  assert.match(denied('nam', 'preview', two.ref, save('pinned', pinned)), /PINNED/u);
  assert.match(denied('nam', 'preview', two.ref, save('locked', locked)), /LOCKED/u);
  lab.offline();
  denied('lan', 'install', two.ref, two.digest);
  const v2 = apply('nam', two.ref, sample, 'second');
  assert.deepEqual(v2.preview.affectedInstances, ['family']);
  assert.match(JSON.stringify(expandNode(json(v2.output), 'family')), /99\.000đ/u);
  run('nam', 'rollback', one.ref, one.digest);
  const back = apply('nam', one.ref, v2.output, 'returned');
  assert.equal(back.preview.action, 'rollback');
  assert.deepEqual(expandNode(json(back.output), 'family'), expandNode(json(sample), 'family'));
  denied('nam', 'revoke', one.ref, one.digest);
  run('mai', 'revoke', one.ref, one.digest);
  assert.deepEqual(run('nam', 'pins'), []);
  denied('nam', 'preview', one.ref, board);
  denied('nam', 'install', one.ref, one.digest);
  assert.deepEqual(query(lab, 'SELECT person FROM cache WHERE ref=?', one.ref), []);
  assert.deepEqual(lab.discover('nam')(), [two]);
});

test('CLI grants cover only the caller, exact release digest and full declared set', (t) => {
  const lab = demo(t);
  const { run, denied, publish } = lab;
  const a = publish(palette(), 'community');
  const b = publish(
    { ...palette(), release: 2, capabilities: ['shape.recolor', 'document.summary'] },
    'community',
  );
  assert.deepEqual(lab.discover('lan')('màu shape.recolor'), [b, a]);
  denied('nam', 'install', a.ref, a.digest);
  denied('nam', 'grant', a.ref, '', 'shape.recolor');
  denied('nam', 'grant', a.ref, b.digest, 'shape.recolor');
  for (const caps of [
    'shape.recolor,network',
    'shape.recolor,document.summary',
    'shape.recolor,shape.recolor',
    '',
  ]) {
    denied('nam', 'grant', a.ref, a.digest, caps);
  }
  run('nam', 'grant', a.ref, a.digest, 'shape.recolor');
  denied('lan', 'install', a.ref, a.digest);
  run('nam', 'install', a.ref, a.digest);
  assert.match(denied('nam', 'summary', a.ref, board), /Undeclared/u);
  denied('nam', 'install', b.ref, b.digest);
  denied('nam', 'grant', b.ref, b.digest, 'shape.recolor');
  run('nam', 'grant', b.ref, b.digest, 'shape.recolor,document.summary');
  run('nam', 'install', b.ref, b.digest);
  assert.deepEqual(run('nam', 'summary', b.ref, board), { ref: b.ref, layers: 2, roots: 1 });
  run('nam', 'withdraw', a.ref);
  denied('nam', 'rollback', a.ref, a.digest);
  run('nam', 'withdraw', b.ref);
  denied('nam', 'summary', b.ref, board);
  denied('nam', 'install', b.ref, b.digest);
  assert.deepEqual(run('nam', 'pins'), []);
});

test('changing the document, caller, arguments or approval invalidates the preview. Locks always win', (t) => {
  const lab = demo(t);
  const { run, denied, publish, apply, save, at } = lab;
  const ink = publish(palette(), 'community');
  for (const person of ['nam', 'lan']) {
    run(person, 'grant', ink.ref, ink.digest, 'shape.recolor');
    run(person, 'install', ink.ref, ink.digest);
  }
  for (const key of ['board', 'accent']) {
    const doc = json(board);
    doc.nodes[key].locks = { style: true };
    assert.match(denied('nam', 'preview', ink.ref, save(key, doc), ...tint), /Locked/u);
  }
  denied('nam', 'preview', ink.ref, board, 'eval', 'accent', '#fff000');
  denied('nam', 'preview', ink.ref, board, 'shape.recolor', 'accent', 'url(file)');
  const source = save('draft', json(board));
  const receipt = run('nam', 'preview', ink.ref, source, ...tint).receipt;
  const output = at('not-written');
  denied('nam', 'apply', ink.ref, source, receipt, output, 'shape.recolor', 'accent', '#000000');
  denied('lan', 'apply', ink.ref, source, receipt, output, ...tint);
  save('draft', { ...json(board), name: 'Changed' });
  denied('nam', 'apply', ink.ref, source, receipt, output, ...tint);
  save('draft', json(board));
  denied('nam', 'apply', ink.ref, source, receipt, source, ...tint);
  const changed = apply('nam', ink.ref, source, 'paint', ...tint);
  const expected = json(source);
  expected.nodes.accent.fills[0].color = tint[2];
  assert.deepEqual(json(changed.output), expected);
  run('hue', 'revoke', ink.ref, ink.digest);
  denied('nam', 'apply', ink.ref, source, receipt, output, ...tint);
  assert.equal(existsSync(output), false);
  assert.deepEqual(query(lab, 'SELECT ref FROM grants'), []);
  assert.deepEqual(query(lab, 'SELECT ref FROM cache'), []);
  assert.deepEqual(run('lan', 'pins'), []);
  denied('mai', 'submit', 'community', 'hue', save('another', palette()));
});

test('neither cache corruption nor stale grants can outlive private membership', (t) => {
  const lab = demo(t);
  const { run, denied, publish } = lab;
  const a = publish({ ...palette(), id: 'studio.palette' });
  const b = publish({ ...palette(), id: 'studio.palette', release: 2 });
  for (const item of [a, b]) {
    run('nam', 'grant', item.ref, item.digest, 'shape.recolor');
    run('nam', 'install', item.ref, item.digest);
  }
  query(lab, 'UPDATE cache SET payload=? WHERE person=?', JSON.stringify(palette()), 'nam');
  denied('nam', 'rollback', a.ref, a.digest);
  denied('nam', 'preview', b.ref, board, ...tint);
  run('owner', 'member', 'studio', 'nam', 'remove');
  run('owner', 'member', 'studio', 'nam', 'reader');
  denied('nam', 'install', b.ref, b.digest);
  assert.deepEqual(query(lab, 'SELECT ref FROM grants'), []);
  assert.deepEqual(query(lab, 'SELECT ref FROM cache'), []);
});
