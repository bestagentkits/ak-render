import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createDesignSession, emptyDesign, serializeDesign } from '../../dist/design/index.js';
import { inspectSnapshot } from '../canvas-import/import.mjs';
import { sha } from '../canvas-import/markup.mjs';
import { fixture } from './fixture.mjs';
import { propose, rollback, scopeToken, stage, verify } from './sync.mjs';

const original = fixture();
const id = (input, key) => input.origin.layers.find((l) => l.key === key).id;
const snapshot = (input) => inspectSnapshot(createDesignSession(emptyDesign('snapshot')), input);
const scoped = (input) => ({ ...input, scope: scopeToken(input) });
const edited = (input, fn) => {
  const doc = JSON.parse(input.base);
  fn(doc.nodes);
  return scoped({ ...input, edited: serializeDesign(doc) });
};
const standalone = (data) => {
  const { document, report } = snapshot(data);
  return { ...data, origin: report, base: serializeDesign(document) };
};
const checked = propose(original);

test('only five exact literals move, preserving setup, handlers, business logic and unrelated CSS', () => {
  const before = JSON.stringify(original);
  const { source, css } = original;
  const { plan, candidate, origin } = stage(original, checked.review);
  assert.equal(plan.diff.length, 5);
  assert.deepEqual(plan, checked);
  assert.equal(JSON.stringify(original), before);
  assert.equal(
    candidate.source,
    source
      .replace('Qua đèo Hải Vân', 'Tàu qua Hải Vân')
      .replace('label="Lăng Cô"', 'label="Vịnh Lăng Cô"'),
  );
  assert.equal(
    candidate.css,
    css.replace('gap: 10px', 'gap: 20px').replaceAll('#472a36', '#124749'),
  );
  assert.deepEqual(plan.diff.find((x) => x.field === 'background-color').keys, [
    'start',
    'bay',
    'end',
  ]);
  assert.equal(origin.resultSha256, sha(original.edited));
  assert.deepEqual(
    plan.coverage.map((item) => item.width),
    [240, 760, 768],
  );
  for (const p of plan.diff) {
    assert.equal(original[p.file].slice(p.start, p.end), p.before);
    assert.equal(candidate[p.file].slice(p.offset, p.offset + p.after.length), p.after);
  }
  assert.deepEqual(rollback(original, plan.review, candidate), { source, css });
});

test('prevents concurrent source edits, renames, stale approvals and candidate drift', () => {
  const { source, css, targets } = original;
  for (const changed of [
    { source: source.replace('count * 80', 'count * 90') },
    { source: source.replace('id="bay"', 'id="beach"') },
    { css: `${css}\n` },
    { targets: targets.slice(1) },
    { edited: `${original.edited}\n` },
  ])
    assert.throws(() => stage({ ...original, ...changed }, checked.review), /drift|Stale/);
  assert.throws(() => stage(original, 'stale'), /Review/);
  assert.throws(
    () => stage(scoped({ ...original, targets: [...targets].reverse() }), checked.review),
    /Review/,
  );
  const { candidate } = stage(original, checked.review);
  for (const file of ['source', 'css']) {
    const newer = { ...candidate, [file]: `${candidate[file]} ` };
    assert.throws(() => rollback(original, checked.review, newer), /changed/);
    assert.throws(() => verify(original, checked.review, newer, {}), /changed/);
  }
});

test('refuses duplicate, forged and partial mappings, including unapproved use of a common class', () => {
  const copy = structuredClone(original);
  copy.origin.layers[2].fields.text.start++;
  assert.throws(() => propose(copy), /origin drift/);
  assert.throws(
    () => propose({ ...original, source: original.source.replace('id="end"', 'id="bay"') }),
    /Duplicate/,
  );
  assert.throws(
    () => scopeToken({ ...original, targets: [...original.targets, original.targets[0]] }),
    /Duplicate/,
  );
  assert.throws(
    () => propose(scoped({ ...original, targets: original.targets.slice(0, -1) })),
    /shared/,
  );
  assert.throws(
    () => propose(scoped({ ...original, targets: original.targets.slice(1) })),
    /out-of-scope/,
  );
  assert.throws(
    () => propose(scoped({ ...original, targets: [{ key: 'title', field: 'onClick' }] })),
    /Unsupported/,
  );
});

