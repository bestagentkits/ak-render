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
import { type RemoteVersion, remoteTools, remoteVersion } from './remote-mcp-endpoint.js';

const cached = new Map<string, Promise<SurfaceCapabilities>>();

/**
 * The remote surface's manifest: `remote` in the committed manifest, or
 * `remoteDocuments` where documents are switched on. Static per deploy, so
 * computed once per isolate.
 */
export function remoteCapabilities(env: Pick<Env, 'DOCUMENTS_ENABLED'> = {}): Promise<SurfaceCapabilities> {
  const tools = remoteTools(env);
  const key = tools.map((tool) => tool.name).join(',');
  let manifest = cached.get(key);
  if (manifest === undefined) {
    manifest = surfaceCapabilities(tools, remoteVersion({}).protocolVersions, SERVED_SKILLS);
    cached.set(key, manifest);
  }
  return manifest;
}

/** `GET /v1/version`: the deployed build and the hash of the contract it serves. */
export interface DeployedVersion extends RemoteVersion {
  capabilityManifestVersion: number;
  toolManifestHash: string;
}

export async function deployedVersion(
  env: Pick<Env, 'BUILD_SHA' | 'DOCUMENTS_ENABLED'>,
): Promise<DeployedVersion> {
  return {
    ...remoteVersion(env),
    capabilityManifestVersion: CAPABILITY_MANIFEST_VERSION,
    toolManifestHash: (await remoteCapabilities(env)).hash,
  };
}

/** `GET /v1/capabilities`: the build plus the remote surface's manifest. */
export async function deployedCapabilities(env: Pick<Env, 'BUILD_SHA' | 'DOCUMENTS_ENABLED'>) {
  const { name, version, build } = remoteVersion(env);
  return {
    name,
    version,
    build,
    capabilityManifestVersion: CAPABILITY_MANIFEST_VERSION,
    ...(await remoteCapabilities(env)),
  };
}
