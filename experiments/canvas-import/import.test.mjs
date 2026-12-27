import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { frameHtml } from '../../dist/canvas/io/export-html.js';
import {
  createDesignSession,
  emptyDesign,
  parseDesign,
  serializeDesign,
} from '../../dist/design/index.js';
import { importSnapshot, inspectSnapshot, limits } from './import.mjs';
import { sha } from './markup.mjs';

const fresh = () => createDesignSession(emptyDesign('snapshot'));
const read = (ext) => readFileSync(`fixture/coast.${ext}`, ext === 'png' ? null : 'utf8');
const options = { allowLockChanges: false };
function fixture(format = 'html', width = 768) {
  return {
    namespace: 'coast',
    format,
    width,
    source: read(format),
    css: read('css'),
    assets: new Map([['coast.png', read('png')]]),
  };
}
const row = (r, key) => r.layers.find((x) => x.key === key);
const preview = (args) => inspectSnapshot(fresh(), args);

for (const format of ['html', 'tsx'])
  test(`${format} creates real components and reversible native layers`, () => {
    const s = fresh();
    const old = s.hash;
    const input = fixture(format);
    const p = inspectSnapshot(s, input);
    assert.equal(s.hash, old);
    assert.equal(s.undoStack.length, 0);
    assert.deepEqual(p, inspectSnapshot(s, input));
    const r = importSnapshot(s, input, p.report.review);
    assert.deepEqual(p.report, r);
    assert.equal(s.undoStack.length, 1);
    const bytes = serializeDesign(s.document);
    assert.equal(r.revision, s.hash);
    assert.equal(r.resultSha256, sha(bytes));
    const reopened = parseDesign(bytes);
    assert(reopened.ok);
    assert.equal(serializeDesign(reopened.document), bytes);
    const doc = reopened.document;
    const nodes = Object.values(doc.nodes);
    assert.equal(nodes.filter((n) => n.type === 'component').length, 1);
    assert.equal(nodes.filter((n) => n.type === 'instance').length, 3);
    assert.equal(doc.nodes[r.frame].type, 'artboard');
    const frame = prepareFrame(doc, r.frame, 'html');
    assert.equal(frame.layers.size, 19);
    assert.equal(frame.scene.layout.diagnostics.length, 0);
    assert.equal(frame.layers.get(row(r, 'noon/heading').id).item.node.text, 'Gành Đá Đĩa');
    assert.equal(frame.layers.get(row(r, 'print').id).item.node.type, 'image');
    assert.equal(Object.values(doc.assets)[0].sha256, sha(read('png')));
    const output = frameHtml(frame);
    assert(!output.includes('data-slot'));
    assert(!output.includes('coast.png'));
    assert(!output.includes('sourceSha256'));
    assert(!output.includes('data-component'));
    assert(s.undo(options).ok);
    assert.equal(s.hash, old);
    assert(s.redo(options).ok);
    assert.equal(serializeDesign(s.document), bytes);
    const [id, slot] = row(r, 'noon/heading').id.split('/');
    const instance = doc.nodes[id];
    const overrides = structuredClone(instance.overrides);
    overrides[slot].text = 'Đi dọc bờ đá';
    assert(s.apply([{ type: 'set', id, props: { overrides } }], options).ok);
    const changed = prepareFrame(s.document, r.frame, 'html');
    assert.equal(changed.layers.get(row(r, 'noon/heading').id).item.node.text, 'Đi dọc bờ đá');
    assert.equal(changed.layers.get(row(r, 'morning/heading').id).item.node.text, 'Mũi Điện');
    assert(s.undo(options).ok);
    assert.equal(serializeDesign(s.document), bytes);
  });

test('stable native keys span breakpoints, source formats, reordering and UTF-16 text changes', () => {
  const base = fixture();
  const ids = (report) => Object.fromEntries(report.layers.map((n) => [n.key, n.id]));
  const p = preview(base);
  for (const width of [375, 759, 760, 1024, 1440]) {
    const a = preview(fixture('html', width));
    const b = preview(fixture('tsx', width));
    assert.equal(serializeDesign(a.document), serializeDesign(b.document));
    assert.deepEqual(ids(a.report), ids(p.report));
    const route = a.document.nodes[row(a.report, 'route').id];
    assert.equal(route.layout.mode, width >= 760 ? 'row' : 'column');
  }
  const source = base.source
    .replace('Một ngày', '🌅 Sớm nay')
    .replace(
      /(<article id="morning"[\s\S]*?<\/article>)(\s*)(<article id="noon"[\s\S]*?<\/article>)/u,
      '$3$2$1',
    );
  const b = preview({ ...base, source });
  assert.deepEqual(ids(b.report), ids(p.report));
  assert.notEqual(b.report.revision, p.report.revision);
  const span = row(b.report, 'noon/heading').fields.text;
  assert.equal(source.slice(span.start, span.end), 'Gành Đá Đĩa');
});

