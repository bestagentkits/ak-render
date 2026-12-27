/** Repository-only design-to-source proposals. No file I/O or execution of input. */
import { isDeepStrictEqual as equal } from 'node:util';
import { createDesignSession, emptyDesign, parseDesign } from '../../dist/design/index.js';
import { inspectSnapshot } from '../canvas-import/import.mjs';
import { check, sha } from '../canvas-import/markup.mjs';
import { binding, literal, unlocked } from './fields.mjs';
import { checkModule, intervals, supported } from './guard.mjs';
import { applyDiff, replacements } from './patch.mjs';

const fingerprint = (object) => sha(JSON.stringify(object));
const filesOf = ({ source, css }) => ({ source: sha(source), css: sha(css) });

function parse(source) {
  const result = parseDesign(source);
  check(
    result.ok && equal(JSON.parse(source), result.document),
    'Expected a current native design',
  );
  return result.document;
}

function snapshot(origin, files, assets, width = origin.width) {
  const { namespace, format } = origin;
  return inspectSnapshot(createDesignSession(emptyDesign('snapshot')), {
    namespace,
    format,
    width,
    source: files.source,
    css: files.css,
    assets,
  });
}

export function scopeToken({ origin, targets, base, edited }) {
  check(
    origin?.version === 1 && Array.isArray(targets) && targets.length >= 1 && targets.length <= 24,
    'Select 1–24 targets from a version 1 origin',
  );
  const keys = new Set();
  for (const target of targets) {
    check(
      typeof target?.key === 'string' &&
        typeof target.field === 'string' &&
        Object.keys(target).every((x) => ['key', 'field', 'includeDefault'].includes(x)) &&
        (target.includeDefault === undefined || target.includeDefault === true),
      'Invalid scope target',
    );
    const key = JSON.stringify([target.key, target.field]);
    check(!keys.has(key), 'Duplicate scope target');
    keys.add(key);
  }
  return fingerprint({
    version: 1,
    origin: origin.review,
    base: sha(base),
    edited: sha(edited),
    targets,
  });
}

function replay(base, expected) {
  const commands = [];
  for (const [id, node] of Object.entries(expected.nodes)) {
    const before = base.nodes[id];
    const props = Object.fromEntries(
      Object.entries(node).filter(([key, value]) => !equal(before[key], value)),
    );
    if (Object.keys(props).length) commands.push({ type: 'set', id, props });
  }
  if (!commands.length) return;
  const session = createDesignSession(base);
  const result = session.preview(commands, { baseHash: session.hash, allowLockChanges: false });
  check(result.ok, result.message);
  check(equal(result.document, expected), 'Unexpected native command effect');
}

function overlayLocks(base, projected) {
  for (const [id, node] of Object.entries(base.nodes)) {
    check(Object.hasOwn(projected.nodes, id), 'Unknown or renamed layer');
    if (node.locks) projected.nodes[id].locks = node.locks;
  }
}

function requestsFor(base, edited, origin, targets) {
  const layers = new Map(origin.layers.map((layer) => [layer.key, layer]));
  const expected = structuredClone(base);
  const requests = targets.map((target) => {
    const { key, field } = target;
    const layer = layers.get(key);
    check(layer, 'Missing or renamed origin');
    const link = binding(base, layer, field);
    unlocked(base, link);
    const desired = link.value(edited);
    check(desired !== link.value(base), 'Scope includes an unchanged value');
    const next = literal(field, desired);
    link.write(expected, desired);
    return { ...target, span: link.span, desired, next };
  });
  check(equal(expected, edited), 'Edited design has unsupported, out-of-scope or lock changes');
  replay(base, expected);
  return requests;
}

