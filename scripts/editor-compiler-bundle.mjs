/**
 * Build the compiler bundle an editable page carries (see
 * `src/editor/compiler-entry.ts`): the compiler for the browser, with the
 * editor runtime left out (the page passes its own) and Node built-ins
 * replaced by a stub that throws, since they sit behind options the page
 * never passes (local model, point-cloud and theme files).
 *
 * The bundle is not committed: `pnpm build` writes it into `dist/`, and tests
 * build it in memory, so a compiler change never needs a regenerated file.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const stubs = {
  name: 'editor-compiler-stubs',
  setup(b) {
    b.onResolve({ filter: /editor-runtime\.generated(\.js|\.ts)?$/u }, () => ({
      path: 'editor-runtime',
      namespace: 'ak-stub',
    }));
    b.onResolve({ filter: /^node:/u }, (args) => ({ path: args.path, namespace: 'ak-node' }));
    b.onLoad({ filter: /.*/u, namespace: 'ak-stub' }, () => ({
      contents: "export const EDITOR_RUNTIME = ''; export const TIPTAP_VERSION = '';",
      loader: 'js',
    }));
    b.onLoad({ filter: /.*/u, namespace: 'ak-node' }, (args) => ({
      contents: `const fail = () => { throw new Error(${JSON.stringify(`${args.path} is not available in the page`)}); };
module.exports = new Proxy({}, { get: (_, key) => (key === '__esModule' ? false : fail) });`,
      loader: 'js',
    }));
  },
};

const fonts = join(root, 'src/render/embedded-fonts.generated.ts');
const FONT_EXPORTS = ['EMBEDDED_FONTS', 'LATIN_RANGE', 'VIETNAMESE_RANGE'];
const DRAWING = ['loadSnapshot', 'readSnapshotAsset', 'mergeFontFaces', 'drawFrame'];
const NO_DRAWING =
  'this copy of the page cannot draw design frames, so open a copy that still showed the drawing, or rebuild the page from its spec with the frame in it';

/**
 * In the compiler, the canvas block's drawing module calls the part that
 * follows the compiler on a page with a frame, and hands it the bundled fonts
 * so that the page does not carry them twice.
 */
const drawingApart = {
  name: 'canvas-drawing-apart',
  setup(b) {
    b.onResolve({ filter: /^\.\/drawing\.js$/u }, (args) =>
      /blocks[\\/]canvas$/u.test(args.resolveDir)
        ? { path: 'drawing', namespace: 'ak-drawing' }
        : undefined,
    );
    b.onLoad({ filter: /.*/u, namespace: 'ak-drawing' }, () => ({
      resolveDir: dirname(fonts),
      loader: 'js',
      contents: `import { ${FONT_EXPORTS} } from './embedded-fonts.generated.js';
globalThis.akRenderFonts = { ${FONT_EXPORTS} };
const part = () => {
  if (!globalThis.akRenderCanvas)
    // Marked: pinning the frame again would not help this copy of the page.
    throw Object.assign(new Error(${JSON.stringify(NO_DRAWING)}), { akNoDrawing: true });
  return globalThis.akRenderCanvas;
};
${DRAWING.map((name) => `export const ${name} = (...args) => part().${name}(...args);`).join('\n')}`,
    }));
  },
};

/** The drawing part takes the fonts the compiler before it already holds. */
const sharedFonts = {
  name: 'canvas-shared-fonts',
  setup(b) {
    b.onResolve({ filter: /embedded-fonts\.generated(\.js|\.ts)?$/u }, () => ({
      path: 'fonts',
      namespace: 'ak-fonts',
    }));
    b.onLoad({ filter: /.*/u, namespace: 'ak-fonts' }, () => ({
      loader: 'js',
      contents: `export const { ${FONT_EXPORTS} } = globalThis.akRenderFonts;`,
    }));
  },
};

async function bundle(entry, plugins) {
  const result = await build({
    entryPoints: [join(root, entry)],
    bundle: true,
    write: false,
    metafile: true,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'silent',
    plugins: [...plugins, stubs],
  });
  const output = Object.values(result.metafile.outputs)[0];
  return {
    code: result.outputFiles[0].text.trim(),
    // The source files whose code is in the output.
    files: Object.keys(output.inputs).filter((file) => output.inputs[file].bytesInOutput > 0),
  };
}

/** The compiler, and the part of it that draws canvas frames. */
export async function buildEditorCompilerParts() {
  const [compiler, canvas] = await Promise.all([
    bundle('src/editor/compiler-entry.ts', [drawingApart]),
    bundle('src/editor/canvas-compiler-entry.ts', [sharedFonts]),
  ]);
  return { compiler, canvas };
}

/** The bundle as a string: the compiler, then the part that draws canvas frames. */
export async function buildEditorCompiler() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const { compiler, canvas } = await buildEditorCompilerParts();
  // The mark `src/editor/canvas-part.ts` cuts at.
  const mark = '/*! ak-canvas frame drawing */';
  if (compiler.code.includes(mark)) throw new Error('editor compiler must not hold the mark');
  const code = `/*! @bestagentkits/render ${version} compiler | MIT License | see THIRD_PARTY_NOTICES.md */
${compiler.code}
${mark}
${canvas.code}`;
  if (/\beval\(|new Function\(/u.test(code))
    throw new Error('editor compiler must not evaluate code');
  if (/<\/script/iu.test(code)) throw new Error('editor compiler must not contain </script');
  return code;
}

/** The compiler an editable deck carries (`src/deck/editor/compiler-entry.ts`). */
export async function buildDeckEditorCompiler() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const { code: compiler } = await bundle('src/deck/editor/compiler-entry.ts', []);
  const code = `/*! @bestagentkits/render ${version} deck compiler | MIT License | see THIRD_PARTY_NOTICES.md */
${compiler}`;
  if (/\beval\(|new Function\(/u.test(code))
    throw new Error('deck compiler must not evaluate code');
  if (/<\/script/iu.test(code)) throw new Error('deck compiler must not contain </script');
  return code;
}

/** Standalone Canvas uses the same editor as the browser SDK. */
export async function buildCanvasEditor() {
  const { code } = await bundle('src/canvas/offline/main.ts', []);
  if (/\beval\(|new Function\(|<\/script/iu.test(code))
    throw new Error('Canvas editor must be safe to inline');
  return code;
}
