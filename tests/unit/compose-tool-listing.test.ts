import { describe, expect, it } from 'vitest';
import { REMOTE_TOOLS } from '../../apps/cloud/src/remote-mcp-endpoint.js';
import { COMPOSE_INTENTS, composeInputJsonSchema } from '../../src/compose/compose.js';
import { LOCAL_TOOLS } from '../../src/mcp/mcp-local-tools.js';
import { DESCRIBE_TOOL } from '../../src/mcp/mcp-tool-definitions.js';

/**
 * Agent token cost, not HTML size: every MCP client reads the whole
 * `tools/list` reply at the start of every session, whether or not it ever
 * calls `compose`. The compose schema there stays compact and flat however
 * many intents exist; each intent's full content schema is served on demand
 * through `describe` with `intent`.
 */
const COMPOSE_LISTING_BUDGET_BYTES = 1_024;

function listed(tools: readonly { name: string; inputSchema: Record<string, unknown> }[]) {
  const compose = tools.find((tool) => tool.name === 'compose');
  if (compose === undefined) throw new Error('compose is not listed');
  return compose.inputSchema;
}

function describeIntent(intent: string): Record<string, unknown> {
  const result = DESCRIBE_TOOL.run({ intent }, undefined);
  const first = result.content[0];
  if (first?.type !== 'text') throw new Error('describe returned no text');
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe('compose in tools/list', () => {
  it.each([
    ['local', LOCAL_TOOLS],
    ['remote', REMOTE_TOOLS],
  ] as const)('keeps the %s compose schema within the token budget', (_, tools) => {
    const schema = listed(tools);
    expect(JSON.stringify(schema).length).toBeLessThanOrEqual(COMPOSE_LISTING_BUDGET_BYTES);
    const content = (schema.properties as Record<string, Record<string, unknown>>).content;
    // An open object: no per-intent branches, so a new intent costs nothing here.
    expect(content).toMatchObject({ type: 'object' });
    expect(content).not.toHaveProperty('oneOf');
    expect(content).not.toHaveProperty('properties');
  });

  it('serves every intent full content schema through describe', () => {
    const full = composeInputJsonSchema() as {
      properties: { content: { oneOf?: Record<string, unknown>[] } & Record<string, unknown> };
    };
    const branches = full.properties.content.oneOf ?? [
      { title: COMPOSE_INTENTS[0], ...full.properties.content },
    ];
    for (const intent of COMPOSE_INTENTS) {
      const described = describeIntent(intent);
      const { title, ...branch } = branches.find((entry) => entry.title === intent) ?? {};
      expect(title).toBe(intent);
      expect(described.intent).toBe(intent);
      expect(described.content).toEqual(branch);
      expect(typeof described.summary).toBe('string');
      expect(typeof described.defaultTheme).toBe('string');
    }
  });

  it('serves the same schema unindented with compact', () => {
    const result = DESCRIBE_TOOL.run({ intent: 'news-digest', compact: true }, undefined);
    const first = result.content[0];
    if (first?.type !== 'text') throw new Error('describe returned no text');
    expect(first.text).not.toContain('\n');
    expect(JSON.parse(first.text)).toEqual(describeIntent('news-digest'));
  });

  it('refuses an unknown intent or an intent mixed with a block type', () => {
    expect(() => DESCRIBE_TOOL.run({ intent: 'nope' }, undefined)).toThrow(/must be one of/u);
    expect(() => DESCRIBE_TOOL.run({ intent: 'news-digest', type: 'story' }, undefined)).toThrow(
      /not both/u,
    );
  });
});
