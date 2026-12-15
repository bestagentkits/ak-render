import { describe, expect, it } from 'vitest';
import { canonicalStringify, type JsonValue } from '../../src/json.js';
import {
  inspectBlock,
  readSource,
  type StudioProposal,
  studioState,
} from '../../src/motion/studio/studio-model.js';
import { assertStudioPatchOps } from '../../src/motion/studio/studio-patch.js';
import { parseSpec } from '../../src/spec/parse.js';
import { type JsonPatchOperation, patch } from '../../src/spec/patch.js';
import { DIAGRAM_SPEC } from './support/diagram-studio-spec.js';
import { gridDiagramAdapter } from './support/grid-diagram-adapter.js';

const JSON_SPEC = `${JSON.stringify(
  {
    version: 1,
    meta: { title: 'JSON diagram' },
    theme: { tokens: { 'motion-duration': '200ms' } },
    blocks: [
      {
        type: 'diagram-panel',
        id: 'json-panel',
        title: 'Object preset',
        motion: { preset: 'node-activation' },
        spec: { components: [{ id: 'a', label: 'A' }], connections: [] },
      },
    ],
  },
  null,
  2,
)}\n`;

const adapter = { diagramAdapter: gridDiagramAdapter() };

/** Apply the emitted patch with `patch()` and return the spec it yields. */
function applied(text: string, proposal: StudioProposal) {
  const state = studioState(readSource('page.yaml', text), proposal, adapter);
  expect(state.ok, state.error?.message).toBe(true);
  const emitted = state.patch;
  if (emitted === undefined) throw new Error('no patch');
  const result = patch(text, emitted.ops, { baseHash: emitted.baseHash });
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  expect(result.ok).toBe(true);
  const expected = JSON.parse(JSON.stringify(parseSpec(state.proposedText))) as JsonValue;
  expect(canonicalStringify(result.spec)).toBe(canonicalStringify(expected));
  expect(emitted.verified).toBe(true);
  return emitted;
}

