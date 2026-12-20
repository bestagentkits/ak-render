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

/** The bundle as a string. */
export async function buildEditorCompiler() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const result = await build({
    entryPoints: [join(root, 'src/editor/compiler-entry.ts')],
    bundle: true,
    write: false,
    minify: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'silent',
    plugins: [stubs],
  });
  const code = `/*! @bestagentkits/render ${version} compiler | MIT License | see THIRD_PARTY_NOTICES.md */
${result.outputFiles[0].text.trim()}`;
  if (/\beval\(|new Function\(/u.test(code))
    throw new Error('editor compiler must not evaluate code');
  if (/<\/script/iu.test(code)) throw new Error('editor compiler must not contain </script');
  return code;
}
