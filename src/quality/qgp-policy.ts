/**
 * QGP policy: profiles and the layered resolver.
 *
 * Layers resolve in authority order: `foundation` (this build's defaults) →
 * `host` (the trusted caller: the CLI operator, a library host, the Worker) →
 * `project` (a policy file the project commits) → `invocation` (this call).
 * Three rules keep authority honest:
 *
 * - A profile only fills defaults. A field a layer sets explicitly beats any
 *   profile, whichever layer names the profile, so an explicit opt-out
 *   (`activation: off`, a rule turned off) survives a profile, preset or theme
 *   change.
 * - `host` may lock fields; a lower layer that sets a locked field is refused.
 * - Only `host` grants vision. A project or an invocation may ask for it, which
 *   does nothing without the grant, so no committed file or tool call can turn
 *   on uploads or a paid model.
 *
 * `null` for a rule removes an earlier layer's setting (inherit); `'off'`
 * turns it off explicitly. An unknown field or rule id is an error in every
 * mode, never silently ignored.
 */

import { canonicalJson, sha256 } from '../mcp/capability-manifest.js';
import {
  QGP_PROFILES,
  type QgpActivation,
  type QgpEnforcement,
  type QgpProfile,
  type QgpSeverity,
  type QgpStrategy,
} from './qgp-contract.js';

export type QgpLayerName = 'foundation' | 'host' | 'project' | 'invocation';

const LAYER_ORDER: readonly QgpLayerName[] = ['foundation', 'host', 'project', 'invocation'];

/** A state finding the project accepts on purpose (a deliberate mid-motion overflow, a placeholder). */
export interface QgpAllowance {
  rule: string;
  /** Spec path or node id it applies to; omitted for every block. */
  path?: string;
  nodeId?: string;
  /** A state id or prefix (`motion:`, `live:`); omitted for every state. */
  state?: string;
  reason: string;
}

export interface QgpStateBudget {
  enabled: boolean;
  /** At most this many states are sampled. */
  max: number;
  /** At most this many viewport pixels are measured across all states. */
  maxPixels: number;
  /** In-page time cap for state sampling, in milliseconds. */
  timeMs: number;
  /** Seed for the deterministic choice of states when the budget is short. */
  seed: number;
}

/** One layer, as a caller writes it. Every field is optional. */
export interface QgpPolicyInput {
  profile?: QgpProfile;
  activation?: QgpActivation;
  enforcement?: QgpEnforcement;
  strategy?: QgpStrategy;
  failOn?: QgpSeverity;
  rules?: Record<string, QgpSeverity | 'off' | null>;
  allow?: QgpAllowance[];
  states?: Partial<QgpStateBudget>;
  vision?: { enabled?: boolean };
  /** Host only: fields lower layers may not set. */
  lock?: string[];
}

/** Host-only grants: what the trusted caller allows, never what a project asks for. */
export interface QgpHostGrant {
  /** Vision may run: the host enforces consent, tenant scope and egress. */
  vision?: boolean;
}

export interface QgpPolicy {
  profile: QgpProfile;
  activation: QgpActivation;
  enforcement: QgpEnforcement;
  strategy: QgpStrategy;
  failOn: QgpSeverity;
  /** The preset the profile asks for, used when the caller did not name one. */
  preset: 'quick' | 'publication';
  rubric?: 'editorial';
  rules: Record<string, QgpSeverity | 'off'>;
  allow: QgpAllowance[];
  states: QgpStateBudget;
  vision: { requested: boolean; granted: boolean };
  /** Which layer set each field, for `explain`. */
  sources: Record<string, QgpLayerName | 'profile'>;
  notes: string[];
}

export class QgpPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QgpPolicyError';
  }
}

interface ProfileDefaults {
  preset: 'quick' | 'publication';
  rubric?: 'editorial';
  states: boolean;
}