describe('Motion Studio JSON Patch', () => {
  it('is empty with no proposal', () => {
    const state = studioState(readSource('page.yaml', DIAGRAM_SPEC), {}, adapter);
    expect(state.patch?.ops).toEqual([]);
    expect(state.patch?.verified).toBe(true);
    expect(state.patch?.baseHash).toMatch(/^s-/u);
  });

  it('adds, replaces and removes a diagram preset by block id, nested or not', () => {
    expect(applied(DIAGRAM_SPEC, { blocks: { arch: 'edge-flow' } }).ops).toEqual([
      { op: 'add', path: '/blocks/@arch/motion', value: 'edge-flow' },
    ]);
    expect(applied(DIAGRAM_SPEC, { blocks: { flow: 'sequence-playback' } }).ops).toEqual([
      { op: 'replace', path: '/blocks/@flow/motion', value: 'sequence-playback' },
    ]);
    expect(applied(DIAGRAM_SPEC, { blocks: { flow: null } }).ops).toEqual([
      { op: 'remove', path: '/blocks/@flow/motion' },
    ]);
  });

  it('addresses a block without an author id by its position', () => {
    const state = studioState(readSource('page.yaml', DIAGRAM_SPEC), {}, adapter);
    const card = state.blocks.find((block) => block.type === 'card');
    const ops = applied(DIAGRAM_SPEC, { blocks: { [card?.id ?? '']: 'reveal-soft' } }).ops;
    expect(ops).toEqual([{ op: 'add', path: '/blocks/2/motion', value: 'reveal-soft' }]);
  });

  it('creates the theme for tokens empty, edits one token at a time, then drops what it emptied', () => {
    expect(applied(DIAGRAM_SPEC, { tokens: { 'motion-duration': '300ms' } }).ops).toEqual([
      { op: 'add', path: '/theme', value: {} },
      { op: 'add', path: '/theme/tokens', value: {} },
      { op: 'add', path: '/theme/tokens/motion-duration', value: '300ms' },
    ]);
    expect(
      applied(JSON_SPEC, {
        tokens: { 'motion-duration': null, 'motion-easing': 'linear' },
      }).ops,
    ).toEqual([
      { op: 'remove', path: '/theme/tokens/motion-duration' },
      { op: 'add', path: '/theme/tokens/motion-easing', value: 'linear' },
    ]);
    expect(applied(JSON_SPEC, { tokens: { 'motion-duration': '400ms' } }).ops).toEqual([
      { op: 'replace', path: '/theme/tokens/motion-duration', value: '400ms' },
    ]);
    expect(applied(JSON_SPEC, { tokens: { 'motion-duration': null } }).ops).toEqual([
      { op: 'remove', path: '/theme/tokens/motion-duration' },
      { op: 'remove', path: '/theme/tokens' },
      { op: 'remove', path: '/theme' },
    ]);
  });

  it('keeps a theme that still holds a preset when its tokens empty', () => {
    const text = JSON_SPEC.replace('"theme": {', '"theme": {\n    "preset": "editorial",');
    expect(applied(text, { tokens: { 'motion-duration': null } }).ops).toEqual([
      { op: 'remove', path: '/theme/tokens/motion-duration' },
      { op: 'remove', path: '/theme/tokens' },
    ]);
  });

  it('replaces an object-form preset with the short form', () => {
    expect(applied(JSON_SPEC, { blocks: { 'json-panel': 'edge-trace' } }).ops).toEqual([
      { op: 'replace', path: '/blocks/@json-panel/motion', value: 'edge-trace' },
    ]);
  });

  it('writes only motion and motion tokens, never markup, style or script', () => {
    const emitted = applied(DIAGRAM_SPEC, {
      blocks: { arch: 'signal-relay', flow: 'node-activation' },
      tokens: {
        'motion-duration': '240ms',
        'motion-easing': 'ease-in-out',
        'motion-policy': 'full',
      },
    });
    for (const op of emitted.ops) {
      expect(op.path).toMatch(/\/motion$|^\/theme(?:\/tokens(?:\/motion-[a-z]+)?)?$/u);
      if (op.path === '/theme' || op.path === '/theme/tokens') {
        expect(op.op === 'remove' || ('value' in op && JSON.stringify(op.value) === '{}')).toBe(
          true,
        );
      }
    }
    expect(JSON.stringify(emitted.ops)).not.toMatch(/<|style|script|css/iu);
  });

  it('is refused by patch() once the spec moved on', () => {
    const emitted = applied(DIAGRAM_SPEC, { blocks: { arch: 'edge-flow' } });
    const moved = DIAGRAM_SPEC.replace('Request path', 'Request path v2');
    const result = patch(moved, emitted.ops, { baseHash: emitted.baseHash });
    expect(result.applied).toBe(false);
    expect(result.diagnostics[0]?.code).toBe('SPEC_PATCH_CONFLICT');
  });

  it('has no patch when the proposal does not compile', () => {
    const state = studioState(
      readSource('page.yaml', DIAGRAM_SPEC),
      { blocks: { arch: 'tabs-slide' } },
      adapter,
    );
    expect(state.ok).toBe(false);
    expect(state.patch).toBeUndefined();
  });
});

