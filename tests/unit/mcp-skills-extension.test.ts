/**
 * The Skills extension (`io.modelcontextprotocol/skills`, beta, base revision
 * 2026-07-28) on every MCP surface: the local stdio server, the shared
 * Streamable HTTP transport and the hosted Worker.
 *
 * Replies are validated against the extension's published JSON Schema
 * (`fixtures/mcp/ext-skills-beta.schema.json`, Apache-2.0, copied on 2026-12-15
 * from `modelcontextprotocol/ext-skills` `schema/beta/schema.json` at commit
 * c040fe23ec084fbb540390f994a50c8c75e72f7b; licence in
 * `fixtures/mcp/LICENSE-ext-skills`, notice in `THIRD_PARTY_NOTICES.md`).
 * The schema checks structure only, so the prose rules the extension adds
 * (digest and size of the raw bytes, a complete manifest, frontmatter equal to
 * the file's, the URI ending in the skill name, -32602 for an unknown skill)
 * are asserted here against the files under `skills/`.
 */

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020Import from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { handleRequest } from '../../apps/cloud/src/index.js';
import { handleMcpHttpRequest } from '../../src/mcp/mcp-http-transport.js';
import { CATALOG_TOOL } from '../../src/mcp/mcp-tool-definitions.js';
import { SERVED_SKILLS, SKILLS_EXTENSION } from '../../src/mcp/skills/skill-methods.js';
import { handleMcpMessage } from '../../src/mcp-server.js';
import { harness, ORIGIN } from './support/cloud-worker-harness.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const MODERN = '2026-07-28';
const META = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};
const SKILL_URI = 'skill://ak-render/SKILL.md';

// biome-ignore lint/suspicious/noExplicitAny: assertions walk arbitrary JSON-RPC replies.
type RpcBody = Record<string, any>;

const schema = JSON.parse(
  readFileSync(join(ROOT, 'fixtures/mcp/ext-skills-beta.schema.json'), 'utf8'),
) as { $id: string };
interface Validator {
  (value: unknown): boolean;
  errors?: unknown;
}
const Ajv2020 = Ajv2020Import as unknown as new (
  options?: Record<string, unknown>,
) => {
  addSchema(schema: object): void;
  getSchema(ref: string): Validator | undefined;
  errorsText(errors: unknown): string;
};
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema(schema);

/** Validate a value against one `$defs` entry of the published schema. */
function conforms(definition: string, value: unknown): void {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate === undefined) throw new Error(`no $defs/${definition} in the schema`);
  const ok = validate(value);
  expect(ok, `${definition}: ${ajv.errorsText(validate.errors)}`).toBe(true);
}

function modernRequest(method: string, params: Record<string, unknown> = {}, id = 1) {
  return { jsonrpc: '2.0', id, method, params: { ...params, _meta: META } };
}

const context = { cwd: '/', home: '/' };

async function stdio(method: string, params: Record<string, unknown> = {}): Promise<RpcBody> {
  return (await handleMcpMessage(modernRequest(method, params), context)) as RpcBody;
}

