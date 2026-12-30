/**
 * The capability manifest is generated from the tool registries the servers
 * answer `tools/list` from, the Worker reports the same hash, and each remote
 * tool's declared grant is the one its call enforces.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authenticate } from '../../apps/cloud/src/auth.js';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { REMOTE_DOCUMENT_TOOLS, REMOTE_TOOLS } from '../../apps/cloud/src/remote-mcp-endpoint.js';
import { VIEW_CAPABILITY, VIEW_TEMPLATE, VIEW_URI } from '../../src/mcp/apps/mcp-app-view.js';
import {
  CAPABILITY_MANIFEST_VERSION,
  canonicalJson,
  RESOURCE_ERROR_CODES,
  sha256,
  surfaceCapabilities,
  TOOL_RESULT_CONTRACTS,
} from '../../src/mcp/capability-manifest.js';
import { LOCAL_LIVE_TOOLS, LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { SUPPORTED_VERSIONS } from '../../src/mcp/mcp-protocol.js';
import { READ_ONLY } from '../../src/mcp/mcp-tool-definitions.js';
import { REMOTE_SKILLS, SERVED_SKILLS } from '../../src/mcp/skills/skill-methods.js';
import type { BundledSkill } from '../../src/mcp/skills/skill-types.js';
import { harness, ORIGIN, SPEC } from './support/cloud-worker-harness.js';

interface CommittedManifest {
  manifestVersion: number;
  package: { name: string; version: string };
  surfaces: Record<
    'stdio' | 'remote' | 'remoteDocuments',
    Awaited<ReturnType<typeof surfaceCapabilities>>
  >;
  clients: Record<string, { surface: string; tools: string[]; hidden: unknown[] }>;
}

const committed = JSON.parse(
  readFileSync(new URL('../../schema/mcp-capabilities.json', import.meta.url), 'utf8'),
) as CommittedManifest;

const SKILL: BundledSkill = {
  name: 'demo',
  frontmatter: { name: 'demo', description: 'A demo skill' },
  files: [
    {
      path: 'SKILL.md',
      mimeType: 'text/markdown',
      digest: `sha256:${'a'.repeat(64)}`,
      size: 10,
      text: '0123456789',
    },
  ],
};

const TOOL = {
  name: 'catalog',
  description: 'ignored by the manifest',
  inputSchema: { type: 'object', properties: { b: { type: 'string' }, a: { type: 'number' } } },
  annotations: READ_ONLY,
};

describe('capability manifest', () => {
  it('serializes canonically: sorted keys at every depth, undefined dropped', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: undefined }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"z":1}]},"b":1}',
    );
  });

  it('hashes a surface deterministically and ignores descriptions', async () => {
    const first = await surfaceCapabilities([TOOL], ['2025-11-25']);
    const reworded = await surfaceCapabilities(
      [{ ...TOOL, description: 'new words' }],
      ['2025-11-25'],
    );
    expect(reworded).toEqual(first);
    expect(first.hash).toMatch(/^sha256:[0-9a-f]{64}$/u);
    expect(first.tools[0]).toEqual({
      name: 'catalog',
      inputSchemaHash: await sha256(canonicalJson(TOOL.inputSchema)),
      resultContract: 1,
      auth: 'none',
      annotations: READ_ONLY,
    });
  });

  it('changes the hash with a schema, grant, hint or protocol revision change', async () => {
    const base = (await surfaceCapabilities([TOOL], ['2025-11-25'])).hash;
    const variants = [
      surfaceCapabilities([{ ...TOOL, inputSchema: { type: 'object' } }], ['2025-11-25']),
      surfaceCapabilities([{ ...TOOL, auth: 'render' }], ['2025-11-25']),
      surfaceCapabilities(
        [{ ...TOOL, annotations: { ...READ_ONLY, openWorldHint: true } }],
        ['2025-11-25'],
      ),
      surfaceCapabilities([TOOL], ['2026-07-28', '2025-11-25']),
      surfaceCapabilities([TOOL], ['2025-11-25'], [SKILL]),
    ];
    for (const variant of await Promise.all(variants)) expect(variant.hash).not.toBe(base);
  });

  it('changes the hash when a served skill file changes', async () => {
    const base = (await surfaceCapabilities([TOOL], ['2025-11-25'], [SKILL])).hash;
    const file = SKILL.files[0] as BundledSkill['files'][number];
    const edited: BundledSkill = {
      ...SKILL,
      files: [{ ...file, digest: `sha256:${'0'.repeat(64)}`, size: file.size + 1 }],
    };
    const surface = await surfaceCapabilities([TOOL], ['2025-11-25'], [edited]);
    expect(surface.skills).toEqual([
      { uri: 'skill://demo/SKILL.md', entryHash: expect.stringMatching(/^sha256:/u) },
    ]);
    expect(surface.hash).not.toBe(base);
  });

  it('hashes views only when a surface ships one', async () => {
    const without = await surfaceCapabilities([TOOL], ['2025-11-25']);
    expect(without.views).toBeUndefined();
    expect(await surfaceCapabilities([TOOL], ['2025-11-25'], [], [])).toEqual(without);
    const withView = await surfaceCapabilities([TOOL], ['2025-11-25'], [], [VIEW_CAPABILITY]);
    expect(withView.views).toEqual([VIEW_CAPABILITY]);
    expect(withView.hash).not.toBe(without.hash);
  });

  it('refuses a tool without a declared result contract', async () => {
    await expect(surfaceCapabilities([{ ...TOOL, name: 'no-such-tool' }], [])).rejects.toThrow(
      /TOOL_RESULT_CONTRACTS/u,
    );
  });

  it('declares a result contract for exactly the tools some surface serves', () => {
    // `mcp --live` serves LOCAL_TOOLS plus `live`, so it is the widest stdio surface.
    const served = new Set(
      [...LOCAL_LIVE_TOOLS, ...REMOTE_TOOLS, ...REMOTE_DOCUMENT_TOOLS].map((tool) => tool.name),
    );
    expect(new Set(Object.keys(TOOL_RESULT_CONTRACTS))).toEqual(served);
  });

  it('is committed in step with both registries', async () => {
    expect(committed.manifestVersion).toBe(CAPABILITY_MANIFEST_VERSION);
    expect(committed.surfaces.stdio).toEqual(
      await surfaceCapabilities(LOCAL_TOOLS, SUPPORTED_VERSIONS, SERVED_SKILLS, [VIEW_CAPABILITY]),
    );
    // The MCP App view ships on stdio only (behind its flag), with the template's digest.
    expect(committed.surfaces.stdio.views).toEqual([
      expect.objectContaining({
        uri: VIEW_URI,
        sha256: VIEW_TEMPLATE.sha256,
        errorCodes: [RESOURCE_ERROR_CODES.renderExpired],
      }),
    ]);
    expect(committed.surfaces.remote.views).toBeUndefined();
    expect(committed.surfaces.remote).toEqual(
      await surfaceCapabilities(REMOTE_TOOLS, SUPPORTED_VERSIONS, REMOTE_SKILLS),
    );
    // Staging only (DOCUMENTS_ENABLED=1): the production surface plus `document`.
    expect(committed.surfaces.remoteDocuments).toEqual(
      await surfaceCapabilities(
        [...REMOTE_TOOLS, ...REMOTE_DOCUMENT_TOOLS],
        SUPPORTED_VERSIONS,
        REMOTE_SKILLS,
      ),
    );
    expect(committed.surfaces.remote.skills.map((skill) => skill.uri)).toEqual([
      'skill://ak-render/SKILL.md',
    ]);
  });

  it('lists every client with its surface tools minus the tools its policy hides', () => {
    expect(Object.keys(committed.clients).sort()).toEqual([
      'chatgpt-plugin',
      'claude-plugin',
      'codex-plugin',
      'cursor-plugin',
    ]);
    for (const [id, client] of Object.entries(committed.clients)) {
      const surface = committed.surfaces[client.surface as 'stdio' | 'remote'];
      const hidden = new Set((client.hidden as { tool: string }[]).map((entry) => entry.tool));
      expect(client.tools, id).toEqual(
        surface.tools.map((tool) => tool.name).filter((name) => !hidden.has(name)),
      );
    }
  });
});

describe('Worker capability endpoints', () => {
  it('reports the committed remote hash at /v1/version and the contract at /v1/capabilities', async () => {
    const { env, fetchMock } = harness();
    const deployed = { ...env, BUILD_SHA: 'abc123' };
    const version = (await (
      await handleRequest(new Request(`${ORIGIN}/v1/version`), deployed)
    ).json()) as Record<string, unknown>;
    expect(version.capabilityManifestVersion).toBe(CAPABILITY_MANIFEST_VERSION);
    expect(version.toolManifestHash).toBe(committed.surfaces.remote.hash);

    const response = await handleRequest(new Request(`${ORIGIN}/v1/capabilities`), deployed);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    expect(await response.json()).toEqual({
      name: committed.package.name,
      version: committed.package.version,
      build: 'abc123',
      capabilityManifestVersion: CAPABILITY_MANIFEST_VERSION,
      ...committed.surfaces.remote,
    });
    const posted = await handleRequest(
      new Request(`${ORIGIN}/v1/capabilities`, { method: 'POST' }),
      env,
    );
    expect(posted.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('enforces the grant each remote tool declares', async () => {
    const { env } = harness();
    const args = {
      spec: SPEC,
      ops: [],
      html: '<!doctype html><title>x</title>',
      artifact: '00000000-0000-4000-8000-000000000000',
      intent: 'investment-report',
      content: {},
    };
    for (const tool of REMOTE_TOOLS) {
      let code: string | undefined;
      try {
        const result = await tool.run(args, {
          env,
          now: new Date(),
          origin: ORIGIN,
          clientIp: '203.0.113.7',
          requestId: 'req-capability-manifest',
          principal: () => authenticate(new Request(`${ORIGIN}/mcp`), env),
        });
        // publish answers a failed receipt, whose envelope sits under `failure`.
        const body = JSON.parse(result.content[0]?.text ?? '{}') as {
          code?: string;
          failure?: { code?: string };
        };
        code = body.code ?? body.failure?.code;
      } catch {
        // An argument error from an anonymous tool: answered, not refused for a grant.
        code = undefined;
      }
      if (tool.auth === 'render') expect(code, tool.name).toBe('UNAUTHENTICATED');
      else expect(code, tool.name).not.toBe('UNAUTHENTICATED');
    }
  });
});
