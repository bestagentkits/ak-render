/**
 * The compiler an editable page carries: drawing code for canvas frames only
 * when the page has one, and enough of it to rebuild the page as it is.
 */
import { createContext, runInContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  buildEditorCompiler,
  buildEditorCompilerParts,
} from '../../scripts/editor-compiler-bundle.mjs';
import { compileEditable } from '../../src/index.js';
import { designText, type Folder, folder, PAGE } from './canvas-bridge-fixtures.js';

let dir: Folder;
let bundle: string;
beforeAll(async () => {
  bundle = await buildEditorCompiler();
  dir = folder();
  dir.write('page.yaml', PAGE);
  dir.write('design.akdesign', designText());
}, 120_000);
afterAll(() => dir.remove());

const carried = (html: string) =>
  /<script type="text\/plain" id="ak-edit-compiler">([\s\S]*?)<\/script>/u.exec(
    html,
  )?.[1] as string;

const drawn = (html: string) => /<figure[\s\S]*?<\/figure>/u.exec(html)?.[0] as string;

/** Run a page's compiler as the browser would, with nothing from this process. */
function rebuild(compiler: string, spec: unknown) {
  const sandbox = createContext({
    TextEncoder,
    TextDecoder,
    URL,
    atob,
    btoa,
    console,
    structuredClone,
  });
  runInContext(compiler, sandbox);
  sandbox.input = JSON.stringify(spec);
  sandbox.compiler = compiler;
  return runInContext(
    'akRenderCompiler.compile(JSON.parse(input), { editable: true, editorCompiler: compiler }).html',
    sandbox,
  ) as string;
}

// Words only the drawing code holds: its refusals.
const DRAWING = /SNAPSHOT_INVALID|SNAPSHOT_TOO_LARGE/u;

describe('the compiler of an editable page', () => {
  it('is built from no canvas or design module, with the drawing code apart', async () => {
    const { compiler, canvas } = await buildEditorCompilerParts();
    const drawing = /^src\/(canvas|design)\//u;
    expect(compiler.files).toContain('src/render/render.ts');
    expect(compiler.files.filter((file) => drawing.test(file))).toEqual([]);
    expect(canvas.files).toContain('src/canvas/bridge/draw.ts');
    expect(canvas.files).not.toContain('src/render/embedded-fonts.generated.ts');
  }, 120_000);

  it('holds no drawing code on a page without a canvas frame', () => {
    const spec = parse(PAGE);
    const { html } = compileEditable(spec, { editorCompiler: bundle });
    const compiler = carried(html);
    expect(compiler.length).toBeGreaterThan(1_000_000);
    expect(compiler).not.toMatch(DRAWING);
    expect(carried(rebuild(compiler, spec))).toBe(compiler);
  }, 120_000);

  it('rebuilds a page with a canvas frame, and drops the drawing code with the frame', () => {
    const done = dir.cli(
      'canvas',
      'frame',
      'embed',
      dir.at('page.yaml'),
      dir.at('design.akdesign'),
      '--frame',
      'board',
      '--alt',
      'The launch board',
    );
    expect(done.err).toBe('');
    const spec = parse(dir.read('page.yaml'));
    const { html } = compileEditable(spec, { editorCompiler: bundle });
    const compiler = carried(html);
    expect(compiler).toMatch(DRAWING);
    const again = rebuild(compiler, spec);
    expect(drawn(again)).toBe(drawn(html));
    expect(carried(again)).toBe(compiler);
    // The saved page of the same session, after the block was deleted.
    expect(carried(rebuild(compiler, parse(PAGE)))).not.toMatch(DRAWING);
  }, 120_000);
});