describe('Motion Studio patch guard', () => {
  const spec = JSON.parse(JSON.stringify(parseSpec(JSON_SPEC))) as JsonValue;
  const noTheme = JSON.parse(JSON.stringify(parseSpec(DIAGRAM_SPEC))) as JsonValue;
  const refused = (ops: JsonPatchOperation[], source: JsonValue = spec) =>
    expect(() => assertStudioPatchOps(source, ops)).toThrow(/a studio patch may not write/u);

  it('refuses any path outside block motion and motion tokens', () => {
    refused([{ op: 'replace', path: '/blocks/@x/title', value: 'Hi' }]);
    refused([{ op: 'add', path: '/meta/title', value: 'Hi' }]);
    refused([{ op: 'add', path: '/theme/preset', value: 'editorial' }]);
  });

  it('refuses a whole theme or token map, whatever it holds', () => {
    refused([{ op: 'add', path: '/theme', value: { preset: 'editorial' } }], noTheme);
    refused(
      [{ op: 'add', path: '/theme', value: { tokens: { 'motion-duration': '1ms' } } }],
      noTheme,
    );
    refused([{ op: 'replace', path: '/theme', value: {} }]);
    refused([{ op: 'replace', path: '/theme/tokens', value: { 'motion-duration': '1ms' } }]);
    refused([{ op: 'add', path: '/theme/tokens', value: {} }]);
    // Removing a theme or token map that still holds anything would drop it whole.
    refused([{ op: 'remove', path: '/theme' }]);
    refused([{ op: 'remove', path: '/theme/tokens' }]);
  });

  it('refuses a non-motion token and a token value that is not a plain keyword', () => {
    refused([{ op: 'add', path: '/theme/tokens/color-accent', value: '#f00' }]);
    refused([{ op: 'add', path: '/theme/tokens/motion-easing', value: 'x;}body{color:red' }]);
    refused([{ op: 'add', path: '/theme/tokens/motion-duration', value: 300 }]);
    refused([{ op: 'add', path: '/theme/tokens/motion-duration', value: '300ms' }], noTheme);
  });

  it('refuses a motion that is not a known recipe id', () => {
    refused([{ op: 'add', path: '/blocks/@json-panel/motion', value: '<script>' }]);
    refused([{ op: 'add', path: '/blocks/0/motion', value: 'nope-zz' }]);
    refused([{ op: 'add', path: '/blocks/0/motion', value: { preset: 'edge-flow', css: 'x' } }]);
    refused([{ op: 'copy', from: '/meta/title', path: '/blocks/0/motion' }]);
  });

  it('accepts what the studio emits', () => {
    expect(() =>
      assertStudioPatchOps(noTheme, [
        { op: 'add', path: '/blocks/@arch/motion', value: 'edge-flow' },
        { op: 'replace', path: '/blocks/0/items/1/motion', value: { preset: 'reveal-soft' } },
        { op: 'remove', path: '/blocks/@flow/motion' },
        { op: 'add', path: '/theme', value: {} },
        { op: 'add', path: '/theme/tokens', value: {} },
        { op: 'add', path: '/theme/tokens/motion-easing', value: 'cubic-bezier(0.2, 0, 0, 1)' },
        { op: 'remove', path: '/theme/tokens/motion-easing' },
        { op: 'remove', path: '/theme/tokens' },
        { op: 'remove', path: '/theme' },
      ]),
    ).not.toThrow();
  });
});

describe('Motion Studio diagram layout', () => {
  it('reads the declared graph, the drawing and the presets of a drawn panel', () => {
    const state = studioState(readSource('page.yaml', DIAGRAM_SPEC), {}, adapter);
    const layout = inspectBlock(state, state.html as string, 'arch', state.ir).layout;
    expect(layout).toMatchObject({
      drawn: true,
      nodes: 3,
      relationships: 2,
      archetype: 'architecture',
      declared: {
        counts: { nodes: 3, relationships: 2, groups: 1 },
        ordered: false,
      },
    });
    expect(layout?.declared.relationships[0]).toEqual({
      from: 'client',
      to: 'api',
      label: 'HTTPS',
    });
    expect(layout?.declared.groups[0]?.members).toEqual(['api', 'db']);
    expect(layout?.presets.map((preset) => preset.id)).toEqual([
      'edge-trace',
      'signal-relay',
      'node-activation',
      'sequence-playback',
      'edge-flow',
    ]);
    const nodeActivation = layout?.presets.find((preset) => preset.id === 'node-activation');
    expect(nodeActivation?.plays).toBe('3 nodes light up in drawing order');
  });

  it('marks a sequence as ordered and says when nothing drew the panel', () => {
    const state = studioState(readSource('page.yaml', DIAGRAM_SPEC), {});
    const layout = inspectBlock(state, state.html as string, 'flow', state.ir).layout;
    expect(layout?.drawn).toBe(false);
    expect(layout?.archetype).toBe('sequence');
    expect(layout?.declared.ordered).toBe(true);
    // Nothing is drawn; the declared graph still reads.
    expect(layout?.relationships).toBe(0);
    expect(layout?.declared.counts.relationships).toBe(2);
    expect(layout?.capabilities).toEqual([]);
  });

  it('gives no layout to other blocks', () => {
    const state = studioState(readSource('page.yaml', DIAGRAM_SPEC), {}, adapter);
    const card = state.blocks.find((block) => block.type === 'card');
    expect(inspectBlock(state, state.html as string, card?.id ?? '', state.ir).layout).toBe(
      undefined,
    );
  });
});
