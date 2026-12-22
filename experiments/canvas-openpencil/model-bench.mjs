/**
 * Cost of the AK design model itself (`src/design/`), in Node: serialise, parse,
 * a committed edit, and the bundled size. `node model-bench.mjs`.
 */
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { gzipSync } from 'node:zlib';
import * as esbuild from 'esbuild';

const bundle = async (options) =>
  (
    await esbuild.build({
      entryPoints: ['../../src/design/index.ts'],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      write: false,
      ...options,
    })
  ).outputFiles[0];

const code = (await bundle({})).text;
const design = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const minified = (await bundle({ minify: true })).contents;

const time = (task) => {
  const start = performance.now();
  task();
  return Math.round(performance.now() - start);
};
const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const fills = [{ kind: 'solid', color: '#112233' }];

const rows = [];
for (const layers of [100, 1000, 5000, 20000]) {
  for (const locked of [false, true]) {
    const doc = design.emptyDesign('bench');
    for (let i = 0; i < layers; i += 1) {
      const shape = { type: 'shape', shape: 'rectangle', x: i, y: 0, width: 10, height: 10, fills };
      doc.nodes[`n${i}`] = { id: `n${i}`, ...shape, ...(locked ? { locks: { geometry: true } } : {}) };
      doc.children.push(`n${i}`);
    }
    let text = '';
    const serializeMs = time(() => {
      text = design.serializeDesign(doc);
    });
    const parseMs = time(() => design.parseDesign(text));
    const session = design.createDesignSession(doc);
    const edits = Array.from({ length: 7 }, (_, x) =>
      time(() => {
        const result = session.apply([{ type: 'set', id: 'n1', props: { opacity: 0.1 * (x + 1) } }]);
        if (!result.ok && !locked) throw new Error(result.message);
      }),
    );
    rows.push({ layers, everyLayerGeometryLocked: locked, bytes: text.length, serializeMs, parseMs, editMs: median(edits) });
    console.log(JSON.stringify(rows.at(-1)));
  }
}
// Single edits against a 500-command batch, also over a fully locked document.
const batches = [];
for (const locked of [false, true]) {
  const doc = design.emptyDesign('bench');
  for (let i = 0; i < 20000; i += 1) {
    const shape = { type: 'shape', shape: 'rectangle', x: i, y: 0, width: 10, height: 10, fills };
    doc.nodes[`n${i}`] = { id: `n${i}`, ...shape, ...(locked ? { locks: { geometry: true } } : {}) };
    doc.children.push(`n${i}`);
  }
  const session = design.createDesignSession(doc);
  const run = (name, make) => {
    const times = Array.from({ length: 7 }, (_, i) => {
      const commands = make(i);
      return time(() => {
        const result = session.apply(commands);
        if (!result.ok) throw new Error(result.message);
      });
    });
    batches.push({ layers: 20000, everyLayerGeometryLocked: locked, batch: name, ms: median(times) });
    console.log(JSON.stringify(batches.at(-1)));
  };
  run('one set', (i) => [{ type: 'set', id: 'n1', props: { name: `a${i}` } }]);
  run('rename the design', (i) => [{ type: 'setName', name: `b${i}` }]);
  // Restacking is what a geometry lock refuses, so only without locks.
  if (!locked)
    run('500 moves to the top', (i) =>
      Array.from({ length: 500 }, (_, j) => ({ type: 'move', id: `n${i * 500 + j}`, parent: null })),
    );
}
const report = {
  profile: { node: process.version, cpu: cpus()[0].model, note: 'shared container' },
  bundle: { minifiedBytes: minified.length, gzipBytes: gzipSync(minified).length },
  rows,
  batches,
};
writeFileSync('results/model-bench.json', `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.bundle));