/** Every file under one skill directory on disk, `/`-separated and sorted. */
function filesOnDisk(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of readdirSync(current).sort()) {
      const path = join(current, entry);
      if (statSync(path).isDirectory()) walk(path);
      else out.push(relative(dir, path).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

describe('served skills bundle', () => {
  it('validates against the published schema, which rejects a malformed entry', () => {
    const validate = ajv.getSchema(`${schema.$id}#/$defs/ListSkillsResultResponse`);
    const malformed = { jsonrpc: '2.0', id: 1, result: { resultType: 'complete', skills: [{}] } };
    expect(validate?.(malformed)).toBe(false);
  });

  it('serves every skill under skills/ with the raw bytes, digests and sizes on disk', () => {
    const names = readdirSync(join(ROOT, 'skills')).sort();
    expect(SERVED_SKILLS.map((skill) => skill.name)).toEqual(names);
    for (const skill of SERVED_SKILLS) {
      const dir = join(ROOT, 'skills', skill.name);
      expect(skill.files.map((file) => file.path)).toEqual(filesOnDisk(dir));
      for (const file of skill.files) {
        const bytes = readFileSync(join(dir, file.path));
        expect(Buffer.from(file.text, 'utf8').equals(bytes), file.path).toBe(true);
        expect(file.size).toBe(bytes.length);
        expect(file.digest).toBe(`sha256:${createHash('sha256').update(bytes).digest('hex')}`);
      }
    }
  });

  it('carries the SKILL.md frontmatter verbatim, named after its directory', () => {
    for (const skill of SERVED_SKILLS) {
      const text = skill.files.find((file) => file.path === 'SKILL.md')?.text ?? '';
      const header = /^---\n([\s\S]*?)\n---/u.exec(text)?.[1];
      expect(skill.frontmatter).toEqual(parse(header ?? ''));
      expect(skill.frontmatter.name).toBe(skill.name);
    }
  });
});

describe('Skills extension over stdio (2026-07-28)', () => {
  it('declares the extension and resources in server/discover', async () => {
    const reply = await stdio('server/discover');
    expect(reply.result.capabilities).toEqual({
      tools: {},
      resources: {},
      extensions: { [SKILLS_EXTENSION]: {} },
    });
  });

  it('lists the core skill with a complete, verifiable manifest', async () => {
    const reply = await stdio('skills/list');
    conforms('ListSkillsResultResponse', reply);
    expect(reply.result.resultType).toBe('complete');
    expect(reply.result.ttlMs).toBe(300_000);
    expect(reply.result.cacheScope).toBe('public');
    expect(reply.result.nextCursor).toBeUndefined();
    const [entry] = reply.result.skills;
    expect(entry.uri).toBe(SKILL_URI);
    expect(entry.frontmatter.name).toBe('ak-render');
    const disk = readFileSync(join(ROOT, 'skills/ak-render/SKILL.md'));
    expect(entry.resources).toContainEqual({
      uri: SKILL_URI,
      digest: `sha256:${createHash('sha256').update(disk).digest('hex')}`,
      size: disk.length,
    });
  });

  it('gets one skill by its SKILL.md URI, identical to its listing entry', async () => {
    const listed = await stdio('skills/list');
    const reply = await stdio('skills/get', { uri: SKILL_URI });
    conforms('GetSkillResultResponse', reply);
    expect(reply.result.skill).toEqual(listed.result.skills[0]);
    expect(reply.result.ttlMs).toBe(300_000);
    expect(reply.result.cacheScope).toBe('public');
  });

  it('answers -32602 for a URI that is not a served skill', async () => {
    for (const uri of [
      'skill://nope/SKILL.md',
      'skill://ak-render/missing.md',
      'skill://ak-render',
      42,
    ]) {
      const reply = await stdio('skills/get', { uri });
      conforms('JSONRPCErrorResponse', reply);
      expect(reply.error.code, String(uri)).toBe(-32602);
    }
  });

  it('reads every manifest file through resources/read with matching bytes', async () => {
    const entry = (await stdio('skills/get', { uri: SKILL_URI })).result.skill;
    for (const resource of entry.resources) {
      const reply = await stdio('resources/read', { uri: resource.uri });
      conforms('ReadResourceResultResponse', reply);
      const [content] = reply.result.contents;
      expect(content.uri).toBe(resource.uri);
      const bytes = Buffer.from(content.text, 'utf8');
      expect(bytes.length).toBe(resource.size);
      expect(`sha256:${createHash('sha256').update(bytes).digest('hex')}`).toBe(resource.digest);
    }
    const skillMd = await stdio('resources/read', { uri: SKILL_URI });
    expect(skillMd.result.contents[0].mimeType).toBe('text/markdown');
    expect(skillMd.result.ttlMs).toBe(300_000);
  });

  it('answers -32602 for an unknown resource and refuses cursors it never issued', async () => {
    expect((await stdio('resources/read', { uri: 'skill://ak-render/nope.md' })).error.code).toBe(
      -32602,
    );
    expect((await stdio('skills/list', { cursor: 'x' })).error.code).toBe(-32602);
    expect((await stdio('resources/list', { cursor: 'x' })).error.code).toBe(-32602);
  });

  it('lists the skill files as resources and has no resource templates', async () => {
    const listed = await stdio('resources/list');
    expect(listed.result.resources).toContainEqual(
      expect.objectContaining({ uri: SKILL_URI, name: 'ak-render', mimeType: 'text/markdown' }),
    );
    expect((await stdio('resources/templates/list')).result.resourceTemplates).toEqual([]);
  });

  it('does not offer resources/directory/read, which it does not declare', async () => {
    const reply = await stdio('resources/directory/read', { uri: 'skill://ak-render' });
    expect(reply.error.code).toBe(-32601);
  });
});

describe('Skills extension with legacy clients', () => {
  it('keeps initialize unchanged and answers the extension methods as unknown', async () => {
    const init = (await handleMcpMessage(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't' } },
      },
      context,
    )) as RpcBody;
    expect(init.result.capabilities).toEqual({ tools: { listChanged: false } });
    for (const method of ['skills/list', 'skills/get', 'resources/read', 'resources/list']) {
      const reply = (await handleMcpMessage(
        { jsonrpc: '2.0', id: 2, method, params: { uri: SKILL_URI } },
        context,
      )) as RpcBody;
      expect(reply.error.code, method).toBe(-32601);
    }
  });
});

