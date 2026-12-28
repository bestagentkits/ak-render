/**
 * The committed Cloudflare configuration agrees with the code that relies on it:
 * every rate-limit class the worker reads has a binding with the documented
 * limit, and the R2 lifecycle rules outlive the expiry the worker enforces.
 */

import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_TTL_SECONDS,
  RATE_LIMITS,
  RATE_WINDOW_SECONDS,
  type RateLimitKey,
  retentionDays,
} from '../../apps/cloud/src/config.js';
import { destinationsOf } from '../../apps/cloud/src/destinations.js';
import { RATE_LIMIT_BINDINGS } from '../../apps/cloud/src/rate-limit.js';
import { LIVE_LIMITS } from '../../src/live/live-contract.js';

const ROOT = new URL('../../apps/cloud/', import.meta.url);

interface RateLimitEntry {
  name: string;
  namespace_id: string;
  simple: { limit: number; period: number };
}

interface WranglerConfig {
  env: { staging: Omit<WranglerConfig, 'env'> };
  r2_buckets?: { binding: string; bucket_name: string }[];
  vars: Record<string, string>;
  ratelimits: RateLimitEntry[];
  kv_namespaces?: unknown[];
  durable_objects?: { bindings: { name: string; class_name: string }[] };
  migrations?: { tag: string; new_sqlite_classes?: string[] }[];
}

interface LifecycleRule {
  id: string;
  enabled: boolean;
  conditions: { prefix?: string };
  deleteObjectsTransition?: { condition: { type: string; maxAge: number } };
}

function wrangler(): WranglerConfig {
  const path = new URL('wrangler.jsonc', ROOT);
  // TypeScript's JSONC reader handles the comments wrangler.jsonc carries.
  const parsed = ts.parseConfigFileTextToJson(path.pathname, readFileSync(path, 'utf8'));
  if (parsed.error !== undefined) throw new Error('wrangler.jsonc does not parse');
  return parsed.config as WranglerConfig;
}

const DAY_SECONDS = 24 * 60 * 60;

describe('cloud deploy config', () => {
  it('declares one rate-limit binding per class with the limits config.ts documents', () => {
    const { ratelimits, kv_namespaces } = wrangler();
    const byName = new Map(ratelimits.map((entry) => [entry.name, entry]));
    for (const [key, binding] of Object.entries(RATE_LIMIT_BINDINGS)) {
      const entry = byName.get(binding);
      expect(entry, binding).toBeDefined();
      expect(entry?.simple).toEqual({
        limit: RATE_LIMITS[key as RateLimitKey],
        period: RATE_WINDOW_SECONDS,
      });
      expect(entry?.namespace_id).toMatch(/^[1-9][0-9]*$/u);
    }
    expect(ratelimits).toHaveLength(Object.keys(RATE_LIMIT_BINDINGS).length);
    const ids = ratelimits.map((entry) => entry.namespace_id);
    expect(new Set(ids).size).toBe(ids.length);
    // The KV fixed-window limiter is gone; nothing reads a KV namespace.
    expect(kv_namespaces).toBeUndefined();
  });

  it('preserves the live migrations and adds both document classes in each deployment', async () => {
    const config = wrangler();
    for (const deployment of [config, config.env.staging]) {
      expect(deployment.durable_objects?.bindings).toEqual([
        { name: 'LIVE_SESSIONS', class_name: 'LiveSessionObject' },
        { name: 'LIVE_OWNERS', class_name: 'LiveOwnerObject' },
        { name: 'DOCUMENTS', class_name: 'DocumentObject' },
        { name: 'DOCUMENT_OWNERS', class_name: 'DocumentOwnerObject' },
      ]);
      expect(deployment.migrations).toEqual([
        { tag: 'v1-live-sessions', new_sqlite_classes: ['LiveSessionObject'] },
        { tag: 'v2-live-owners', new_sqlite_classes: ['LiveOwnerObject'] },
        { tag: 'v3-documents', new_sqlite_classes: ['DocumentObject', 'DocumentOwnerObject'] },
      ]);
    }
    const worker = await import('../../apps/cloud/src/index.js');
    expect(typeof worker.LiveSessionObject).toBe('function');
    expect(typeof worker.LiveOwnerObject).toBe('function');
    expect(typeof worker.DocumentObject).toBe('function');
    expect(typeof worker.DocumentOwnerObject).toBe('function');
  });

  it.each([
    ['production', '', 'agentkit.best'],
    ['staging', '-staging', 'staging.agentkit.best'],
  ])(
    'enables documents and reports with isolated %s storage and membership',
    (name, suffix, host) => {
      const config = wrangler();
      const deployment = name === 'production' ? config : config.env.staging;
      expect(deployment.vars.DOCUMENTS_ENABLED).toBe('1');
      expect(deployment.vars.WORKSPACE_MEMBERSHIP_URL).toBe(
        `https://${host}/api/agentkit/workspaces`,
      );
      expect(deployment.vars.WORKSPACE_MEMBERSHIP_SECRET).toBeUndefined();
      expect(deployment.r2_buckets).toEqual([
        { binding: 'RENDER_SHARES', bucket_name: `ak-render-shares${suffix}` },
        { binding: 'LIVE_MEDIA', bucket_name: `ak-render-live-media${suffix}` },
        { binding: 'DOCUMENT_BODIES', bucket_name: `ak-render-documents${suffix}` },
        { binding: 'REPORTS', bucket_name: `ak-render-reports${suffix}` },
      ]);
      expect(destinationsOf(deployment.vars)).toEqual({
        ok: true,
        destinations: [
          {
            name: 'reports',
            bucket: 'REPORTS',
            visibilities: ['private', 'public'],
            keepVersions: 10,
          },
        ],
      });
    },
  );

  it('expires abandoned live media after the longest possible live session', () => {
    const { rules } = JSON.parse(
      readFileSync(new URL('r2-live-media-lifecycle.json', ROOT), 'utf8'),
    ) as {
      rules: LifecycleRule[];
    };
    const rule = rules.find((entry) => entry.enabled && entry.conditions.prefix === 'live-media/');
    expect(rule?.deleteObjectsTransition?.condition).toEqual({ type: 'Age', maxAge: DAY_SECONDS });
    expect(DAY_SECONDS).toBeGreaterThan(LIVE_LIMITS.ttlSeconds);
  });

  it('expires R2 objects by lifecycle rule after the worker stops serving them', () => {
    const { rules } = JSON.parse(readFileSync(new URL('r2-lifecycle.json', ROOT), 'utf8')) as {
      rules: LifecycleRule[];
    };
    const expiry = (prefix: string) =>
      rules.find((rule) => rule.enabled && rule.conditions.prefix === prefix)
        ?.deleteObjectsTransition?.condition;

    // Lifecycle ages are whole days, so the artifact rule is one day.
    expect(expiry('artifact/')).toEqual({ type: 'Age', maxAge: DAY_SECONDS });
    expect(DAY_SECONDS).toBeGreaterThan(ARTIFACT_TTL_SECONDS);

    // Shares: the configured retention plus one day of slack.
    const days = retentionDays(wrangler().vars);
    expect(expiry('share/')).toEqual({ type: 'Age', maxAge: (days + 1) * DAY_SECONDS });
  });
});