/** What each profile asks for. `custom` keeps the foundation defaults and the layer's own fields. */
export const QGP_PROFILE_DEFAULTS: Readonly<Record<QgpProfile, ProfileDefaults>> = {
  quick: { preset: 'quick', states: false },
  publication: { preset: 'publication', states: false },
  editorial: { preset: 'publication', rubric: 'editorial', states: false },
  'motion-state': { preset: 'publication', states: true },
  custom: { preset: 'quick', states: false },
};

/** Defaults of this build. A newer build may change them; explicit fields never move. */
export const QGP_FOUNDATION = {
  profile: 'quick' as QgpProfile,
  activation: 'off' as QgpActivation,
  enforcement: 'observe' as QgpEnforcement,
  strategy: 'deterministic' as QgpStrategy,
  failOn: 'error' as QgpSeverity,
  states: { max: 64, maxPixels: 64 * 375 * 812, timeMs: 15_000, seed: 0 },
};

const FIELDS = new Set([
  'profile',
  'activation',
  'enforcement',
  'strategy',
  'failOn',
  'rules',
  'allow',
  'states',
  'vision',
  'lock',
]);
const STATE_FIELDS = new Set(['enabled', 'max', 'maxPixels', 'timeMs', 'seed']);
const SEVERITIES = ['error', 'warning', 'info'];
const LOCKABLE = new Set([...FIELDS].filter((field) => field !== 'lock'));

/** The QGP shorthand a CLI flag or tool argument may give instead of an object. */
export function qgpShorthand(value: string): QgpPolicyInput {
  if (value === 'off') return { activation: 'off' };
  if (value === 'on') return { activation: 'on' };
  if (value === 'observe' || value === 'enforce') return { activation: 'on', enforcement: value };
  if ((QGP_PROFILES as readonly string[]).includes(value)) return { profile: value as QgpProfile };
  throw new QgpPolicyError(
    `"qgp" must be off, on, observe, enforce, a profile (${QGP_PROFILES.join(', ')}) or a policy object`,
  );
}

function oneOf(value: unknown, allowed: readonly string[], field: string): void {
  if (value !== undefined && !(typeof value === 'string' && allowed.includes(value))) {
    throw new QgpPolicyError(`qgp.${field} must be one of ${allowed.join(', ')}`);
  }
}

function boundedInt(value: unknown, field: string, min: number, max: number): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new QgpPolicyError(`qgp.states.${field} must be an integer from ${min} to ${max}`);
  }
}

/**
 * Check one layer's shape. `knownRule` decides which rule ids exist, so an
 * unknown id fails here instead of silently matching nothing.
 */
