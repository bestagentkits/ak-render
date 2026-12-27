import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { compile } from '../../dist/render/render.js';
import { drawing } from './drawing.mjs';
import { check, specOf, validate } from './graph.mjs';
import { editable } from './handoff.mjs';

function bundle(file) {
  const built = buildSync({
    entryPoints: [fileURLToPath(new URL(file, import.meta.url))],
    bundle: true,
    minify: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    metafile: true,
  });
  for (const name of Object.keys(built.metafile.inputs)) {
    check(
      !name.includes('/editor/') && !name.includes('/three/'),
      'Unrelated runtime in board bundle.',
    );
    check(
      file === 'layout-worker.mjs' || !name.includes('@dagrejs'),
      'Layout belongs in the worker only.',
    );
  }
  const code = built.outputFiles[0].text;
  check(!/<\/script/i.test(code), 'Invalid script boundary.');
  return code;
}
export function editor(doc) {
  const css = readFileSync(new URL('studio.css', import.meta.url), 'utf8');
  const license = readFileSync(new URL('NOTICE.txt', import.meta.url), 'utf8');
  return editable(doc, {
    css,
    code: bundle('editor.mjs'),
    worker: `/*! ${license} */\n${bundle('layout-worker.mjs')}`,
  });
}

// Optional Page Spec handoff. Refuse an adapter fallback when a drawing was
// requested. The regular compiler continues to have no layout dependency.
export function panel(doc) {
  validate(doc);
  const spec = specOf(doc);
  const diagramAdapter = {
    name: 'canvas-graphs',
    version: '1',
    contract: 2,
    render: () => ({
      svg: drawing(doc),
      manifest: {
        version: 2,
        nodes: doc.nodes.map(({ id }) => ({ id })),
        edges: doc.edges.map(({ id, from, to }, index) => ({ id, from, to, index })),
      },
      capabilities: { focus: true, trace: true, zoom: true, search: true },
    }),
  };
  const result = compile(
    {
      version: 1,
      meta: { title: doc.title },
      blocks: [{ id: 'board', type: 'diagram-panel', title: doc.title, spec }],
    },
    { diagramAdapter },
  );
  check(
    result.html.includes('data-ak-diagram-contract="2"'),
    'The drawing exceeds the diagram-panel adapter limits. Choose publish for static HTML.',
  );
  return result.html;
}
