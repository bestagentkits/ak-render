// An offline experiment on hash-pinned files only. No paths, writes, network,
// CLI, clipboard or public package exports. A plan closes over its exact input.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  parseFigBuffer,
  patchFigArchive,
  readStreamBytes,
  readZipDirectory,
  zipEntryContents,
} from '@open-pencil/fig';
import { loadFigDataCompressor, loadFigDataDecompressor } from '@open-pencil/kiwi/fig/container';
import {
  applyCommands,
  parentIndex,
  parseDesign,
  serializeDesign,
} from '../../../dist/design/index.js';
import selfRoundtrip from '../results/fig-roundtrip.json' with { type: 'json' };
import { project } from './project.mjs';
import sources from './sources.json' with { type: 'json' };

const trusted = new Set(Object.values(sources).flatMap((source) => Object.values(source.files)));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const refuse = (reason) => ({ ok: false, reason });
const risks = [
  'Partial projection. Unsupported content remains in the source archive.',
  'Metadata and the old preview are retained. A copy can still contain private content.',
  'The codec can lose unmodelled data. Destination rendering and editing in Figma are unverified.',
];

function assets(bytes) {
  return readZipDirectory(bytes)
    .filter((entry) => entry.name !== 'canvas.fig' && !entry.name.endsWith('/'))
    .map((entry) => [entry.name, sha(zipEntryContents(bytes, entry))])
    .sort();
}

// Keep the style indices, bidi direction and character boundaries applicable.
// A deliberately narrow Latin text probe. Surrogates and controls are excluded.
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' });
const boundaries = (text) => Array.from(graphemes.segment(text), (part) => part.index);
const latin = (text) =>
  /^[\p{Script=Latin}\p{Mark} ]+$/u.test(text) && !/[\uD800-\uDFFF]/.test(text);

// A different run map or stale glyph cache must never accompany a text edit.
function editableText(layer) {
  const { node, raw } = layer;
  return (
    node.type === 'text' &&
    raw.textData?.characters === node.text &&
    Object.keys(raw.textData).every((k) =>
      ['characters', 'characterStyleIDs', 'styleOverrideTable', 'lines'].includes(k),
    ) &&
    !raw.derivedTextData?.glyphs?.length &&
    !raw.derivedTextData?.baselines?.length &&
    !raw.derivedTextData?.logicalIndexToCharacterOffsetMap?.length &&
    latin(node.text)
  );
}

function allowed(layer) {
  const { node, raw } = layer;
  if (!raw || node.locks || layer.lockedBelow || !layer.origin) return [];
  const fields = ['opacity'];
  const m = raw.transform;
  if (
    m?.m00 === 1 &&
    m.m11 === 1 &&
    !m.m01 &&
    !m.m10 &&
    m.m02 === node.x + layer.origin.x &&
    m.m12 === node.y + layer.origin.y
  )
    fields.push('x', 'y');
  if (editableText(layer)) fields.push('text');
  return fields;
}

// The P4 probe can only redirect an existing click to another top-level
// frame on the same page. No generated interaction IDs or guessed fallbacks.
function redirect(original, layer, links) {
  const { node, raw } = layer;
  if (
    !original.prototype ||
    !node.links ||
    node.locks ||
    layer.lockedBelow ||
    raw?.prototypeInteractions?.length !== 1 ||
    links?.length !== 1 ||
    !isDeepStrictEqual(links[0], { ...node.links[0], to: links[0].to })
  )
    return;
  const target = original.layers.find((l) => l.node.id === links[0].to);
  if (target?.raw?.type !== 'FRAME' || !target.origin || target.node.locks) return;
  const parents = parentIndex(original.document);
  const board = original.document.nodes[parents.get(node.id)];
  if (board?.type !== 'frame' || parents.get(board.id) !== parents.get(target.node.id)) return;
  if (node.links[0].action === 'overlay' && board.id === target.node.id) return;
  const [edge] = raw.prototypeInteractions;
  const [action] = edge.actions;
  if (action.overlayRelativePosition || action.transitionType) return;
  return [{ ...edge, actions: [{ ...action, transitionNodeID: target.raw.guid }] }];
}