export function checkQgpLayer(
  raw: unknown,
  layer: QgpLayerName,
  knownRule: (id: string) => boolean,
): QgpPolicyInput {
  if (typeof raw === 'string') return qgpShorthand(raw);
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new QgpPolicyError(`the ${layer} QGP policy must be an object or a shorthand string`);
  }
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!FIELDS.has(key)) throw new QgpPolicyError(`unknown QGP policy field "${key}" (${layer})`);
  }
  oneOf(input.profile, QGP_PROFILES, 'profile');
  oneOf(input.activation, ['off', 'on'], 'activation');
  oneOf(input.enforcement, ['observe', 'enforce'], 'enforcement');
  oneOf(input.strategy, ['deterministic', 'direct', 'adaptive'], 'strategy');
  oneOf(input.failOn, SEVERITIES, 'failOn');
  if (input.lock !== undefined) {
    if (layer !== 'host')
      throw new QgpPolicyError(`only the host layer may lock fields (${layer})`);
    if (!Array.isArray(input.lock) || input.lock.some((field) => !LOCKABLE.has(String(field)))) {
      throw new QgpPolicyError(`qgp.lock lists fields from ${[...LOCKABLE].join(', ')}`);
    }
  }
  if (input.rules !== undefined) {
    if (input.rules === null || typeof input.rules !== 'object' || Array.isArray(input.rules)) {
      throw new QgpPolicyError('qgp.rules must map rule ids to error, warning, info, off or null');
    }
    for (const [id, value] of Object.entries(input.rules)) {
      if (!knownRule(id)) throw new QgpPolicyError(`qgp.rules names an unknown rule "${id}"`);
      if (
        value !== null &&
        !(typeof value === 'string' && [...SEVERITIES, 'off'].includes(value))
      ) {
        throw new QgpPolicyError(`qgp.rules["${id}"] must be error, warning, info, off or null`);
      }
    }
  }
  if (input.allow !== undefined) {
    if (!Array.isArray(input.allow) || input.allow.length > 200) {
      throw new QgpPolicyError('qgp.allow must be a list of at most 200 allowances');
    }
    for (const entry of input.allow) {
      const item = entry as Record<string, unknown>;
      if (item === null || typeof item !== 'object') {
        throw new QgpPolicyError('each qgp.allow entry must be an object');
      }
      for (const key of Object.keys(item)) {
        if (!['rule', 'path', 'nodeId', 'state', 'reason'].includes(key)) {
          throw new QgpPolicyError(`unknown qgp.allow field "${key}"`);
        }
      }
      if (typeof item.rule !== 'string' || !knownRule(item.rule)) {
        throw new QgpPolicyError(`qgp.allow names an unknown rule "${String(item.rule)}"`);
      }
      if (typeof item.reason !== 'string' || item.reason.trim().length < 3) {
        throw new QgpPolicyError('each qgp.allow entry needs a reason');
      }
      for (const key of ['path', 'nodeId', 'state']) {
        if (item[key] !== undefined && typeof item[key] !== 'string') {
          throw new QgpPolicyError(`qgp.allow ${key} must be a string`);
        }
      }
    }
  }
  if (input.states !== undefined) {
    const states = input.states as Record<string, unknown>;
    if (states === null || typeof states !== 'object' || Array.isArray(states)) {
      throw new QgpPolicyError('qgp.states must be an object');
    }
    for (const key of Object.keys(states)) {
      if (!STATE_FIELDS.has(key)) throw new QgpPolicyError(`unknown qgp.states field "${key}"`);
    }
    if (states.enabled !== undefined && typeof states.enabled !== 'boolean') {
      throw new QgpPolicyError('qgp.states.enabled must be a boolean');
    }
    boundedInt(states.max, 'max', 0, 200);
    boundedInt(states.maxPixels, 'maxPixels', 0, 200 * 1440 * 900);
    boundedInt(states.timeMs, 'timeMs', 0, 120_000);
    boundedInt(states.seed, 'seed', 0, 2 ** 31 - 1);
  }
  if (input.vision !== undefined) {
    const vision = input.vision as Record<string, unknown>;
    if (
      vision === null ||
      typeof vision !== 'object' ||
      Object.keys(vision).some((key) => key !== 'enabled') ||
      (vision.enabled !== undefined && typeof vision.enabled !== 'boolean')
    ) {
      throw new QgpPolicyError('qgp.vision takes only { enabled: boolean }');
    }
  }
  return input as QgpPolicyInput;
}

export interface QgpLayers {
  host?: QgpPolicyInput;
  project?: QgpPolicyInput;
  invocation?: QgpPolicyInput;
}

/** True when any layer asked for QGP at all. */
function requested(layers: QgpLayers): boolean {
  return [layers.host, layers.project, layers.invocation].some(
    (layer) => layer !== undefined && Object.keys(layer).length > 0,
  );
}

export interface QgpResolveOptions {
  /**
   * The project layer is a floor: the invocation may only tighten it. Set on
   * surfaces whose caller is not a trusted actor (MCP), so a tool argument
   * cannot turn a rule off, add an allowance or lower the threshold.
   */
  projectFloor?: boolean;
  /** A rule's registry severity, to tell a raised rule from a lowered one. Unknown: treated as error. */
  severityOf?: (id: string) => QgpSeverity | undefined;
}

/**
 * Resolve the layers into one policy. Throws `QgpPolicyError` when a lower
 * layer sets a field the host locked, weakens a gate the host locked
 * (`enforcement` or `failOn`), or, with `projectFloor`, weakens the project.
 */
