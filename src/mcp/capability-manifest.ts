/**
 * The MCP capability manifest: a deterministic, hashable summary of the tool
 * contract one MCP surface serves.
 *
 * Each surface (the local stdio server, the hosted Worker) passes its own tool
 * list, the same array its `tools/list` answers from, so the manifest cannot
 * drift from what a client sees. A tool entry carries what a client depends
 * on: its name, a hash of its input schema, the version of its result shape,
 * the grant it needs and its hints. Descriptions are left out on purpose:
 * rewording one changes no contract.
 *
 * The Worker imports this module to report its own manifest hash at
 * `GET /v1/version`, so it uses only Web-standard APIs (`crypto.subtle`).
 */

import type { McpToolAnnotations, McpToolDefinition } from './mcp-tool-definitions.js';
import { skillEntry } from './skills/skill-methods.js';
import type { BundledSkill } from './skills/skill-types.js';

/**
 * Bump when the manifest's own shape changes. Version 2 added the skills a
 * surface serves over the Skills extension.
 */
export const CAPABILITY_MANIFEST_VERSION = 2;

/** The grant a tool call needs: none, or a bearer with the render grant. */
export type ToolAuth = 'none' | 'render';

/**
 * The version of each tool's result shape. Bump a tool's number when its
 * result changes incompatibly (a field removed, renamed or retyped), so a
 * deployed build serving the old shape reads as a contract mismatch. A tool
 * without an entry cannot be listed in a manifest.
 */
export const TOOL_RESULT_CONTRACTS: Readonly<Record<string, number>> = {
  catalog: 1,
  'search-catalog': 1,
  describe: 1,
  'search-icons': 1,
  'describe-icon': 1,
  'icon-packs': 1,
  motions: 1,
  recipes: 1,
  recipe: 1,
  validate: 1,
  repair: 1,
  patch: 1,
  'audit-motion': 1,
  'audit-ui': 1,
  compose: 1,
  render: 1,
  themes: 1,
  'artifact-export': 1,
  publish: 1,
  /** Listed only by `ak-render mcp --live`. */
  live: 1,
  destination: 1,
  /** Listed only where the hosted server enables persistent documents (staging). */
  document: 1,
};

/** One tool as the manifest records it. */
export interface ToolCapability {
  name: string;
  inputSchemaHash: string;
  resultContract: number;
  auth: ToolAuth;
  annotations: McpToolAnnotations;
}

/**
 * One skill a surface serves: its `SKILL.md` URI and a hash of its entry
 * (frontmatter plus every file's URI, digest and size), so an edited skill
 * changes the contract a deployed build reports.
 */
export interface SkillCapability {
  uri: string;
  entryHash: string;
}

/** One surface's tool contract and the hash that identifies it. */
export interface SurfaceCapabilities {
  /** sha256 over the protocol revisions, the tool entries and the skills, in order. */
  hash: string;
  protocolVersions: readonly string[];
  tools: ToolCapability[];
  skills: SkillCapability[];
}

/** A tool definition plus the grant it needs. */
export type CapabilityTool = McpToolDefinition & { readonly auth?: ToolAuth };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/** JSON with object keys sorted at every depth: equal values, equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/** `sha256:<hex>` of the UTF-8 text. */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0'));
  return `sha256:${hex.join('')}`;
}

/**
 * The manifest of one surface. A tool without a declared `auth` needs none;
 * a tool without a result-contract version is refused, so a new tool cannot
 * ship without one.
 */
export async function surfaceCapabilities(
  tools: readonly CapabilityTool[],
  protocolVersions: readonly string[],
  skills: readonly BundledSkill[] = [],
): Promise<SurfaceCapabilities> {
  const entries: ToolCapability[] = [];
  for (const tool of tools) {
    const resultContract = TOOL_RESULT_CONTRACTS[tool.name];
    if (resultContract === undefined) {
      throw new Error(`tool "${tool.name}" has no entry in TOOL_RESULT_CONTRACTS`);
    }
    entries.push({
      name: tool.name,
      inputSchemaHash: await sha256(canonicalJson(tool.inputSchema)),
      resultContract,
      auth: tool.auth ?? 'none',
      annotations: { ...tool.annotations },
    });
  }
  const served: SkillCapability[] = [];
  for (const skill of skills) {
    const entry = skillEntry(skill);
    served.push({ uri: entry.uri, entryHash: await sha256(canonicalJson(entry)) });
  }
  const hash = await sha256(canonicalJson({ protocolVersions, tools: entries, skills: served }));
  return { hash, protocolVersions: [...protocolVersions], tools: entries, skills: served };
}