test('hashes point to exact UTF-16 literals, shared style values and active breakpoint', () => {
  for (const format of ['html', 'tsx']) {
    const input = fixture(format);
    const { report: r } = preview(input);
    const pick = (v) => (v.syntax === 'css' ? input.css : input.source).slice(v.start, v.end);
    for (const l of r.layers)
      for (const v of [...Object.values(l.fields), ...Object.values(l.styles)])
        assert.equal(sha(pick(v)), v.sha256);
    assert.equal(pick(row(r, 'title').fields.text), 'Một ngày ở Phú Yên');
    const heading = row(r, 'noon/heading');
    assert.equal(pick(heading.fields.text), 'Gành Đá Đĩa');
    assert.equal(heading.fields.text.syntax, format === 'tsx' ? 'jsx-attribute' : 'html-text');
    assert.deepEqual(heading.styles.color, row(r, 'morning/heading').styles.color);
    assert.equal(pick(row(r, 'title').styles['font-size']), '52px');
    assert.equal(pick(row(r, 'print').fields.src), 'coast.png');
  }
});

test('review binds files, viewport, aliases and session revision', () => {
  const input = fixture();
  const s = fresh();
  const previous = inspectSnapshot(s, input).report.review;
  const changes = [
    { source: `${input.source} ` },
    { css: `${input.css} ` },
    { width: 767 },
    { assets: new Map() },
    { namespace: 'different' },
    { format: 'tsx', source: read('tsx') },
  ];
  for (const change of changes)
    assert.throws(() => importSnapshot(s, { ...input, ...change }, previous), /Review/);
  assert.equal(s.undoStack.length, 0);
  assert(s.apply([{ type: 'setName', name: 'Updated' }], options).ok);
  assert.throws(() => importSnapshot(s, input, previous), /Review/);
  assert.equal(s.undoStack.length, 1);
});

test('existing locks and identities cannot be replaced by a second approved import', () => {
  const input = fixture();
  const s = fresh();
  const report = inspectSnapshot(s, input).report;
  importSnapshot(s, input, report.review);
  const id = row(report, 'title').id;
  assert(s.apply([{ type: 'setLocks', id, locks: { content: true, geometry: true } }]).ok);
  const before = serializeDesign(s.document);
  assert.throws(() => importSnapshot(s, input, report.review), /already used/);
  assert.equal(serializeDesign(s.document), before);
  assert(!s.apply([{ type: 'set', id, props: { text: 'Changed' } }], options).ok);
  const other = { ...input, namespace: 'other' };
  importSnapshot(s, other, inspectSnapshot(s, other).report.review);
  assert.deepEqual(s.document.nodes[id].locks, { content: true, geometry: true });
  assert(s.undo(options).ok);
  assert.equal(serializeDesign(s.document), before);
});

test('discards active HTML, hidden regions and unapproved images without copying their text or URL', () => {
  const input = fixture();
  const block =
    '<script>PRIVATE_MARKER</script><iframe src="https://example.invalid/PRIVATE_MARKER"></iframe><p id="hidden" class="rare">PRIVATE_MARKER</p>';
  input.source = input.source
    .replace('</header>', `${block}</header>`)
    .replace('coast.png', '../PRIVATE_MARKER')
    .replace('id="title"', 'id="title" onclick="PRIVATE_MARKER"');
  input.css += ' .rare {display:none}';
  const result = preview(input);
  assert.equal(result.report.omitted.length, 4);
  assert.match(row(result.report, 'title').warnings.join(), /Event/);
  assert(result.report.omitted.some((x) => x.reason.includes('image')));
  assert(!JSON.stringify(result).includes('PRIVATE_MARKER'));
  assert.equal(Object.keys(result.document.assets ?? {}).length, 0);
});

test('state, expressions and dynamic components are isolated, never evaluated', () => {
  const input = fixture('tsx');
  input.source =
    'throw new Error("PRIVATE");\n' +
    input.source
      .replace('return (\n    <main', 'throw new Error("PRIVATE"); return (\n    <main')
      .replace('Một ngày ở Phú Yên', '{PRIVATE()}')
      .replace('title="Mũi Điện"', 'title={PRIVATE()}');
  const result = preview(input);
  assert(!JSON.stringify(result).includes('PRIVATE'));
  assert(!row(result.report, 'title'));
  assert(!row(result.report, 'morning'));
  assert(row(result.report, 'noon'));
  assert(result.report.omitted.some((x) => x.reason.includes('Dynamic')));
  assert(result.report.omitted.some((x) => x.reason.includes('state')));
});

test('isolates inconsistent component signatures and reports class-local unsupported CSS', () => {
  const input = fixture();
  input.source = input.source.replace('class="heading"', 'class="different"');
  input.css += ' .different {color:#333333} .subtitle {transform:rotate(15deg)}';
  const { report } = preview(input);
  assert.equal(report.omitted.filter((x) => x.reason.includes('structure')).length, 2);
  assert(report.omitted.some((x) => x.key === 'subtitle' && x.reason.includes('CSS')));
  assert(row(report, 'title'));
});

