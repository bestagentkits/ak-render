/**
 * Local export destinations on the command line:
 *
 *   ak-render publish <input> --destination <dir> --path <path> [--visibility public] [--base-url <url>]
 *   ak-render destination versions|rollback [version]|visibility <private|public>|revoke [version]
 *       --destination <dir> --path <path> [--base-url <url>] [--json]
 *
 * The folder keeps every version under `<path>/_v/` and, while a path is
 * public, its current version at `<path>/index.html`, so syncing the folder to
 * any static host gives stable report URLs. Answers are receipts and version
 * lists, never page bytes.
 */

import type { DestinationAccess } from './publish/destination/destination.js';
import {
  createFileDestinationBackend,
  LOCAL_SUBJECT,
  localDestinationPolicy,
} from './publish/destination/destination-file-backend.js';
import {
  listVersions,
  type PathState,
  revoke,
  rollback,
  setVisibility,
} from './publish/destination/destination-operations.js';
import { createDestinationStore } from './publish/destination/destination-store.js';
import type { PublishFailureInit } from './publish/publish-failure.js';
import { publishFailure } from './publish/publish-failure.js';
import type { PublishStore } from './publish/publish-types.js';

export interface DestinationFlags {
  json: boolean;
  destination?: string;
  path?: string;
  baseUrl?: string;
}

export const DESTINATION_USAGE =
  'ak-render destination <versions|rollback [version]|visibility <private|public>|revoke [version]> --destination <dir> --path <path> [--base-url <url>] [--json]';

function checkBaseUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? undefined
      : '--base-url must be an http(s) URL';
  } catch {
    return '--base-url must be an http(s) URL';
  }
}

/** The access a local command runs with, or a usage error. */
export function localAccess(flags: DestinationFlags): DestinationAccess | string {
  if (flags.destination === undefined) return '--destination <dir> is required';
  const problem = checkBaseUrl(flags.baseUrl);
  if (problem !== undefined) return problem;
  return {
    backend: createFileDestinationBackend(flags.destination),
    policy: localDestinationPolicy({
      dir: flags.destination,
      ...(flags.baseUrl === undefined ? {} : { baseUrl: flags.baseUrl }),
    }),
    subject: LOCAL_SUBJECT,
  };
}

/** A publish store for `publish --destination`, or the refusal as a typed failure. */
export async function localDestinationStore(
  flags: DestinationFlags,
): Promise<
  { ok: true; store: PublishStore } | { ok: false; failure: PublishFailureInit } | string
> {
  const access = localAccess(flags);
  if (typeof access === 'string') return access;
  if (flags.path === undefined) return '--path <path> is required with --destination';
  return createDestinationStore({ ...access, path: flags.path });
}

function stateLines(state: PathState): string {
  const lines = [
    `${state.path}: ${state.visibility}, serving ${state.version}${state.revoked === undefined ? '' : ` (revoked ${state.revoked.version ?? 'path'})`}`,
    `  ${state.canonicalUrl}`,
  ];
  for (const entry of state.versions) {
    lines.push(
      `  ${entry.current ? '*' : ' '} ${entry.version} ${entry.publishedAt}${entry.expiresAt === undefined ? '' : ` expires ${entry.expiresAt}`}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

export async function runDestinationCommand(
  args: readonly string[],
  flags: DestinationFlags,
  io: { stdout: (text: string) => void; stderr: (text: string) => void },
): Promise<number> {
  const [action, argument, ...extra] = args;
  const access = localAccess(flags);
  const usage = (problem: string) => {
    io.stderr(`ak-render: ${problem}\nusage: ${DESTINATION_USAGE}\n`);
    return 2;
  };
  if (typeof access === 'string') return usage(access);
  if (flags.path === undefined) return usage('--path <path> is required');
  if (extra.length > 0) return usage('too many arguments');
  let outcome: Awaited<ReturnType<typeof listVersions>>;
  if (action === 'versions' && argument === undefined)
    outcome = await listVersions(access, flags.path);
  else if (action === 'rollback') outcome = await rollback(access, flags.path, argument);
  else if (action === 'visibility' && argument !== undefined) {
    outcome = await setVisibility(access, flags.path, argument);
  } else if (action === 'revoke') outcome = await revoke(access, flags.path, argument);
  else return usage(`unknown destination action ${JSON.stringify(action ?? '')}`);
  if (!outcome.ok) {
    const failure = publishFailure(outcome.failure);
    if (flags.json) io.stdout(`${JSON.stringify({ ok: false, failure }, null, 2)}\n`);
    else io.stderr(`ak-render: ${failure.code}: ${failure.message}\n  ${failure.remediation}\n`);
    return 1;
  }
  io.stdout(
    flags.json
      ? `${JSON.stringify({ ok: true, ...outcome.value }, null, 2)}\n`
      : stateLines(outcome.value),
  );
  return 0;
}
