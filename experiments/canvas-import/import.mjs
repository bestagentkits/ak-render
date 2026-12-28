/** The source stays external. Only reviewed native insertions can reach a session. */

import { shelfOf, shelve } from '../../dist/canvas/image/edit.js';
import { probeImage } from '../../dist/canvas/image/probe.js';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { designHash, parseDesign, serializeDesign } from '../../dist/design/index.js';
import { check, readMarkup, sha, validKey } from './markup.mjs';
import { box, stylesheet } from './styles.mjs';

export const limits = { source: 256 * 1024, css: 64 * 1024, asset: 2 * 1024 * 1024 };
const alias = (name) =>
  typeof name === 'string' && /^[a-zA-Z0-9_-]{1,80}\.(?:png|jpe?g|webp)$/iu.test(name);
function pictures(assets) {
  check(assets instanceof Map && assets.size <= 16, 'Expected up to 16 approved assets');
  let bytes = 0;
  let pixels = 0;
  const result = [];
  for (const [name, data] of assets) {
    check(
      alias(name) && data instanceof Uint8Array && data.length <= limits.asset,
      'Invalid asset alias or size',
    );
    bytes += data.length;
    const image = probeImage(data);
    check(
      image.ok && ['image/png', 'image/jpeg', 'image/webp'].includes(image.mime),
      'Invalid or unsupported raster asset',
    );
    pixels += image.width * image.height;
    check(bytes <= 8 * 1024 * 1024 && pixels <= 16 * 1024 * 1024, 'Asset budget exceeded');
    result.push({ name, sha256: sha(data) });
  }
  return result.sort((a, b) => (a.name < b.name ? -1 : 1));
}

function plan(input, document) {
  const { namespace, format, width, source, css, assets = new Map() } = input;
  check(validKey(namespace), 'Choose a stable project name');
  check(
    Number.isInteger(width) && width >= 240 && width <= 4096,
    'Use a viewport width from 240 to 4096',
  );
  for (const [data, limit] of [
    [source, limits.source],
    [css, limits.css],
  ])
    check(
      typeof data === 'string' &&
        data.length &&
        Buffer.byteLength(data) <= limit &&
        !data.includes('\u0000') &&
        Buffer.from(data).toString() === data,
      'Invalid or oversized snapshot',
    );
  const approved = pictures(assets);
  const sheet = stylesheet(css, width);
  const omitted = [];
  const usedKeys = new Set();
  const regions = readMarkup(source, format, (reason) => omitted.push(reason));
  const roots = [];
  let layers = 0;
  let textSize = 0;
  const definitions = new Map();
  function visit(n, parent, host) {
    const slot = n.attrs?.get('data-slot')?.value;
    const anchor = n.attrs?.get('id')?.value;
    const key = host ? (validKey(slot) ? `${host.key}/${slot}` : undefined) : anchor;
    const skip = (reason) => {
      omitted.push({
        start: n.start,
        end: n.end,
        ...(host || validKey(key) ? { key } : {}),
        reason,
      });
      return undefined;
    };
    if (n.reason || !n.attrs) return skip(n.reason ?? 'Unattached text');
    if (!key || (!host && !validKey(key)))
      return skip(host ? 'Missing component slot' : 'No stable id');
    check(!usedKeys.has(key), 'Duplicate origin key');
    usedKeys.add(key);
    const component = n.attrs.get('data-component')?.value;
    if (component !== undefined && (!validKey(component) || host))
      return skip('Invalid or nested component');
    const kind = n.tag === 'img' ? 'image' : n.text ? 'text' : 'frame';
    if (component && kind !== 'frame') return skip('Expected component container');
    const { styles, css: rules, reason } = sheet.resolve(n);
    if (reason) return skip(reason);
    if (rules.display === 'none') return skip('Hidden at this breakpoint');
    let shape;
    try {
      shape = box(kind, rules, parent, width);
    } catch (error) {
      return skip(error.message);
    }
    const item = { key, kind, shape, slot, component, children: [] };
    const fields = {};
    const warnings = [...n.warnings];
    if (kind === 'text') {
      textSize += n.text.value.length;
      check(textSize <= 256 * 1024, 'Expanded text budget exceeded');
      item.value = { text: n.text.value };
      if (n.text.range) fields.text = n.text.range;
    } else if (kind === 'image') {
      const src = n.attrs.get('src');
      if (!alias(src?.value) || !assets.has(src.value)) return skip('Missing or unapproved image');
      item.asset = src.value;
      const alt = n.attrs.get('alt');
      if (!alt) warnings.push('Missing alternate text');
      item.value = { alt: alt?.value ?? '' };
      if (src.range) fields.src = src.range;
      if (alt?.range) fields.alt = alt.range;
    } else {
      const scope = component ? item : host;
      for (const child of n.children) {
        const entry = visit(child, shape.layout.mode, scope);
        if (entry) item.children.push(entry);
      }
      if (scope && item.children.length !== n.children.length) return skip('Incomplete component');
      if (!item.children.length && !shape.fills) return skip('No supported visible content');
    }
    check(++layers <= 500, 'At most 500 visible layers');
    item.origin = { key, tag: n.tag, start: n.start, end: n.end, fields, styles, warnings };
    if (host || component) item.origin.component = host?.component ?? component;
    if (component) {
      const signature = JSON.stringify(structure(item));
      const prior = definitions.get(component);
      if (prior && prior.signature !== signature)
        return skip('Different component structure or style');
      if (!prior) definitions.set(component, { signature });
    }
    return item;
  }
  for (const n of regions) {
    const item = visit(n, undefined);
    if (item) roots.push(item);
  }
  check(
    roots.length === 1 && roots[0].kind === 'frame' && !roots[0].component,
    'Provide one supported outer flex frame with a stable id',
  );
  const mapped = [];
  const shelf = shelfOf(document);
  const commands = [];
  const artboard = [];
  let nextDefinition = width + 80;
  const idFor = (...parts) => `w-${sha(JSON.stringify([namespace, ...parts])).slice(0, 20)}`;
  function emit(item, nodes, instance) {
    const { key, component, shape, kind } = item;
    const id = instance ? idFor('slot', instance.name, item.slot) : idFor('layer', key);
    const layer = { ...item.origin, id: instance ? `${instance.id}/${id}` : id };
    mapped.push(layer);
    if (component) {
      const definition = definitions.get(component);
      const first = !definition.nodes;
      const ref = idFor('definition', component);
      if (first) {
        definition.nodes = [
          {
            ...shape,
            id: ref,
            type: 'component',
            name: component,
            x: nextDefinition,
            y: 0,
            layoutItem: { height: shape.layoutItem.height },
            children: [],
          },
        ];
        nextDefinition += shape.width + 80;
        commands.push({ type: 'insert', parent: null, nodes: definition.nodes });
      }
      const overrides = {};
      const ctx = { name: component, id, overrides };
      const children = item.children.map((child) =>
        emit(child, first ? definition.nodes : null, ctx),
      );
      if (first) definition.nodes[0].children = children;
      const { x, y, width: w, height, layoutItem } = shape;
      nodes.push({
        id,
        type: 'instance',
        x,
        y,
        width: w,
        height,
        layoutItem,
        component: ref,
        overrides,
      });
      return id;
    }
    const data = { ...item.value };
    if (kind === 'image') {
      const asset = shelve(shelf, assets.get(item.asset));
      check(asset.ok, asset.message);
      if (asset.command) commands.unshift(asset.command);
      data.asset = asset.id;
    }
    if (instance && kind !== 'frame') instance.overrides[id] = data;
    const node = { id, type: item === roots[0] ? 'artboard' : kind, ...shape, ...data };
    if (nodes) nodes.push(node);
    if (kind === 'frame')
      node.children = item.children.map((child) => emit(child, nodes, instance));
    return id;
  }
  const frame = emit(roots[0], artboard);
  commands.push({ type: 'insert', parent: null, nodes: artboard });
  const report = {
    version: 1,
    namespace,
    format,
    width,
    frame,
    sourceSha256: sha(source),
    cssSha256: sha(css),
    assets: approved,
    breakpoints: sheet.breakpoints,
    layers: mapped,
    omitted,
    approximations: [
      'Static content only. Scripts, state, interactions and semantics do not transfer.',
      'A single viewport with native flex and AK Geist. Intrinsic sizes, font metrics and line breaks can differ.',
      'Omitted regions occupy no space. Review each affected container against the original.',
    ],
  };
  return { commands, report };
}