export function resolveQgpPolicy(
  layers: QgpLayers,
  grant: QgpHostGrant = {},
  options: QgpResolveOptions = {},
): QgpPolicy {
  const resolved = resolveLayers(layers, grant);
  const severityOf = options.severityOf ?? (() => undefined);
  const locked = new Set(layers.host?.lock ?? []);
  if (locked.has('enforcement') || locked.has('failOn')) {
    // Khi host khóa cổng, mọi trường làm yếu cổng ở tầng dưới cũng bị khóa theo.
    const { invocation: _invocation, ...withProject } = layers;
    const { project: _project, ...hostOnly } = withProject;
    const steps: [QgpLayerName, QgpLayers, QgpLayers][] = [
      ['project', hostOnly, withProject],
      ['invocation', withProject, layers],
    ];
    for (const [name, upper, withLayer] of steps) {
      if (layers[name as 'project' | 'invocation'] === undefined) continue;
      const weaker = qgpWeakenings(
        resolveLayers(upper, grant),
        resolveLayers(withLayer, grant),
        severityOf,
      );
      if (weaker.length > 0) {
        throw new QgpPolicyError(
          `the host locked the QGP gate (enforcement/failOn); the ${name} layer may not weaken it: ${weaker.join(', ')}`,
        );
      }
    }
  }
  if (
    options.projectFloor === true &&
    layers.project !== undefined &&
    layers.invocation !== undefined
  ) {
    const { invocation: _invocation, ...upper } = layers;
    const weaker = qgpWeakenings(resolveLayers(upper, grant), resolved, severityOf);
    if (weaker.length > 0) {
      throw new QgpPolicyError(
        `the project QGP policy is a floor here; this call may only tighten it, not weaken ${weaker.join(', ')}`,
      );
    }
  }
  return resolved;
}

const LOOSENESS: Readonly<Record<QgpSeverity | 'off', number>> = {
  error: 0,
  warning: 1,
  info: 2,
  off: 3,
};

/**
 * The gate fields `after` weakens compared with `before`. Nothing weakens a
 * gate that is off. A rule is weaker when it is lowered or turned off, the
 * threshold when fewer severities block, and a profile when it drops the
 * browser preset, the rubric or state sampling.
 */
export function qgpWeakenings(
  before: QgpPolicy,
  after: QgpPolicy,
  severityOf: (id: string) => QgpSeverity | undefined = () => undefined,
): string[] {
  if (before.activation === 'off') return [];
  const out: string[] = [];
  if (after.activation === 'off') out.push('activation');
  if (before.enforcement === 'enforce' && after.enforcement === 'observe') out.push('enforcement');
  // failOn: error chỉ chặn lỗi, info chặn mọi mức; hạ về phía error là nới.
  if (LOOSENESS[after.failOn] < LOOSENESS[before.failOn]) out.push('failOn');
  if (
    (before.preset === 'publication' && after.preset === 'quick') ||
    (before.rubric !== undefined && after.rubric === undefined)
  ) {
    out.push('profile');
  }
  if (before.states.enabled && !after.states.enabled) out.push('states.enabled');
  const known = new Set(before.allow.map((entry) => canonicalJson(entry)));
  if (after.allow.some((entry) => !known.has(canonicalJson(entry)))) out.push('allow');
  for (const id of new Set([...Object.keys(before.rules), ...Object.keys(after.rules)])) {
    const base = severityOf(id) ?? 'error';
    const was = before.rules[id] ?? base;
    const now = after.rules[id] ?? base;
    if (LOOSENESS[now] > LOOSENESS[was]) out.push(`rules.${id}`);
  }
  return out;
}

