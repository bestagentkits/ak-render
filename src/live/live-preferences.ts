/**
 * The two live opt-outs and how their inputs combine.
 *
 * Live preview (`live`) and preview motion (`motion`) are separate switches.
 * Inside a live-capable workflow both default on; outside one (the plain
 * CLI, the default stdio MCP server, an offline saved page) live does not
 * exist, so there is nothing to opt out of.
 *
 * Precedence, the same for both switches:
 *
 * 1. Policy wins over everything. A denied network turns live off; a reader's
 *    reduced-motion setting or a theme `motion-policy` of `none` turns motion
 *    off. No preference or request can turn either back on.
 * 2. Any opt-out wins over any opt-in. A saved `false` cannot be overridden by
 *    a request's `true`, and a request's `false` overrides a saved `true`.
 *    Turning a feature off is always one action and never needs an account.
 * 3. Otherwise the product default (on) applies.
 *
 * So the effective value is `default AND saved AND requested AND policy`, and
 * the source reported is the first input, in policy, request, saved order,
 * that said no.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import type { LiveToggles, PreferenceSource } from './live-contract.js';

/** A stored per-user preference. Absent fields mean "no preference saved". */
export interface SavedLivePreferences {
  live?: boolean;
  motion?: boolean;
}

/** Policy that overrides every preference. */
export interface LivePolicy {
  /** The workflow may not open a network transport (offline mode, network denied). */
  networkDenied?: boolean;
  /** The reader asked for reduced motion, or the theme's motion-policy is `none`. */
  motionDenied?: boolean;
}

export interface LivePreferenceInput {
  saved?: SavedLivePreferences | undefined;
  requested?: Partial<LiveToggles>;
  policy?: LivePolicy | undefined;
}

export interface EffectivePreference {
  enabled: boolean;
  source: PreferenceSource;
}

export interface EffectiveLivePreferences {
  live: EffectivePreference;
  motion: EffectivePreference;
}

/** The product default inside a live-capable workflow: both on. */
export const LIVE_DEFAULTS: LiveToggles = { live: true, motion: true };

function resolveOne(
  key: keyof LiveToggles,
  input: LivePreferenceInput,
  policyDenied: boolean,
): EffectivePreference {
  if (policyDenied) return { enabled: false, source: 'policy' };
  if (input.requested?.[key] === false) return { enabled: false, source: 'request' };
  if (input.saved?.[key] === false) return { enabled: false, source: 'saved' };
  if (input.requested?.[key] === true) return { enabled: true, source: 'request' };
  if (input.saved?.[key] === true) return { enabled: true, source: 'saved' };
  return { enabled: LIVE_DEFAULTS[key], source: 'default' };
}

/** Combine product default, saved preference, request and policy. */
export function resolveLivePreferences(input: LivePreferenceInput = {}): EffectiveLivePreferences {
  return {
    live: resolveOne('live', input, input.policy?.networkDenied === true),
    motion: resolveOne('motion', input, input.policy?.motionDenied === true),
  };
}

/** Check a saved-preference body: only the two booleans, nothing else. */
export function parseSavedPreferences(
  value: unknown,
): { ok: true; saved: SavedLivePreferences } | { ok: false; message: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, message: 'preferences must be an object with live and/or motion' };
  }
  const saved: SavedLivePreferences = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key !== 'live' && key !== 'motion') {
      return { ok: false, message: `unknown preference "${key}"; use live or motion` };
    }
    if (entry === null) continue;
    if (typeof entry !== 'boolean') return { ok: false, message: `"${key}" must be a boolean` };
    saved[key] = entry;
  }
  return { ok: true, saved };
}