describe('Skills extension over Streamable HTTP', () => {
  async function post(
    body: RpcBody,
    headers: Record<string, string>,
    skills: boolean,
  ): Promise<{ status: number; body: RpcBody }> {
    const response = await handleMcpHttpRequest(
      new Request('https://mcp.example.test/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      }),
      {
        tools: [CATALOG_TOOL],
        context: {},
        instructions: 'test',
        ...(skills ? { skills: SERVED_SKILLS } : {}),
      },
    );
    return { status: response.status, body: (await response.json()) as RpcBody };
  }

  it('requires Mcp-Name to mirror the URI on resources/read', async () => {
    const body = modernRequest('resources/read', { uri: SKILL_URI });
    const base = { 'mcp-protocol-version': MODERN, 'mcp-method': 'resources/read' };
    const ok = await post(body, { ...base, 'mcp-name': SKILL_URI }, true);
    expect(ok.status).toBe(200);
    expect(ok.body.result.contents[0].uri).toBe(SKILL_URI);
    const mismatch = await post(body, { ...base, 'mcp-name': 'skill://other/SKILL.md' }, true);
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error.code).toBe(-32020);
  });

  it('declares nothing and answers 404 when a surface serves no skills', async () => {
    const discover = modernRequest('server/discover');
    const headers = { 'mcp-protocol-version': MODERN, 'mcp-method': 'server/discover' };
    expect((await post(discover, headers, false)).body.result.capabilities).toEqual({
      tools: {},
    });
    const list = modernRequest('skills/list');
    const unknown = await post(
      list,
      { 'mcp-protocol-version': MODERN, 'mcp-method': 'skills/list' },
      false,
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe(-32601);
  });
});

describe('Skills extension on the hosted Worker', () => {
  it('serves the same skill entry at /mcp without a bearer', async () => {
    const { env } = harness();
    const body = modernRequest('skills/list');
    const response = await handleRequest(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'mcp-protocol-version': MODERN,
          'mcp-method': 'skills/list',
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const reply = (await response.json()) as RpcBody;
    conforms('ListSkillsResultResponse', reply);
    expect(reply.result.skills).toEqual((await stdio('skills/list')).result.skills);
  });
});