const sameRange = (a, b) => a?.syntax === b.syntax && a.start === b.start && a.end === b.end;
function verifyInterval(before, after, requests, base) {
  supported(before.report);
  supported(after.report);
  const expected = structuredClone(before.document);
  overlayLocks(base, expected);
  const original = structuredClone(expected);
  const firstSlots = new Set();
  const active = [];
  const defaults = [];
  for (const layer of before.report.layers) {
    const slot = layer.id.split('/')[1];
    const first = slot && !firstSlots.has(slot);
    if (slot) firstSlots.add(slot);
    for (const request of requests) {
      const { field, span, desired } = request;
      const location = field === 'text' ? layer.fields.text : layer.styles[field];
      if (!sameRange(location, span)) continue;
      const permission = requests.find(
        (r) => r.key === layer.key && r.field === field && sameRange(r.span, span),
      );
      check(
        permission && permission.desired === desired,
        'Unapproved or conflicting shared consumer',
      );
      if (layer.key !== request.key) continue;
      const link = binding(expected, layer, field);
      unlocked(expected, link);
      link.write(expected, desired);
      active.push({ key: layer.key, field });
      // #270 seeds the definition from the first instance, then gives each
      // instance its own override. Require explicit consent for that mirror.
      if (first && field === 'text') {
        check(request.includeDefault, 'First instance also sets the component default');
        expected.nodes[slot].text = desired;
        defaults.push({ key: layer.key, id: slot });
      } else check(!request.includeDefault, 'Unexpected default permission');
    }
  }
  replay(original, expected);
  const projected = structuredClone(after.document);
  overlayLocks(base, projected);
  check(equal(projected, expected), 'Candidate diverges from the approved native projection');
  const shape = (report) =>
    report.layers.map(({ key, id, tag, component }) => [key, id, tag, component]);
  check(equal(shape(before.report), shape(after.report)), 'Ambiguous or renamed target');
  return { width: before.report.width, active, defaults };
}

function assemble(input) {
  const { origin, assets, scope, targets } = input;
  check(scope === scopeToken(input), 'Stale design or scope token');
  const baseline = snapshot(origin, input, assets);
  check(equal(baseline.report, origin), 'Source, CSS, asset or origin drift');
  supported(origin);
  checkModule(input.source, origin);
  const base = parse(input.base);
  const edited = parse(input.edited);
  const recovered = structuredClone(baseline.document);
  overlayLocks(base, recovered);
  check(equal(base, recovered), 'Base does not match the original import');
  const requests = requestsFor(base, edited, origin, targets);
  const diff = replacements(input, requests);
  const candidate = applyDiff(input, diff);
  const coverage = [];
  let nextOrigin;
  for (const width of intervals(origin)) {
    const before = width === origin.width ? baseline : snapshot(origin, input, assets, width);
    const after = snapshot(origin, candidate, assets, width);
    coverage.push(verifyInterval(before, after, requests, base));
    if (width === origin.width) nextOrigin = after.report;
  }
  checkModule(candidate.source, nextOrigin);
  const details = {
    version: 1,
    scope,
    format: origin.format,
    origin: origin.review,
    base: sha(input.base),
    edited: sha(input.edited),
    targets,
    files: filesOf(input),
    candidate: filesOf(candidate),
    diff,
    coverage,
    required: ['build', 'behavior', 'visual'],
  };
  return { candidate, origin: nextOrigin, plan: { ...details, review: fingerprint(details) } };
}

export function propose(input) {
  return assemble(input).plan;
}

export function stage(input, review) {
  const result = assemble(input);
  check(result.plan.review === review, 'Review does not match this diff');
  return result;
}

function validate(input, review, files) {
  const { candidate, plan } = stage(input, review);
  check(
    files.source === candidate.source && files.css === candidate.css,
    'Staged candidate has changed',
  );
  return plan;
}

export function rollback(input, review, files) {
  const plan = validate(input, review, files);
  const restored = applyDiff(files, plan.diff, true);
  check(
    restored.source === input.source && restored.css === input.css,
    'Inverse differs from original',
  );
  return restored;
}

// An attestation is a review artifact, not a means of running a project.
export function verify(input, review, files, evidence) {
  const plan = validate(input, review, files);
  const receipts = {};
  for (const kind of plan.required) {
    const result = evidence?.[kind];
    check(
      result?.kind === kind &&
        result.review === review &&
        result.passed === true &&
        equal(result.candidate, plan.candidate) &&
        Array.isArray(result.checks) &&
        result.checks.length > 0 &&
        Array.isArray(result.results) &&
        result.results.length > 0 &&
        result.results.every(
          (entry) =>
            entry &&
            typeof entry === 'object' &&
            !Array.isArray(entry) &&
            Object.keys(entry).length > 0,
        ) &&
        result.checks.every((check) => typeof check === 'string' && check.trim()),
      `Missing, stale or failed ${kind} evidence`,
    );
    receipts[kind] = fingerprint(result);
  }
  return { review, receipts, candidate: plan.candidate, status: 'evidence-attached' };
}