function structure(item) {
  return [item.kind, item.origin.tag, item.slot, item.shape, item.children.map(structure)];
}
function preview(session, input) {
  const baseHash = session.hash;
  const { commands, report } = plan(input, session.document);
  const options = { baseHash, allowLockChanges: false, label: 'Import static snapshot' };
  const result = session.preview(commands, options);
  check(result.ok, result.message);
  const bytes = serializeDesign(result.document);
  const parsed = parseDesign(bytes);
  check(parsed.ok && serializeDesign(parsed.document) === bytes, 'Native round trip failed');
  const frame = prepareFrame(parsed.document, report.frame, 'html');
  check(frame.layers.size === report.layers.length, 'Incomplete native layout');
  for (const layer of report.layers) {
    const placed = frame.layers.get(layer.id);
    check(placed, 'Unresolved native origin');
    const { item } = placed;
    if (placed.unseen) layer.warnings.push('Clipped or outside the frame');
    if (item.text?.missing.length) layer.warnings.push('Missing glyphs');
    if (item.text?.overflow.x || item.text?.overflow.y) layer.warnings.push('Text overflow');
    for (const diagnostic of item.text?.diagnostics ?? []) layer.warnings.push(diagnostic.code);
  }
  const warnings = frame.scene.layout.diagnostics.map((d) => d.code);
  const proof = {
    ...report,
    warnings,
    baseHash,
    revision: designHash(result.document),
    resultSha256: sha(bytes),
  };
  return {
    document: result.document,
    report: { ...proof, review: sha(JSON.stringify(proof)) },
    commands,
    options,
  };
}

export function inspectSnapshot(session, input) {
  const { document, report } = preview(session, input);
  return { document, report };
}

export function importSnapshot(session, input, review) {
  const { report, commands, options } = preview(session, input);
  check(
    review === report.review,
    'Review no longer matches this source, stylesheet, assets or design',
  );
  const applied = session.apply(commands, options);
  check(applied.ok, applied.message);
  return report;
}