function resolveLayers(layers: QgpLayers, grant: QgpHostGrant): QgpPolicy {
  const sources: QgpPolicy['sources'] = {};
  const notes: string[] = [];
  const locked = new Set(layers.host?.lock ?? []);
  const ordered = LAYER_ORDER.flatMap((name) => {
    const layer = name === 'foundation' ? undefined : layers[name];
    return layer === undefined ? [] : [{ name, layer }];
  });
  for (const { name, layer } of ordered) {
    if (name === 'host') continue;
    for (const field of Object.keys(layer)) {
      if (locked.has(field)) {
        throw new QgpPolicyError(`the host locked qgp.${field}; the ${name} layer may not set it`);
      }
    }
  }
  /** The value the highest layer set explicitly, and that layer. */
  const explicit = <K extends keyof QgpPolicyInput>(field: K) => {
    let found: { value: NonNullable<QgpPolicyInput[K]>; layer: QgpLayerName } | undefined;
    for (const { name, layer } of ordered) {
      const value = layer[field];
      if (value !== undefined)
        found = { value: value as NonNullable<QgpPolicyInput[K]>, layer: name };
    }
    return found;
  };
  const pick = <K extends 'activation' | 'enforcement' | 'strategy' | 'failOn' | 'profile'>(
    field: K,
    fallback: NonNullable<QgpPolicyInput[K]>,
  ): NonNullable<QgpPolicyInput[K]> => {
    const found = explicit(field);
    sources[field] = found?.layer ?? 'foundation';
    return found?.value ?? fallback;
  };

  const profile = pick('profile', QGP_FOUNDATION.profile);
  const defaults = QGP_PROFILE_DEFAULTS[profile];
  const activationFound = explicit('activation');
  const activation: QgpActivation = activationFound?.value ?? (requested(layers) ? 'on' : 'off');
  sources.activation = activationFound?.layer ?? (requested(layers) ? 'profile' : 'foundation');

  const rules: Record<string, QgpSeverity | 'off'> = {};
  for (const { name, layer } of ordered) {
    for (const [id, value] of Object.entries(layer.rules ?? {})) {
      if (value === null) {
        delete rules[id];
        notes.push(`${name} removed the setting for ${id}; it inherits again`);
      } else {
        rules[id] = value;
        sources[`rules.${id}`] = name;
      }
    }
  }
  const allow = ordered.flatMap(({ layer }) => layer.allow ?? []);

  const state = (key: keyof QgpStateBudget) => {
    let value: number | boolean | undefined;
    for (const { name, layer } of ordered) {
      const next = layer.states?.[key];
      if (next !== undefined) {
        value = next;
        sources[`states.${key}`] = name;
      }
    }
    return value;
  };
  const enabled = state('enabled');
  if (enabled === undefined) sources['states.enabled'] = 'profile';
  const states: QgpStateBudget = {
    enabled: (enabled as boolean | undefined) ?? defaults.states,
    max: (state('max') as number | undefined) ?? QGP_FOUNDATION.states.max,
    maxPixels: (state('maxPixels') as number | undefined) ?? QGP_FOUNDATION.states.maxPixels,
    timeMs: (state('timeMs') as number | undefined) ?? QGP_FOUNDATION.states.timeMs,
    seed: (state('seed') as number | undefined) ?? QGP_FOUNDATION.states.seed,
  };

  const visionAsk = explicit('vision');
  const visionRequested = visionAsk?.value.enabled === true;
  const visionGranted = visionRequested && grant.vision === true;
  if (visionRequested && !visionGranted) {
    notes.push(
      `vision was requested by the ${visionAsk?.layer} layer but the host has not granted it; it stays off`,
    );
  }
  const strategy = pick('strategy', QGP_FOUNDATION.strategy);
  if (visionGranted && strategy !== 'adaptive') {
    notes.push('vision is granted but runs only with strategy adaptive');
  }

  return {
    profile,
    activation,
    enforcement: pick('enforcement', QGP_FOUNDATION.enforcement),
    strategy,
    failOn: pick('failOn', QGP_FOUNDATION.failOn),
    preset: defaults.preset,
    ...(defaults.rubric === undefined ? {} : { rubric: defaults.rubric }),
    rules,
    allow,
    states,
    vision: { requested: visionRequested, granted: visionGranted && strategy === 'adaptive' },
    sources,
    notes,
  };
}

/** `sha256:` over the fields that change what a verdict means; sources and notes excluded. */
export function qgpPolicyDigest(policy: QgpPolicy): Promise<string> {
  const { sources: _sources, notes: _notes, ...meaning } = policy;
  return sha256(canonicalJson(meaning));
}
