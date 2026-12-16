import { describe, expect, it } from 'vitest';
import { knownUiRule, resolveUiQgpPolicy } from '../../src/quality/qgp-audit.js';
import {
  checkQgpLayer,
  QgpPolicyError,
  qgpPolicyDigest,
  resolveQgpPolicy,
} from '../../src/quality/qgp-policy.js';

const layer = (raw: unknown, name: 'host' | 'project' | 'invocation' = 'invocation') =>
  checkQgpLayer(raw, name, knownUiRule);

describe('QGP policy resolver', () => {
  it('is off with no layer, so a plain audit is unchanged', () => {
    const policy = resolveQgpPolicy({});
    expect(policy.activation).toBe('off');
    expect(policy.sources.activation).toBe('foundation');
  });

  it('turns on when any layer asks, and keeps activation, enforcement and strategy separate', () => {
    const policy = resolveUiQgpPolicy({ invocation: 'publication' });
    expect(policy).toMatchObject({
      activation: 'on',
      enforcement: 'observe',
      strategy: 'deterministic',
      profile: 'publication',
      preset: 'publication',
    });
    expect(resolveUiQgpPolicy({ invocation: 'enforce' })).toMatchObject({
      activation: 'on',
      enforcement: 'enforce',
      profile: 'quick',
    });
  });

  it('keeps an explicit project opt-out through a later profile or preset change', () => {
    const project = { activation: 'off', rules: { 'ui/wide-table': 'off' } };
    for (const invocation of ['publication', 'editorial', 'motion-state', { profile: 'custom' }]) {
      const policy = resolveUiQgpPolicy({ project, invocation });
      expect(policy.activation, JSON.stringify(invocation)).toBe('off');
      expect(policy.rules['ui/wide-table']).toBe('off');
      expect(policy.sources.activation).toBe('project');
    }
    // Only an explicit field at a later layer changes it.
    expect(resolveUiQgpPolicy({ project, invocation: 'observe' }).activation).toBe('on');
  });

  it('tells unset (inherit), explicit off and remove (null) apart', () => {
    const inherit = resolveUiQgpPolicy({
      project: { rules: { 'ui/wide-table': 'off' } },
      invocation: {},
    });
    expect(inherit.rules['ui/wide-table']).toBe('off');
    const removed = resolveUiQgpPolicy({
      project: { rules: { 'ui/wide-table': 'off' } },
      invocation: { rules: { 'ui/wide-table': null } },
    });
    expect(removed.rules).not.toHaveProperty('ui/wide-table');
    expect(removed.notes.join(' ')).toContain('removed the setting for ui/wide-table');
    const raised = resolveUiQgpPolicy({ invocation: { rules: { 'ui/wide-table': 'error' } } });
    expect(raised.rules['ui/wide-table']).toBe('error');
  });

  it('refuses a lower layer that sets a field the host locked', () => {
    expect(() =>
      resolveUiQgpPolicy({
        host: { enforcement: 'enforce', lock: ['enforcement'] },
        project: { enforcement: 'observe' },
      }),
    ).toThrow(/locked qgp.enforcement/u);
    expect(() => layer({ lock: ['rules'] }, 'project')).toThrow(/only the host layer/u);
  });

  it('never lets a project or an invocation grant vision, uploads or a paid model', () => {
    const asked = resolveUiQgpPolicy({
      project: { vision: { enabled: true }, strategy: 'adaptive' },
      invocation: { vision: { enabled: true } },
    });
    expect(asked.vision).toEqual({ requested: true, granted: false });
    expect(asked.notes.join(' ')).toContain('has not granted it');
    const granted = resolveUiQgpPolicy({
      invocation: { vision: { enabled: true }, strategy: 'adaptive' },
      grant: { vision: true },
    });
    expect(granted.vision).toEqual({ requested: true, granted: true });
    // A grant without the adaptive strategy still runs nothing.
    const direct = resolveUiQgpPolicy({
      invocation: { vision: { enabled: true } },
      grant: { vision: true },
    });
    expect(direct.vision.granted).toBe(false);
  });

  it('fails loudly on unknown fields, rules, shorthands and bad values in every mode', () => {
    expect(() => layer({ enforcment: 'enforce' })).toThrow(QgpPolicyError);
    expect(() => layer({ rules: { 'ui/made-up': 'off' } })).toThrow(/unknown rule/u);
    expect(() => layer('strict')).toThrow(/must be off, on, observe, enforce/u);
    expect(() => layer({ failOn: 'fatal' })).toThrow(/failOn/u);
    expect(() => layer({ states: { max: 10_000 } })).toThrow(/states.max/u);
    expect(() => layer({ allow: [{ rule: 'ui/state-overflow' }] })).toThrow(/needs a reason/u);
    expect(() => layer({ vision: { enabled: true, provider: 'x' } })).toThrow(/vision/u);
    expect(() =>
      layer({ enforcement: 'enforce', activation: 'off', profile: 'custom' }),
    ).not.toThrow();
  });

  it('digests only what changes a verdict, the same way every time', async () => {
    const a = resolveUiQgpPolicy({ invocation: 'enforce' });
    const b = resolveUiQgpPolicy({ project: { enforcement: 'enforce' } });
    expect(await qgpPolicyDigest(a)).toBe(await qgpPolicyDigest(b));
    const c = resolveUiQgpPolicy({ invocation: { enforcement: 'enforce', failOn: 'warning' } });
    expect(await qgpPolicyDigest(c)).not.toBe(await qgpPolicyDigest(a));
  });

  it('lets a profile set state sampling only where no layer set it', () => {
    expect(resolveUiQgpPolicy({ invocation: 'motion-state' }).states.enabled).toBe(true);
    expect(
      resolveUiQgpPolicy({ project: { states: { enabled: false } }, invocation: 'motion-state' })
        .states.enabled,
    ).toBe(false);
  });
});
