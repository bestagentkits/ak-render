/**
 * QGP options from CLI flags. The CLI operator is the trusted host: it reads
 * the project layer (`--qgp-config`, else `ak-render.qgp.json` in the working
 * directory), the invocation layer (`--qgp`), a previous report for reuse
 * (`--qgp-previous`) and an override with its actor and reason. It grants no
 * vision: the CLI has no vision evaluator.
 *
 * `AK_RENDER_QGP_KEY` (at least 32 characters) is the host key that seals
 * receipts. Without it no previous report is reused under `enforce`, because
 * an unsealed report proves nothing about who wrote it.
 */

import { readFileSync } from 'node:fs';
import type { UiQgpOptions } from './qgp-audit.js';
import { QgpPolicyError, qgpShorthand } from './qgp-policy.js';
import { readQgpProjectPolicy } from './qgp-project-file.js';
import { checkQgpSealKey } from './qgp-seal.js';

/** Environment variable holding the host key that seals receipts. Never printed. */
export const QGP_KEY_ENV = 'AK_RENDER_QGP_KEY';

export interface QgpCliFlags {
  qgp?: string;
  qgpConfig?: string;
  qgpPrevious?: string;
  qgpOverrideBy?: string;
  qgpOverrideReason?: string;
  failOn?: string;
}

/** `--qgp` takes a shorthand or a JSON policy object. */
function invocationOf(value: string): unknown {
  if (!value.trimStart().startsWith('{')) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new QgpPolicyError('--qgp is neither a shorthand nor a JSON policy object');
  }
}

/** Build the options, or undefined when no flag or project file asks for QGP. Throws `QgpPolicyError`. */
export function qgpCliOptions(
  flags: QgpCliFlags,
  cwd: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): UiQgpOptions | undefined {
  const project = readQgpProjectPolicy(cwd, flags.qgpConfig);
  let invocation = flags.qgp === undefined ? undefined : invocationOf(flags.qgp);
  if (invocation === undefined && project === undefined) {
    if (flags.qgpPrevious !== undefined || flags.qgpOverrideBy !== undefined) {
      throw new QgpPolicyError(
        '--qgp-previous and --qgp-override-by need --qgp or a project QGP policy',
      );
    }
    return undefined;
  }
  // `--fail-on` keeps its meaning: it is the threshold unless the policy sets one.
  if (flags.failOn !== undefined && flags.failOn !== 'none') {
    const layer =
      typeof invocation === 'string'
        ? { ...qgpShorthand(invocation) }
        : ((invocation ?? {}) as Record<string, unknown>);
    if (layer.failOn === undefined) invocation = { ...layer, failOn: flags.failOn };
  }
  let previous: unknown;
  if (flags.qgpPrevious !== undefined) {
    try {
      previous = JSON.parse(readFileSync(flags.qgpPrevious, 'utf8')) as unknown;
    } catch (error) {
      throw new QgpPolicyError(
        `cannot read --qgp-previous ${flags.qgpPrevious}: ${(error as Error).message}`,
      );
    }
  }
  if ((flags.qgpOverrideBy === undefined) !== (flags.qgpOverrideReason === undefined)) {
    throw new QgpPolicyError('--qgp-override-by and --qgp-override-reason go together');
  }
  const receiptKey = env[QGP_KEY_ENV] === '' ? undefined : env[QGP_KEY_ENV];
  if (receiptKey !== undefined) checkQgpSealKey(receiptKey);
  return {
    ...(invocation === undefined ? {} : { invocation }),
    ...(project === undefined ? {} : { project }),
    site: 'local',
    ...(receiptKey === undefined ? {} : { receiptKey }),
    ...(previous === undefined ? {} : { previous }),
    ...(flags.qgpOverrideBy === undefined || flags.qgpOverrideReason === undefined
      ? {}
      : { override: { actor: flags.qgpOverrideBy, reason: flags.qgpOverrideReason } }),
  };
}
