import { describe, expect, it } from 'vitest';
import { canonicalStringify, type JsonValue } from '../../src/json.js';
import {
  inspectBlock,
  readSource,
  type StudioProposal,
  studioState,
} from '../../src/motion/studio/studio-model.js';
import { parseSpec } from '../../src/spec/parse.js';
import { patch } from '../../src/spec/patch.js';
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

  it('creates the theme for tokens, then drops what it emptied', () => {
    expect(applied(DIAGRAM_SPEC, { tokens: { 'motion-duration': '300ms' } }).ops).toEqual([
      { op: 'add', path: '/theme', value: { tokens: { 'motion-duration': '300ms' } } },
    ]);
    expect(
      applied(JSON_SPEC, {
        tokens: { 'motion-duration': null, 'motion-easing': 'linear' },
      }).ops,
    ).toEqual([
      { op: 'remove', path: '/theme/tokens/motion-duration' },
      { op: 'add', path: '/theme/tokens/motion-easing', value: 'linear' },
    ]);
    expect(applied(JSON_SPEC, { tokens: { 'motion-duration': null } }).ops).toEqual([
      { op: 'remove', path: '/theme' },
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