// Infer an allowlisted command batch, then replay it against the original under
// the AK lock rules. Exact equality catches additions, deletions and extra edits.
function edits(original, text) {
  const target = typeof text === 'string' && parseDesign(text);
  if (!target.ok) return refuse('invalid-design');
  if (target.document.id !== original.document.id) return refuse('unsupported-edit');
  const fields = [],
    commands = [];
  const expected = original.archive.nodeChanges.slice();
  for (const layer of original.layers) {
    const { node, raw, index } = layer;
    const next = target.document.nodes[node.id];
    if (!next || next.type !== node.type) return refuse('unsupported-edit');
    const set = {},
      props = {};
    for (const key of allowed(layer)) {
      const value = next[key];
      if (value === node[key]) continue;
      if (key === 'text') {
        if (
          value.length !== node.text.length ||
          !latin(value) ||
          !isDeepStrictEqual(boundaries(value), boundaries(node.text))
        )
          return refuse('text-ranges');
        set.textData = { ...raw.textData, characters: value };
      } else {
        const sourceValue = key === 'opacity' ? value : value + layer.origin[key];
        if (typeof value !== 'number' || Math.fround(sourceValue) !== sourceValue)
          return refuse('not-exact-float32');
        if (key === 'opacity') set.opacity = value;
        else {
          set.transform ??= { ...raw.transform };
          set.transform[key === 'x' ? 'm02' : 'm12'] = sourceValue;
        }
      }
      props[key] = value;
    }
    if (!isDeepStrictEqual(node.links, next.links)) {
      const redirected = redirect(original, layer, next.links);
      if (!redirected) return refuse('unsupported-edit');
      set.prototypeInteractions = redirected;
      props.links = next.links;
    }
    if (!Object.keys(set).length) continue;
    commands.push({ type: 'set', id: node.id, props });
    fields.push({ guid: raw.guid, set, unset: [] });
    expected[index] = { ...raw, ...set };
  }
  const replay = applyCommands(original.document, commands, { allowLockChanges: false });
  const design = serializeDesign(target.document);
  if (!replay.ok || serializeDesign(replay.document) !== design) return refuse('unsupported-edit');
  return { ok: true, fields, expected, commands, design };
}

async function encode(original, change) {
  const { bytes, archive, document } = original;
  const compress = await loadFigDataCompressor();
  const stream = patchFigArchive(
    bytes.buffer,
    { fields: change.fields, records: [], removed: [], blobs: [], replaceVariables: false },
    { thumbnailPNG: archive.thumbnailPNG, metaJSON: archive.metaJSON, images: [] },
    compress,
  );
  const copy = Uint8Array.from(await readStreamBytes(stream));
  const reopened = parseFigBuffer(copy.buffer);
  // Compare the entire decoded archive, including resources never materialized
  // into a scene. Also verify the actual non-canvas ZIP payloads independently.
  if (
    !isDeepStrictEqual({ ...archive, nodeChanges: change.expected }, reopened) ||
    !isDeepStrictEqual(assets(bytes), assets(copy))
  )
    return refuse('archive-drift');
  const projection = project(reopened, document.id, original.viewports, original.prototype);
  if (projection.design !== change.design) return refuse('projection-drift');
  return { ok: true, copy, design: projection.design };
}

export async function openFixture(input, { prototype = false } = {}) {
  if (!(input instanceof Uint8Array) || input.byteLength > 128 * 1024)
    throw new Error('Expected a pinned fixture');
  const bytes = Uint8Array.from(input),
    digest = sha(bytes);
  if (!trusted.has(digest)) throw new Error('Unverified fixture SHA-256');
  await loadFigDataDecompressor();
  const archive = parseFigBuffer(bytes.buffer);
  const original = {
    bytes,
    archive,
    ...project(archive, 'fig-' + digest.slice(0, 48), new Map(), prototype),
  };
  // This particular historical writer had already discarded a reaction.
  // Report it even though there is no corresponding field left in the bytes.
  const row = selfRoundtrip.find((r) => sources.ak.files[r.sample + '.fig'] === digest);
  const lost = row?.changed.map((c) => c.field) ?? [];
  return {
    source: () => bytes.slice(),
    missingBeforeImport: [...lost],
    design: original.design,
    sourceOnly: original.sourceOnly,
    viewports: structuredClone(original.viewports),
    layers: original.layers.map((l) => ({
      id: l.node.id,
      record: l.index ?? null,
      kind: l.kind,
      projection: l.node.type,
      mapped: [...l.add],
      limitations: [...l.warn],
      editable: allowed(l),
      ...(prototype &&
        l.node.links && {
          redirectTo: original.layers
            .filter(
              (target) =>
                target.node.id !== l.node.links[0].to &&
                redirect(original, l, [{ ...l.node.links[0], to: target.node.id }]),
            )
            .map((target) => target.node.id),
        }),
    })),
    plan(text) {
      const change = edits(original, text);
      if (!change.ok) return change;
      return {
        ok: true,
        risks: [
          ...risks,
          ...(prototype
            ? [
                'Only direct clicks are projected. Grouped pages and component targets are not playable screens. Swap and close remain in the source. Overlay presentation, timing and easing can differ.',
              ]
            : []),
          ...lost.map((key) => 'Already lost before import: ' + key),
        ],
        edits: change.commands.map((c) => ({ id: c.id, fields: Object.keys(c.props) })),
        async write(choice) {
          if (choice !== 'fallback-copy') return refuse('cancelled');
          try {
            return await encode(original, change);
          } catch {
            return refuse('codec-failure');
          }
        },
      };
    },
  };
}