test('checks every static breakpoint even when a second consumer is overridden at the import width', () => {
  const css =
    '.root {display:flex;flex-direction:column} .name {color:#123456} @media (min-width: 500px){.only {color:#444444}}';
  const source =
    '<main id="page" class="root"><p id="one" class="name">A</p><p id="two" class="name only">B</p></main>';
  const data = standalone({ namespace: 'test', width: 768, format: 'html', source, css });
  const input = edited({ ...data, targets: [{ key: 'one', field: 'color' }] }, (nodes) => {
    nodes[id(data, 'one')].textStyle.color = '#112233';
  });
  assert.throws(() => propose(input), /shared/);
});

test('refuses a stale or renamed design layer, hidden writes and lock changes', () => {
  const renamed = JSON.parse(original.edited);
  renamed.nodes[id(original, 'intro')].name = 'Renamed';
  assert.throws(
    () => propose(scoped({ ...original, edited: serializeDesign(renamed) })),
    /out-of-scope/,
  );
  for (const key of ['title', 'top', 'route', 'bay', 'bay/label']) {
    const base = JSON.parse(original.base);
    const after = JSON.parse(original.edited);
    const held = id(original, key).split('/').at(-1);
    base.nodes[held].locks = { content: true };
    after.nodes[held].locks = { content: true };
    const locked = scoped({
      ...original,
      base: serializeDesign(base),
      edited: serializeDesign(after),
    });
    assert.throws(() => propose(locked), /locked/i);
    assert.throws(
      () => propose(scoped({ ...locked, edited: original.edited })),
      /locked|lock changes/i,
    );
  }
  const extra = JSON.parse(original.edited);
  extra.nodes[id(original, 'fare')].hidden = true;
  assert.throws(
    () => propose(scoped({ ...original, edited: serializeDesign(extra) })),
    /out-of-scope/,
  );
});

test('a first-instance text edit needs separate consent for its component default', () => {
  const [instance, slot] = id(original, 'start/label').split('/');
  const data = edited(
    { ...original, targets: [{ key: 'start/label', field: 'text' }] },
    (nodes) => {
      nodes[instance].overrides[slot].text = 'Ga Đà Nẵng';
    },
  );
  assert.throws(() => propose(data), /component default/);
  const allowed = scoped({ ...data, targets: [{ ...data.targets[0], includeDefault: true }] });
  const plan = propose(allowed);
  assert.deepEqual(plan.coverage[0].defaults, [{ key: 'start/label', id: slot }]);
  assert.equal(plan.diff[0].before, 'Đà Nẵng');
  assert.equal(plan.diff[0].after, 'Ga Đà Nẵng');
});

test('isolates changes to a desktop-only size and preserves CRLF and non-BMP text offsets', () => {
  const source = `// 🚂\n${original.source}`.replaceAll('\n', '\r\n');
  const data = standalone({ ...original, source });
  const change = edited({ ...data, targets: [{ key: 'title', field: 'font-size' }] }, (nodes) => {
    nodes[id(data, 'title')].textStyle.fontSize = 60;
  });
  const plan = propose(change);
  const { candidate } = stage(change, plan.review);
  assert.equal(candidate.source, source);
  assert.equal(candidate.css, original.css.replace('54px', '60px'));
  assert.deepEqual(
    plan.coverage.map((c) => c.active.length),
    [0, 1, 1],
  );
});

test('rejects markup, expressions, ambiguous whitespace, overlong literals and bidirectional control characters', () => {
  for (const text of [
    '<b>Bold</b>',
    '{{name}}',
    'A & B',
    'A  B',
    'A\nB',
    'A\u202EB',
    'x'.repeat(201),
  ]) {
    const data = edited({ ...original, targets: [{ key: 'title', field: 'text' }] }, (nodes) => {
      nodes[id(original, 'title')].text = text;
    });
    assert.throws(() => propose(data), /plain/);
  }
});

test('HTML from the independent coastal import keeps assets and markup unchanged outside approved text', () => {
  const read = (ext) =>
    readFileSync(`../canvas-import/fixture/coast.${ext}`, ext === 'png' ? null : 'utf8');
  const data = standalone({
    namespace: 'coast',
    format: 'html',
    width: 375,
    source: read('html'),
    css: read('css'),
    assets: new Map([['coast.png', read('png')]]),
  });
  const change = edited({ ...data, targets: [{ key: 'title', field: 'text' }] }, (nodes) => {
    nodes[id(data, 'title')].text = 'Đón nắng ở Phú Yên';
  });
  const plan = propose(change);
  const { candidate } = stage(change, plan.review);
  assert.equal(candidate.source, data.source.replace('Một ngày ở Phú Yên', 'Đón nắng ở Phú Yên'));
  assert.equal(candidate.css, data.css);
  assert.throws(() => stage({ ...change, assets: new Map() }, plan.review), /drift/);
  const encoded = standalone({
    ...data,
    source: data.source.replace('Một ngày ở Phú Yên', 'A &amp; B'),
  });
  assert.throws(
    () =>
      propose(
        edited({ ...encoded, targets: change.targets }, (nodes) => {
          nodes[id(encoded, 'title')].text = 'New string';
        }),
      ),
    /range/,
  );
});

