import { planLibrary } from '../../dist/canvas/library/versions.js';
import {
  ancestorIds,
  createDesignSession,
  designHash,
  effectiveLocks,
  nodeOf,
  parentIndex,
  parseDesign,
  serializeDesign,
} from '../../dist/design/index.js';
import { active } from './installed.mjs';
import { check, create, digest, read } from './storage.mjs';

const limit = 16 * 1024 * 1024;
function design(bytes) {
  const parsed = parseDesign(bytes);
  check(parsed.ok && !parsed.diagnostics.length, 'Use a supported design');
  return parsed.document;
}
function allow(item, capability) {
  check(
    item.kind === 'ak-extension' && item.metadata.capabilities.includes(capability),
    'Undeclared capability',
  );
}

export function summary(ctx, ref, path) {
  allow(active(ctx, ref), 'document.summary');
  const doc = design(read(path, limit));
  return { ref, layers: Object.keys(doc.nodes).length, roots: doc.children.length };
}

function recolor(item, doc, args) {
  allow(item, 'shape.recolor');
  const [operation, id, color] = args;
  check(
    args.length === 3 && operation === 'shape.recolor' && /^#[0-9a-f]{6}$/iu.test(color),
    'Expected shape.recolor, layer and RGB hex',
  );
  const node = nodeOf(doc, id);
  check(
    node?.type === 'shape' && node.fills?.length === 1 && node.fills[0].kind === 'solid',
    'Select a single solid shape',
  );
  check(!effectiveLocks(doc, id).length, 'Locked target');
  const ancestors = ancestorIds(parentIndex(doc), id);
  check(!ancestors.some((p) => doc.nodes[p].type === 'component'), 'Cannot recolor a definition');
  const fill = node.fills[0];
  return {
    preview: { operation, id, from: fill.color, to: color },
    commands: [{ type: 'set', id, props: { fills: [{ ...fill, color }] } }],
  };
}

function libraryPlan({ db }, item, doc, args) {
  check(!args.length, 'Unexpected library arguments');
  const held = doc.libraries?.find((use) => use.id === item.id);
  if (held) {
    const historical = db
      .prepare("SELECT metadata FROM releases WHERE ref=? AND status IN ('approved','revoked')")
      .get(`${item.id}@${held.release}`);
    check(
      historical && JSON.parse(historical.metadata).libraryHash === held.sha256,
      'Unrecognized library origin',
    );
  }
  const plan = planLibrary(doc, item.library, { rollback: held?.release > item.release });
  check(!plan.blocked, `Library refused: ${plan.blocked?.code}`);
  return plan;
}

// Preview and apply use the same policy checks. Inputs, identity, command
// arguments, provenance and exact proposed output are part of the receipt.
export function propose(ctx, ref, path, args, review, out) {
  const item = active(ctx, ref);
  const bytes = read(path, limit);
  const doc = design(bytes);
  const { preview, commands } = item.library
    ? libraryPlan(ctx, item, doc, args)
    : recolor(item, doc, args);
  const session = createDesignSession(doc);
  const result = session.preview(commands, { baseHash: session.hash, allowLockChanges: false });
  check(result.ok && result.changes.length, 'Locked, invalid or empty change');
  const output = serializeDesign(result.document);
  check(
    Buffer.byteLength(output) <= limit &&
      designHash(design(output)) === designHash(result.document),
    'Output did not round trip',
  );
  const report = {
    caller: ctx.actor.id,
    ref,
    digest: item.digest,
    metadata: item.metadata,
    input: digest(bytes),
    revision: session.hash,
    preview,
    result: digest(output),
  };
  const receipt = digest(JSON.stringify(report));
  if (review !== undefined) {
    check(review === receipt && read(path, limit) === bytes, 'Review changed. Preview again');
    create(out, output);
    return { ref, receipt, result: report.result };
  }
  return { ...report, receipt };
}