test('rejects ambiguous origins, unreachable roots, unbounded input and unsupported CSS rules', () => {
  const input = fixture();
  const reject = (extra) => assert.throws(() => preview({ ...input, ...extra }));
  for (const width of [NaN, 0, 96, 512.5, 9999]) reject({ width });
  reject({ format: 'vue' });
  reject({ source: input.source.replace('id="intro"', 'id="title"') });
  reject({ source: input.source.replace('data-slot="copy"', 'data-slot="marker"') });
  reject({ source: input.source + input.source });
  reject({ source: '<section></section>' });
  reject({ source: '<main>'.repeat(30) + '</main>'.repeat(30) });
  reject({ source: 'a'.repeat(limits.source + 1) });
  reject({ css: '@import "private.css";' });
  reject({ css: '*{background-color:#ff0000}' });
  reject({ css: `${input.css}.title{font-size:14px!important}` });
  reject({ css: '.n{display:block}'.repeat(1100) });
  reject({ assets: new Map([['coast.png', Buffer.from('<svg/>')]]) });
  reject({ assets: new Map([['../coast.png', read('png')]]) });
  reject({ assets: new Map([['coast.png', Buffer.alloc(limits.asset + 1)]]) });
});

test('CLI accepts only named files, writes exclusively into a new directory and preserves original bytes', () => {
  const folder = mkdtempSync(join(tmpdir(), 'import-test-'));
  try {
    const file = join(folder, 'coast.html');
    writeFileSync(file, read('html'));
    const dir = join(folder, 'out');
    const child = (path, ...more) =>
      spawnSync(
        process.execPath,
        ['cli.mjs', 'html', 'coast', '375', path, 'fixture/coast.css', ...more],
        { encoding: 'utf8' },
      );
    const args = ['--asset', 'coast.png', 'fixture/coast.png'];
    const before = child(file, ...args);
    assert.equal(before.status, 0);
    const { review } = JSON.parse(before.stdout);
    assert.deepEqual(readdirSync(folder), ['coast.html']);
    const save = () => child(file, ...args, '--approve', review, dir);
    assert.equal(save().status, 0);
    assert.deepEqual(readdirSync(dir).sort(), ['origin.json', 'result.akdesign']);
    const readout = () => readFileSync(join(dir, 'result.akdesign'), 'utf8');
    const bytes = readout();
    assert(parseDesign(bytes).ok);
    assert.equal(
      JSON.parse(readFileSync(join(dir, 'origin.json'), 'utf8')).resultSha256,
      sha(bytes),
    );
    assert.notEqual(save().status, 0);
    assert.equal(readout(), bytes);
    assert.equal(readFileSync(file, 'utf8'), read('html'));
    if (process.platform !== 'win32') {
      const link = join(folder, 'alias');
      symlinkSync(file, link);
      assert.notEqual(child(link).status, 0);
    }
    assert.notEqual(child('https://example.invalid').status, 0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('entity spelling cannot become Canvas text or a writable origin after whitespace normalization', () => {
  const examples = [
    ['&amp;', '&'],
    ['&quot;', '"'],
    ['&#65;', 'A'],
    ['&#x1F4CC;', '📌'],
  ];
  for (const whitespace of [' ', '  ', '\t\t', '\n', '\r\n', ' \n ']) {
    for (const [encoded, decoded] of examples) {
      for (const format of ['html', 'tsx']) {
        const input = fixture(format);
        const text = `A${whitespace}${encoded} B`;
        input.source = input.source.replace('Một ngày ở Phú Yên', text);
        const { document, report } = preview(input);
        const title = row(report, 'title');
        if (format === 'tsx') {
          assert.equal(title, undefined, text);
          const omission = report.omitted.find((item) => item.key === 'title');
          assert.equal(omission.reason, 'Encoded JSX text needs review');
          assert(input.source.slice(omission.start, omission.end).includes(text));
        } else {
          assert.equal(document.nodes[title.id].text, `A ${decoded} B`);
          assert.equal(title.fields.text, undefined);
          assert.match(title.warnings.join(), /read-only/);
        }
        assert(!serializeDesign(document).includes(encoded));
        assert(row(report, 'subtitle'));
      }
    }
  }
});

test('JSX literal expressions stay separate from encoded text and normalized plain text', () => {
  const input = fixture('tsx');
  input.source = input.source
    .replace('Một ngày ở Phú Yên', '{"A  &amp; B"}')
    .replace('Từ ánh', 'Từ   ánh');
  const { document, report } = preview(input);
  assert(!row(report, 'title'));
  assert.equal(
    report.omitted.find((item) => item.key === 'title').reason,
    'Dynamic expression or state omitted',
  );
  const subtitle = row(report, 'subtitle');
  assert.equal(subtitle.fields.text, undefined);
  assert.match(document.nodes[subtitle.id].text, /^Từ ánh/);
});