test('unmapped JSX, repeated prop reads and dynamic rendering cannot hide consumers', () => {
  for (const source of [
    `${original.source}\nconst reminder=<aside className="stop" />`,
    original.source.replace('id={id}', 'id={id} onClick={() => inspect(label)}'),
    original.source.replace('Qua đèo Hải Vân', '{readPrivateState()}'),
  ]) {
    const data = standalone({ ...original, source });
    assert.throws(
      () => propose(scoped({ ...data, edited: original.edited })),
      /consumer|behavioral|hidden/,
    );
  }
});

test('preserves a JSX event binding and concurrent business code as inert source, never executing it', () => {
  const source = `throw new Error("Do not run");\n${original.source.replace('id="title"', 'id="title" onClick={reserve}')}`;
  const data = standalone({ ...original, source });
  const change = edited({ ...data, targets: [{ key: 'title', field: 'text' }] }, (nodes) => {
    nodes[id(data, 'title')].text = 'Chuyến tàu mới';
  });
  const { candidate } = stage(change, propose(change).review);
  assert.equal(candidate.source, source.replace('Qua đèo Hải Vân', 'Chuyến tàu mới'));
});

test('missing, negative, unbound and empty evidence remains pending', () => {
  const { candidate } = stage(original, checked.review);
  const full = Object.fromEntries(
    checked.required.map((kind) => [
      kind,
      {
        review: checked.review,
        kind,
        candidate: checked.candidate,
        passed: true,
        checks: ['Test record'],
        results: [{ fixture: true }],
      },
    ]),
  );
  for (const kind of checked.required)
    for (const invalid of [
      undefined,
      { passed: false },
      { candidate: checked.files },
      { review: 'stale' },
      { checks: [] },
      { results: [] },
    ]) {
      const evidence = { ...full, [kind]: invalid ? { ...full[kind], ...invalid } : undefined };
      assert.throws(() => verify(original, checked.review, candidate, evidence), new RegExp(kind));
    }
});

test('CLI stages and restores separate copies, rejecting changed code and previously used paths', () => {
  const home = mkdtempSync(join(tmpdir(), 'sync-test-'));
  const source = join(home, 'input');
  const out = join(home, 'staged');
  const restore = join(home, 'restored');
  function run(mode, ...args) {
    return spawnSync(process.execPath, ['cli.mjs', mode, source, ...args], { encoding: 'utf8' });
  }
  const read = (folder, file) => readFileSync(join(folder, file), 'utf8');
  try {
    const scope = JSON.parse(run('fixture').stdout).scope;
    assert.equal(scope, original.scope);
    const args = ['--scope', scope];
    const plan = JSON.parse(run('plan', ...args).stdout);
    assert.deepEqual(plan, checked);
    args.push('--review', plan.review);
    const save = () => run('stage', ...args, '--out', out);
    assert.equal(JSON.parse(save().stdout).status, 'pending-evidence');
    assert.notEqual(save().status, 0);
    assert.equal(read(source, 'source.tsx'), original.source);
    assert.equal(sha(read(out, 'source.tsx')), plan.candidate.source);
    const redo = ['--candidate', out];
    assert.notEqual(run('verify', ...args, ...redo, '--evidence', out).status, 0);
    assert.equal(run('rollback', ...args, ...redo, '--out', restore).status, 0);
    assert.equal(read(restore, 'source.tsx'), original.source);
    assert.equal(read(restore, 'styles.css'), original.css);
    writeFileSync(join(out, 'source.tsx'), 'concurrent edit');
    assert.notEqual(run('rollback', ...args, ...redo, '--out', join(home, 'blocked')).status, 0);
    assert.equal(read(out, 'source.tsx'), 'concurrent edit');
    writeFileSync(join(source, 'source.tsx'), `// concurrent\n${original.source}`);
    assert.notEqual(run('stage', ...args, '--out', join(home, 'new')).status, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
