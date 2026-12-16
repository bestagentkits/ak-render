/**
 * What the deployed Worker says about its own tool contract.
 *
 * `GET /v1/version` adds `toolManifestHash`, the hash of the remote surface's
 * capability manifest, and `GET /v1/capabilities` returns that manifest. Both
 * are computed from `REMOTE_TOOLS`, the array `tools/list` answers from, and
 * the skills `/mcp` serves, with
 * the same function `pnpm capabilities:generate` runs, so a release-readiness
 * check can compare the committed manifest with production without a bearer.
 * Nothing here is secret: tool names, schema hashes and grant names only.
 */

import {
  CAPABILITY_MANIFEST_VERSION,
  type SurfaceCapabilities,
  surfaceCapabilities,
} from '../../../src/mcp/capability-manifest.js';
import { SERVED_SKILLS } from '../../../src/mcp/skills/skill-methods.js';
import type { Env } from './bindings.js';
import { REMOTE_TOOLS, type RemoteVersion, remoteVersion } from './remote-mcp-endpoint.js';

let cached: Promise<SurfaceCapabilities> | undefined;

/** The remote surface's manifest. Static per deploy, so computed once per isolate. */
export function remoteCapabilities(): Promise<SurfaceCapabilities> {
  cached ??= surfaceCapabilities(
    REMOTE_TOOLS,
    remoteVersion({}).protocolVersions,
    SERVED_SKILLS,
  );
  return cached;
}

/** `GET /v1/version`: the deployed build and the hash of the contract it serves. */
export interface DeployedVersion extends RemoteVersion {
  capabilityManifestVersion: number;
  toolManifestHash: string;
}

export async function deployedVersion(env: Pick<Env, 'BUILD_SHA'>): Promise<DeployedVersion> {
  return {
    ...remoteVersion(env),
    capabilityManifestVersion: CAPABILITY_MANIFEST_VERSION,
    toolManifestHash: (await remoteCapabilities()).hash,
  };
}

/** `GET /v1/capabilities`: the build plus the remote surface's manifest. */
export async function deployedCapabilities(env: Pick<Env, 'BUILD_SHA'>) {
  const { name, version, build } = remoteVersion(env);
  return {
    name,
    version,
    build,
    capabilityManifestVersion: CAPABILITY_MANIFEST_VERSION,
    ...(await remoteCapabilities()),
  };
}
