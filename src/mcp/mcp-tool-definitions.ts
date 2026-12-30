/**
 * The MCP tool contract: one source of truth for every transport.
 *
 * The stdio server and the Streamable HTTP server list tools from here. The
 * read-only tools (`catalog`, `search-catalog`, `describe`, `recipes`,
 * `recipe`, `validate`, `repair`) are complete and pure, so both transports run the very same function. `render`
 * and `themes` differ only
 * in where their output goes or where presets come from, so this module owns
 * their descriptions, input schemas and result shapes, and each transport
 * supplies the side effect: a local file for stdio, a stored artifact for HTTP.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

import { stringify } from 'yaml';
import { auditUiQuick, runQuickUiAudit } from '../audit/ui-audit-quick.js';
import {
  UI_AUDIT_PRESETS,
  UI_AUDIT_RUBRICS,
  type UiAuditPreset,
  type UiAuditRubric,
} from '../audit/ui-audit-rules.js';
import {
  COMPOSE_INTENTS,
  type ComposeSpecResult,
  composeIntentDescription,
  composeSpec,
  composeToolInputSchema,
} from '../compose/compose.js';
import { describeDeck } from '../deck/describe.js';
import {
  describeIcon,
  iconPackSummaries,
  isIconProblem,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  SEARCH_MAX_QUERY_LENGTH,
  searchIcons,
} from '../icons/icon-catalog.js';
import { ICON_PACK_IDS, type IconPackId, isIconPack } from '../icons/icon-packs.js';
import { auditMotionHtml, auditMotionSpec } from '../motion/motion-audit.js';
import {
  describeMotion,
  MOTION_SEARCH_LIMITS,
  motionCatalog,
  searchMotions,
} from '../motion/motion-catalog.js';
import {
  auditUiWithQgp,
  knownUiRule,
  resolveUiQgpPolicy,
  type UiQgpOptions,
} from '../quality/qgp-audit.js';
import { QGP_PROFILES } from '../quality/qgp-contract.js';
import { auditMotionWithQgp, knownMotionRule } from '../quality/qgp-motion.js';
import { checkQgpLayer, QgpPolicyError } from '../quality/qgp-policy.js';
import { recipe, recipes } from '../recipes/index.js';
import { BLOCK_CATEGORIES } from '../registry/block-module.js';
import { CATALOG_SEARCH_LIMITS, searchCatalog } from '../registry/catalog-search.js';
import { catalogText } from '../registry/catalog-text.js';
import { DESCRIBE_MANY_LIMIT, describeBatch, describeMany } from '../registry/describe-many.js';
import { catalog, formatCatalogJson } from '../registry/registry.js';
import type { CompileResult } from '../render/render.js';
import type { LocalAssetCheck } from '../spec/local-asset-references.js';
import { MAX_PATCH_OPERATIONS, type PatchResult, patch } from '../spec/patch.js';
import { patchSpecText } from '../spec/patch-text.js';
import { repair } from '../spec/repair.js';
import { validate } from '../spec/validate.js';
import { presetDetail, presetSummary } from '../theme/preset-guide.js';
import { builtinPresetEntries, DEFAULT_PRESET, type PresetEntry } from '../theme/presets.js';
import { builtinThemeCatalog, type ThemeCatalog } from '../theme/theme-catalog.js';
import {
  boundedDiagnostics,
  failure,
  ToolArgumentError,
  type ToolResult,
  text,
} from './mcp-protocol.js';

/**
 * MCP tool hints. Clients such as ChatGPT gate confirmations on them and their
 * directory review rejects a tool that omits one, so every tool states all
 * three explicitly rather than relying on the protocol defaults.
 */
export interface McpToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly openWorldHint: boolean;
}

/** Computes or looks up an answer and changes nothing. */
export const READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
};

/** Writes a caller-named file in the working directory, replacing any file there. */
export const LOCAL_FILE_WRITE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
};

/**
 * Publishes new content: a page the caller wrote, behind a link meant to be
 * opened outside the conversation. Each call stores a new page; none replaces one.
 */
export const REMOTE_PUBLISH: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
};

/**
 * Manages what an earlier publish stored behind a public URL: it can move a
 * stable alias or delete stored reports, so clients confirm it.
 */
export const REMOTE_MANAGE: McpToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};

/** What `tools/list` announces for one tool. */
export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations: McpToolAnnotations;
}

/**
 * A runnable tool. `C` is the transport's per-call context; `R` lets the HTTP
 * transport run asynchronous tools while stdio stays synchronous.
 */
export interface McpTool<C, R extends ToolResult | Promise<ToolResult> = ToolResult>
  extends McpToolDefinition {
  run: (args: Record<string, unknown>, context: C) => R;
}

const SPEC_INPUT = {
  description: 'The Page Spec: YAML or JSON text, or the parsed object.',
  anyOf: [{ type: 'string' }, { type: 'object' }],
};

const THEME_INPUT = {
  type: 'string',
  description: 'Optional preset name overriding the spec theme.',
};

const NO_INPUT = { type: 'object', properties: {}, additionalProperties: false };

export function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value === '') {
    throw new ToolArgumentError(`"${key}" must be a non-empty string`);
  }
  return value;
}

const SPEC_PATH = /^[^\n{}[\]]+\.(?:ya?ml|json)$/iu;

/**
 * Refuse a missing `spec`, or a file name passed as one, with the way out: the
 * compiler would only say it expected a Page Spec object.
 */
export function checkSpecArgument(
  spec: unknown,
  hint = 'pass the YAML or JSON text itself, or the parsed object',
): void {
  if (spec === undefined || spec === '') {
    throw new ToolArgumentError(`"spec" is required: ${hint}`);
  }
  if (typeof spec === 'string' && SPEC_PATH.test(spec.trim())) {
    throw new ToolArgumentError(`"spec" is the spec itself, not a file path: ${hint}`);
  }
}

/** The optional `theme` argument, normalized: an empty string means "not given". */
export function optionalTheme(args: Record<string, unknown>): string | undefined {
  const theme = args.theme;
  return typeof theme === 'string' && theme !== '' ? theme : undefined;
}

export function optionalBoolean(args: Record<string, unknown>, key: string): boolean {
  const value = args[key];
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new ToolArgumentError(`"${key}" must be a boolean`);
  return value;
}

/** An optional string argument: absent or empty means "not given". */
function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') throw new ToolArgumentError(`"${key}" must be a string`);
  return value;
}

export const CATALOG_TOOL: McpTool<unknown> = {
  name: 'catalog',
  annotations: READ_ONLY,
  description:
    'List block types (one line each, by category) and actions. Pass category for one group. Call once per task, then describe only the types you use.',
  inputSchema: {
    type: 'object',
    properties: {
      category: {
        type: 'string',
        enum: [...BLOCK_CATEGORIES],
        description: 'Optional: list only this category.',
      },
      format: {
        type: 'string',
        enum: ['text', 'json'],
        description: 'Default text. json adds kind, version and tags per block, at twice the size.',
      },
    },
    additionalProperties: false,
  },
  run: (args) => {
    const category = optionalString(args, 'category');
    const format = optionalString(args, 'format') ?? 'text';
    if (format !== 'text' && format !== 'json') {
      throw new ToolArgumentError('"format" must be "text" or "json"');
    }
    const listing = catalog(category === undefined ? {} : { category });
    return text(format === 'json' ? formatCatalogJson(listing) : catalogText(listing));
  },
};

export const SEARCH_CATALOG_TOOL: McpTool<unknown> = {
  name: 'search-catalog',
  annotations: READ_ONLY,
  description:
    'Find block types by intent words (English or Vietnamese), e.g. "sortable table" or "bieu do". Up to 8 ranked hits: type, category, summary, score; use names a chart kind or the deck document.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: CATALOG_SEARCH_LIMITS.maxQueryLength,
        description: 'A few words describing what the block should do, in English or Vietnamese.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  run: (args) => text(searchCatalog(requireString(args, 'query'))),
};

export const SEARCH_ICONS_TOOL: McpTool<unknown> = {
  name: 'search-icons',
  annotations: READ_ONLY,
  description: `Find icons by meaning, in English or Vietnamese, e.g. "gauge" or "bieu do". Returns up to ${SEARCH_DEFAULT_LIMIT} short hits (id, packs); pass limit up to ${SEARCH_MAX_LIMIT}. Use the id as an icon prop. Never returns SVG.`,
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: SEARCH_MAX_QUERY_LENGTH,
        description: 'A few words for the meaning, in English or Vietnamese.',
      },
      pack: { enum: [...ICON_PACK_IDS], description: 'Only icons this pack can draw.' },
      limit: { type: 'integer', minimum: 1, maximum: SEARCH_MAX_LIMIT },
    },
    required: ['query'],
    additionalProperties: false,
  },
  run: (args) => {
    const query = requireString(args, 'query');
    if (query.length > SEARCH_MAX_QUERY_LENGTH) {
      throw new ToolArgumentError(`"query" is longer than ${SEARCH_MAX_QUERY_LENGTH} characters`);
    }
    return text(searchIcons(query, iconSearchOptions(args)));
  },
};

function iconSearchOptions(args: Record<string, unknown>): { pack?: IconPackId; limit?: number } {
  const options: { pack?: IconPackId; limit?: number } = {};
  const pack = optionalString(args, 'pack');
  if (pack !== undefined) {
    if (!isIconPack(pack)) {
      throw new ToolArgumentError(`"pack" must be one of ${ICON_PACK_IDS.join(', ')}`);
    }
    options.pack = pack;
  }
  if (args.limit !== undefined) {
    if (
      typeof args.limit !== 'number' ||
      !Number.isInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > SEARCH_MAX_LIMIT
    ) {
      throw new ToolArgumentError(`"limit" must be an integer from 1 to ${SEARCH_MAX_LIMIT}`);
    }
    options.limit = args.limit;
  }
  return options;
}

export const DESCRIBE_ICON_TOOL: McpTool<unknown> = {
  name: 'describe-icon',
  annotations: READ_ONLY,
  description:
    'Describe one icon id (a meaning like "gauge" or "pack:name"): packs, variants, fallback order, license, examples. Unknown ids get close suggestions. Never returns SVG.',
  inputSchema: {
    type: 'object',
    properties: {
      icon: { type: 'string', maxLength: 80, description: 'An icon id from search-icons.' },
    },
    required: ['icon'],
    additionalProperties: false,
  },
  run: (args) => {
    const id = requireString(args, 'icon');
    if (id.length > 80) throw new ToolArgumentError('"icon" is longer than 80 characters');
    const described = describeIcon(id);
    return isIconProblem(described)
      ? failure({ code: 'UNKNOWN_ICON', ...described })
      : text(described);
  },
};

export const ICON_PACKS_TOOL: McpTool<unknown> = {
  name: 'icon-packs',
  annotations: READ_ONLY,
  description:
    'List the bundled icon packs with their role, variants, glyph count, license, version and the theme icon profiles that use them.',
  inputSchema: NO_INPUT,
  run: () => text(iconPackSummaries()),
};

/** The `types` argument: a non-empty list of non-empty strings. */
function requireTypes(args: Record<string, unknown>): string[] {
  const value = args.types;
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > DESCRIBE_MANY_LIMIT ||
    !value.every((item): item is string => typeof item === 'string' && item !== '')
  ) {
    throw new ToolArgumentError(
      `"types" must be a list of 1 to ${DESCRIBE_MANY_LIMIT} non-empty strings`,
    );
  }
  return value;
}

export const DESCRIBE_TOOL: McpTool<unknown> = {
  name: 'describe',
  annotations: READ_ONLY,
  description:
    'Block contracts: props, defaults, bounds, slots, actions, features, network, a11y. Pass type or types (up to 12); compact: true is one line per prop. intent: a compose content schema.',
  inputSchema: {
    type: 'object',
    properties: {
      intent: {
        type: 'string',
        enum: [...COMPOSE_INTENTS],
        description: 'A compose intent: its summary, default theme and content JSON Schema.',
      },
      type: { type: 'string', description: 'Block type from catalog, e.g. "hero", or "deck".' },
      types: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: DESCRIBE_MANY_LIMIT,
        description: 'Several block types; the reply is a list in this order. Use instead of type.',
      },
      compact: {
        type: 'boolean',
        description: 'One line per prop (kind, required, enum); no prose or examples.',
      },
    },
    additionalProperties: false,
  },
  run: (args) => {
    if (args.compact !== undefined && typeof args.compact !== 'boolean') {
      throw new ToolArgumentError('"compact" must be a boolean');
    }
    const compact = args.compact === true;
    if (args.intent !== undefined) {
      if (args.type !== undefined || args.types !== undefined) {
        throw new ToolArgumentError('pass either "intent" or a block type, not both');
      }
      const described = composeIntentDescription(requireString(args, 'intent'));
      if (described === undefined) {
        throw new ToolArgumentError(`"intent" must be one of: ${COMPOSE_INTENTS.join(', ')}`);
      }
      // compact: the same schema without indentation, about half the tokens.
      return text(compact ? JSON.stringify(described) : described);
    }
    if (args.types !== undefined) {
      if (args.type !== undefined) {
        throw new ToolArgumentError('pass either "type" or "types", not both');
      }
      return text(describeBatch(requireTypes(args), { compact }));
    }
    if (args.type === undefined) {
      throw new ToolArgumentError(
        '"type" must be a non-empty string; or pass "types" or "intent" (catalog and search-catalog list block types)',
      );
    }
    const type = requireString(args, 'type');
    if (type === 'deck') return text(describeDeck());
    // The single-type reply keeps its original shape: one contract object.
    // `describeMany` is also what suggests near types for an unknown one.
    return text(describeMany([type], { compact })[0]);
  },
};

export const RECIPES_TOOL: McpTool<unknown> = {
  name: 'recipes',
  annotations: READ_ONLY,
  description:
    'List page recipes (name, summary, use cases, block types): complete starter specs for common pages such as dashboard or incident-report. Fetch one with recipe.',
  inputSchema: NO_INPUT,
  run: () => text(recipes()),
};

export const RECIPE_TOOL: McpTool<unknown> = {
  name: 'recipe',
  annotations: READ_ONLY,
  description:
    'Get one page recipe as a valid starter Page Spec in YAML. Replace its placeholder text and sample dataset rows, then validate and render.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Recipe name from recipes, e.g. "dashboard".' },
    },
    required: ['name'],
    additionalProperties: false,
  },
  run: (args) => text(recipe(requireString(args, 'name')).spec),
};

export const VALIDATE_TOOL: McpTool<unknown> = {
  name: 'validate',
  annotations: READ_ONLY,
  description:
    'Check a Page Spec without rendering. Returns ok plus diagnostics, each with a code and the JSON path to fix. suggest: true adds fixes: JSON Patches marked safe or ambiguous.',
  inputSchema: {
    type: 'object',
    properties: {
      spec: SPEC_INPUT,
      suggest: {
        type: 'boolean',
        description: 'Attach suggested JSON Patch fixes to diagnostics.',
      },
    },
    required: ['spec'],
    additionalProperties: false,
  },
  run: (args) => validateToolResult(args),
};

/**
 * The `validate` reply. The local server passes `createLocalAssetCheck(cwd)` so
 * a missing local image or media file is reported here, as it is at render;
 * the hosted server has no files and passes nothing.
 */
export function validateToolResult(
  args: Record<string, unknown>,
  localAssetCheck?: LocalAssetCheck,
  themeCatalog?: ThemeCatalog,
): ToolResult {
  checkSpecArgument(args.spec);
  const result = validate(args.spec, {
    source: '<spec>',
    suggest: optionalBoolean(args, 'suggest'),
    ...(localAssetCheck === undefined ? {} : { localAssetCheck }),
    // The hosted server renders the built-in presets only.
    themeCatalog: themeCatalog ?? builtinThemeCatalog(),
  });
  const reply = { ...result, ...boundedDiagnostics(result.diagnostics) };
  return result.ok ? text(reply) : failure(reply);
}

export const REPAIR_TOOL: McpTool<unknown> = {
  name: 'repair',
  annotations: READ_ONLY,
  description:
    'Apply only the safe fixes, revalidate, and return the change log and what is left (ambiguous fixes included). spec is returned, in the input format, only when it changed.',
  inputSchema: {
    type: 'object',
    properties: {
      spec: SPEC_INPUT,
      mode: { type: 'string', enum: ['safe'], description: 'Only "safe" (the default).' },
    },
    required: ['spec'],
    additionalProperties: false,
  },
  run: (args) => {
    checkSpecArgument(args.spec);
    const mode = optionalString(args, 'mode');
    if (mode !== undefined && mode !== 'safe') throw new ToolArgumentError('"mode" must be "safe"');
    const {
      spec,
      text: repairedText,
      ...report
    } = repair(args.spec, {
      source: '<spec>',
      mode: 'safe',
    });
    // The agent already holds its spec; send it back only when it changed.
    const reply = report.changed ? { ...report, spec: repairedText ?? spec } : report;
    return report.ok ? text(reply) : failure(reply);
  },
};

/** The `patch` arguments every transport shares; local adds `file`. */
export const PATCH_PROPERTIES = {
  ops: {
    type: 'array',
    maxItems: MAX_PATCH_OPERATIONS,
    description:
      'RFC 6902 operations (add, remove, replace, move, copy, test), applied in order, all or nothing. A path starting /blocks/@<id> addresses the block with that id at any depth, e.g. /blocks/@revenue-chart/title. A deck: /slides/@<id>/objects/@<id>/text.',
    items: {
      type: 'object',
      properties: {
        op: { enum: ['add', 'remove', 'replace', 'move', 'copy', 'test'] },
        path: { type: 'string' },
        from: { type: 'string' },
        value: {},
      },
      required: ['op', 'path'],
    },
  },
  baseHash: {
    type: 'string',
    description:
      'The hash a previous patch returned. If the spec changed since, nothing is applied and the reply carries the current hash.',
  },
  stableIds: {
    type: 'boolean',
    description:
      'For insert, move, copy or delete: first write each block its current id, give a copied block fresh ids, and refuse a target left naming no block.',
  },
};

export function patchOptions(args: Record<string, unknown>): {
  baseHash?: string;
  stableIds?: boolean;
  source: string;
} {
  const baseHash = optionalString(args, 'baseHash');
  if (args.stableIds !== undefined && typeof args.stableIds !== 'boolean') {
    throw new ToolArgumentError('"stableIds" must be a boolean');
  }
  return {
    source: '<spec>',
    ...(baseHash === undefined ? {} : { baseHash }),
    ...(args.stableIds === true ? { stableIds: true } : {}),
  };
}

export const PATCH_TOOL: McpTool<unknown> = {
  name: 'patch',
  annotations: READ_ONLY,
  description:
    'Edit a Page Spec with JSON Patch ops instead of resending it. Returns the patched spec (YAML keeps comments), its hash for the next baseHash, the changes and diagnostics.',
  inputSchema: {
    type: 'object',
    properties: { spec: SPEC_INPUT, ...PATCH_PROPERTIES },
    required: ['spec', 'ops'],
    additionalProperties: false,
  },
  run: (args) => {
    checkSpecArgument(args.spec);
    const options = patchOptions(args);
    // YAML or JSON text comes back as text, with its comments and layout.
    let result: Omit<PatchResult, 'spec'> & { spec: unknown };
    if (typeof args.spec === 'string') {
      const {
        text: patched,
        format: _format,
        preserved: _preserved,
        ...rest
      } = patchSpecText(args.spec, args.ops, options);
      result = { ...rest, spec: patched };
    } else {
      result = patch(args.spec, args.ops, options);
    }
    // Nothing applied: the caller already holds that spec.
    const reply: { spec?: unknown; applied: boolean; ok: boolean } = { ...result };
    if (!reply.applied) delete reply.spec;
    return reply.ok ? text(reply) : failure(reply);
  },
};

export const MOTIONS_TOOL: McpTool<unknown> = {
  name: 'motions',
  annotations: READ_ONLY,
  description:
    'Motion recipes for the block field motion. No arguments: one line each. query: rank recipes for an intent ("smooth tabs"). id: one recipe, compact: true for the short form. No CSS.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: CATALOG_SEARCH_LIMITS.maxQueryLength,
        description: 'A few words for the motion intent.',
      },
      id: { type: 'string', maxLength: 64, description: 'A recipe id, e.g. "tabs-slide".' },
      compact: { type: 'boolean', description: 'With id: the short form.' },
    },
    additionalProperties: false,
  },
  run: (args) => {
    const query = optionalString(args, 'query');
    const id = optionalString(args, 'id');
    if (query !== undefined && id !== undefined) {
      throw new ToolArgumentError('pass either "query" or "id", not both');
    }
    if (args.compact !== undefined && typeof args.compact !== 'boolean') {
      throw new ToolArgumentError('"compact" must be a boolean');
    }
    if (id !== undefined) {
      if (id.length > 64) throw new ToolArgumentError('"id" is longer than 64 characters');
      return text(describeMotion(id, { compact: args.compact === true }));
    }
    if (query !== undefined) return text(searchMotions(query, MOTION_SEARCH_LIMITS.defaultHits));
    return text(motionCatalog());
  },
};

/** Compiled pages are a few hundred kilobytes; this bound only stops abuse. */
export const AUDIT_HTML_MAX_LENGTH = 8_000_000;

/** The `qgp` argument both audit tools take. Absent: no receipt, output unchanged. */
export const QGP_INPUT = {
  description: `QGP receipt (docs/qgp.md): off, on, observe, enforce, a profile (${QGP_PROFILES.join(', ')}) or a policy object. Absent: no receipt.`,
  anyOf: [
    { type: 'string', enum: ['off', 'on', 'observe', 'enforce', ...QGP_PROFILES] },
    { type: 'object' },
  ],
};

/** Check a `qgp` argument; a bad policy is a bad argument, never silently ignored. */
export function qgpArgument(value: unknown, known: (id: string) => boolean): unknown {
  if (value === undefined) return undefined;
  try {
    checkQgpLayer(value, 'invocation', known);
  } catch (error) {
    if (error instanceof QgpPolicyError) throw new ToolArgumentError(error.message);
    throw error;
  }
  return value;
}

/**
 * `audit-motion` for a server at `site`. `project` reads the project's QGP
 * layer, on a server that has a project directory.
 */
export function auditMotionTool<C>(
  site: 'local' | 'remote',
  project?: (context: C) => unknown,
): McpTool<C, ToolResult | Promise<ToolResult>> {
  return {
    name: 'audit-motion',
    annotations: READ_ONLY,
    description:
      'Audit motion. spec: authoritative checks on the normalized Page Spec. html: best-effort checks on a compiled page. Findings (rule, severity, path, fix), counts, an advisory score; qgp adds a receipt.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: SPEC_INPUT,
        html: {
          type: 'string',
          maxLength: AUDIT_HTML_MAX_LENGTH,
          description: 'A compiled page; use instead of spec.',
        },
        qgp: QGP_INPUT,
      },
      additionalProperties: false,
    },
    run: (args, context) => {
      if ((args.spec === undefined) === (args.html === undefined)) {
        throw new ToolArgumentError('pass exactly one of "spec" or "html"');
      }
      let html: string | undefined;
      if (args.html !== undefined) {
        html = requireString(args, 'html');
        if (html.length > AUDIT_HTML_MAX_LENGTH) {
          throw new ToolArgumentError(`"html" is longer than ${AUDIT_HTML_MAX_LENGTH} characters`);
        }
      }
      const invocation = qgpArgument(args.qgp, knownMotionRule);
      const projectLayer = project?.(context);
      if (invocation === undefined && projectLayer === undefined) {
        return text(
          html === undefined
            ? auditMotionSpec(args.spec, { source: '<spec>' })
            : auditMotionHtml(html),
        );
      }
      return auditMotionWithQgp(html === undefined ? { spec: args.spec } : { html }, {
        qgp: {
          ...(invocation === undefined ? {} : { invocation }),
          ...(projectLayer === undefined ? {} : { project: projectLayer }),
          site,
          projectFloor: true,
        },
      }).then(text, (error: unknown) => {
        if (error instanceof QgpPolicyError) throw new ToolArgumentError(error.message);
        throw error;
      });
    },
  };
}

export const AUDIT_MOTION_TOOL = auditMotionTool<unknown>('local');

/** The bounds `audit-ui` accepts for its browser budget, in milliseconds. */
export const AUDIT_UI_TIMEOUT_LIMITS = { min: 1_000, max: 300_000 } as const;

/** Inclusive bounds, in milliseconds, for the `audit-ui` browser budget. */
export interface AuditUiTimeoutLimits {
  readonly min: number;
  readonly max: number;
}

/**
 * `audit-ui` for a server that runs `presets`. Only a server with a browser
 * offers `publication`, so a schema never advertises a preset it cannot run.
 */
export function auditUiDefinition(
  presets: readonly UiAuditPreset[],
  timeoutLimits: AuditUiTimeoutLimits = AUDIT_UI_TIMEOUT_LIMITS,
): McpToolDefinition {
  const publication = presets.includes('publication');
  return {
    name: 'audit-ui',
    annotations: READ_ONLY,
    description: publication
      ? 'Visual QA of the compiled page. quick: no browser. publication: real browser at 375/768/1440, light/dark, print, no-JS, reduced motion, network blocked. Findings carry rule, path, fix.'
      : 'Visual QA of the compiled page (quick preset: theme contrast, wide tables, long chart labels; no browser). Findings carry rule, severity, path and fix.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: SPEC_INPUT,
        html: {
          type: 'string',
          maxLength: AUDIT_HTML_MAX_LENGTH,
          description: 'A compiled page; use instead of spec. Its scripts do not run.',
        },
        preset: { type: 'string', enum: [...presets], description: 'Default quick.' },
        rubric: {
          type: 'string',
          enum: [...UI_AUDIT_RUBRICS],
          description: publication
            ? 'Add editorial hierarchy rules; advisory findings never error.'
            : 'Add structural editorial hierarchy rules; advisory findings never error.',
        },
        theme: THEME_INPUT,
        qgp: QGP_INPUT,
        ...(publication
          ? {
              timeoutMs: {
                type: 'integer',
                minimum: timeoutLimits.min,
                maximum: timeoutLimits.max,
                description: 'Browser budget for publication; default 60000.',
              },
            }
          : {}),
      },
      additionalProperties: false,
    },
  };
}

export interface AuditUiArgs {
  /** The spec, or the compiled HTML. */
  input: unknown;
  preset: UiAuditPreset;
  /** False when the caller left `preset` out, so a QGP profile may choose it. */
  explicitPreset: boolean;
  /** The checked `qgp` argument, when given. */
  qgp?: unknown;
  rubric?: UiAuditRubric;
  theme?: string;
  timeoutMs?: number;
}

/** Check `audit-ui` arguments against what this server runs and the budget it allows. */
export function auditUiArgs(
  args: Record<string, unknown>,
  presets: readonly UiAuditPreset[],
  timeoutLimits: AuditUiTimeoutLimits = AUDIT_UI_TIMEOUT_LIMITS,
): AuditUiArgs {
  if ((args.spec === undefined) === (args.html === undefined)) {
    throw new ToolArgumentError('pass exactly one of "spec" or "html"');
  }
  const preset = optionalString(args, 'preset') ?? 'quick';
  if (!(UI_AUDIT_PRESETS as readonly string[]).includes(preset)) {
    throw new ToolArgumentError(`"preset" must be one of ${UI_AUDIT_PRESETS.join(', ')}`);
  }
  if (!(presets as readonly string[]).includes(preset)) {
    throw new ToolArgumentError(
      `the ${preset} preset needs a browser, which this server does not run; use quick, or run ak-render audit-ui locally`,
    );
  }
  const rubric = optionalString(args, 'rubric');
  if (rubric !== undefined && !(UI_AUDIT_RUBRICS as readonly string[]).includes(rubric)) {
    throw new ToolArgumentError(`"rubric" must be one of ${UI_AUDIT_RUBRICS.join(', ')}`);
  }
  let input: unknown = args.spec;
  if (args.html !== undefined) {
    const html = requireString(args, 'html');
    if (html.length > AUDIT_HTML_MAX_LENGTH) {
      throw new ToolArgumentError(`"html" is longer than ${AUDIT_HTML_MAX_LENGTH} characters`);
    }
    if (!/^\uFEFF?\s*</u.test(html)) throw new ToolArgumentError('"html" must be an HTML document');
    input = html;
  }
  const timeoutMs = args.timeoutMs;
  if (
    timeoutMs !== undefined &&
    (typeof timeoutMs !== 'number' ||
      !Number.isInteger(timeoutMs) ||
      timeoutMs < timeoutLimits.min ||
      timeoutMs > timeoutLimits.max)
  ) {
    throw new ToolArgumentError(
      `"timeoutMs" must be an integer from ${timeoutLimits.min} to ${timeoutLimits.max}`,
    );
  }
  const theme = optionalTheme(args);
  const qgp = qgpArgument(args.qgp, knownUiRule);
  return {
    input,
    preset: preset as UiAuditPreset,
    explicitPreset: args.preset !== undefined,
    ...(qgp === undefined ? {} : { qgp }),
    ...(rubric === undefined ? {} : { rubric: rubric as UiAuditRubric }),
    ...(theme === undefined ? {} : { theme }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  };
}

/**
 * The preset a call runs: the caller's, else the QGP profile's when this
 * server runs it, else quick. A profile that needs a browser this server lacks
 * still runs quick, and its receipt says what is missing.
 */
export function effectiveAuditPreset(
  parsed: AuditUiArgs,
  presets: readonly UiAuditPreset[],
  qgp: UiQgpOptions | undefined,
): UiAuditPreset {
  if (parsed.explicitPreset || qgp === undefined) return parsed.preset;
  try {
    const policy = resolveUiQgpPolicy(qgp);
    return policy.activation === 'on' && presets.includes(policy.preset) ? policy.preset : 'quick';
  } catch (error) {
    if (error instanceof QgpPolicyError) throw new ToolArgumentError(error.message);
    throw error;
  }
}

/** `audit-ui` for a server with no browser: the quick preset only (the remote server's quick path). */
export const AUDIT_UI_QUICK_TOOL: McpTool<unknown, ToolResult | Promise<ToolResult>> = {
  ...auditUiDefinition(['quick']),
  run: (args) => {
    const parsed = auditUiArgs(args, ['quick']);
    const options = {
      ...(parsed.theme === undefined ? {} : { theme: parsed.theme }),
      ...(parsed.rubric === undefined ? {} : { rubric: parsed.rubric }),
    };
    if (parsed.qgp === undefined) return text(auditUiQuick(parsed.input, options));
    return auditUiWithQgp(
      parsed.input,
      {
        ...options,
        preset: 'quick',
        qgp: { invocation: parsed.qgp, site: 'remote', projectFloor: true },
      },
      runQuickUiAudit,
    ).then(text, (error: unknown) => {
      if (error instanceof QgpPolicyError) throw new ToolArgumentError(error.message);
      throw error;
    });
  },
};

const COMPOSE_INPUT = composeToolInputSchema();
const COMPOSE_PROPERTIES = {
  ...(COMPOSE_INPUT.properties as Record<string, unknown>),
  dryRun: {
    type: 'boolean',
    description: 'Expand and validate only; returns the spec instead of rendering.',
  },
  returnSpec: {
    type: 'boolean',
    description: 'Also return the expanded Page Spec as YAML, for later edits.',
  },
};

const COMPOSE_DESCRIPTION =
  'One call: build a page from a typed intent and content slots (schema: describe {intent}). Returns a summary and diagnostics, never HTML; dryRun or returnSpec add the spec as YAML.';

/** The shared half of `compose`: argument checks and expansion. */
export interface ComposeToolStep {
  composed: ComposeSpecResult & { spec: NonNullable<ComposeSpecResult['spec']> };
  dryRun: boolean;
  returnSpec: boolean;
}

/** Reject a non-boolean flag before any work or metering happens. */
export function checkComposeFlags(args: Record<string, unknown>): void {
  for (const key of ['dryRun', 'returnSpec'] as const) {
    if (args[key] !== undefined && typeof args[key] !== 'boolean') {
      throw new ToolArgumentError(`"${key}" must be a boolean`);
    }
  }
}

/**
 * Check the compose arguments and expand them. A failed expansion is returned
 * as the tool result, carrying every diagnostic with its path.
 */
export function composeToolStep(
  args: Record<string, unknown>,
  themeCatalog?: ThemeCatalog,
): ComposeToolStep | ToolResult {
  checkComposeFlags(args);
  const { intent, content, theme } = args;
  const composed = composeSpec(
    { intent, content, ...(theme === undefined ? {} : { theme }) },
    themeCatalog === undefined ? {} : { themeCatalog },
  );
  if (!composed.ok || composed.spec === undefined) {
    return failure({ ok: false, ...boundedDiagnostics(composed.diagnostics) });
  }
  return {
    composed: { ...composed, spec: composed.spec },
    dryRun: args.dryRun === true,
    returnSpec: args.returnSpec === true,
  };
}

export function isComposeToolStep(value: ComposeToolStep | ToolResult): value is ComposeToolStep {
  return 'composed' in value;
}

/** The reply fields every transport adds to its own render summary. */
export function composeReplyExtras(step: ComposeToolStep): Record<string, unknown> {
  const warnings = step.composed.diagnostics.filter((item) => item.severity === 'warning');
  return {
    ...(warnings.length === 0 ? {} : { diagnostics: warnings }),
    ...(step.returnSpec || step.dryRun ? { spec: stringify(step.composed.spec) } : {}),
  };
}

/** `compose` as the local stdio server runs it: the HTML goes to a file. */
export const LOCAL_COMPOSE_DEFINITION: McpToolDefinition = {
  name: 'compose',
  annotations: LOCAL_FILE_WRITE,
  description: `${COMPOSE_DESCRIPTION} HTML goes to out.`,
  inputSchema: {
    ...COMPOSE_INPUT,
    properties: {
      ...COMPOSE_PROPERTIES,
      // Only the local server composes decks, from content {report, durationMinutes}.
      intent: { type: 'string', enum: [...COMPOSE_INTENTS, 'deck-outline'] },
      out: {
        type: 'string',
        description:
          'HTML file to write (.html or .htm); required unless dryRun. Relative paths resolve against the server working directory.',
      },
    },
  },
};

/** `compose` as a remote server runs it: the HTML is stored behind a URL. */
export const REMOTE_COMPOSE_DEFINITION: McpToolDefinition = {
  name: 'compose',
  annotations: REMOTE_PUBLISH,
  description: `${COMPOSE_DESCRIPTION} HTML at artifactUrl.`,
  inputSchema: {
    ...COMPOSE_INPUT,
    properties: {
      ...COMPOSE_PROPERTIES,
      share: {
        type: 'boolean',
        description: 'Publish as an expiring share link. Requires the share grant.',
      },
    },
  },
};

/** The local server's alternative to `spec`: a spec file under its working directory. */
export const SPEC_FILE_INPUT = {
  type: 'string',
  description: 'Spec file (.yaml, .yml or .json) under the working directory, instead of spec.',
};

/** `render` as the local stdio server runs it: the HTML goes to a file. */
export const LOCAL_RENDER_DEFINITION: McpToolDefinition = {
  name: 'render',
  annotations: LOCAL_FILE_WRITE,
  description:
    'Compile a Page Spec and write the standalone HTML to `out`. Returns a summary (bytes, hash, features, warnings), never the HTML itself.',
  inputSchema: {
    type: 'object',
    properties: {
      spec: SPEC_INPUT,
      file: SPEC_FILE_INPUT,
      out: {
        type: 'string',
        description:
          'HTML file to write (.html or .htm). A relative path resolves against the server working directory; an absolute path is used as given.',
      },
      theme: THEME_INPUT,
      allowOverflow: {
        type: 'boolean',
        description: 'Deck only: render although content is cut off, as --allow-overflow does.',
      },
    },
    required: ['out'],
    additionalProperties: false,
  },
};

/**
 * `render` as a remote server runs it. A remote server cannot write into the
 * caller's filesystem, so the artifact is stored behind a URL instead and the
 * reply is the same compact summary plus that URL.
 */
export const REMOTE_RENDER_DEFINITION: McpToolDefinition = {
  name: 'render',
  annotations: REMOTE_PUBLISH,
  description:
    'Compile a Page Spec and store the HTML behind a URL. Returns a summary (bytes, hash, features, warnings, artifactUrl, expiresAt), never the HTML. Short-lived unless `share` is true.',
  inputSchema: {
    type: 'object',
    properties: {
      spec: SPEC_INPUT,
      theme: THEME_INPUT,
      share: {
        type: 'boolean',
        description:
          'Publish the artifact as an expiring share link instead of a short-lived one. Requires the share grant.',
      },
      retainSpec: {
        type: 'boolean',
        description:
          'Also keep the spec source, with the same owner and expiry as the artifact, so artifact-export can hand it back for local editing. Off by default.',
      },
    },
    required: ['spec'],
    additionalProperties: false,
  },
};

/** Formats `artifact-export` can return a download URL for. */
export const ARTIFACT_EXPORT_FORMATS = ['html', 'png', 'pdf', 'spec'] as const;
export type ArtifactExportFormat = (typeof ARTIFACT_EXPORT_FORMATS)[number];

/**
 * Remote only: a local render already wrote the file, so there is nothing to
 * fetch back. The result carries URLs, never the bytes.
 */
export const REMOTE_ARTIFACT_EXPORT_DEFINITION: McpToolDefinition = {
  name: 'artifact-export',
  annotations: {
    // Mints download links to a page the caller already published and may
    // store its PNG or PDF once for reuse. No new content leaves the
    // conversation and nothing is replaced, so only readOnlyHint is false.
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  },
  description:
    'Signed, expiring download URLs for an artifact or share you rendered: html, png, pdf, or spec (only when rendered with retainSpec). Returns URLs, never the content.',
  inputSchema: {
    type: 'object',
    properties: {
      artifact: {
        type: 'string',
        maxLength: 512,
        description: 'The artifactUrl render returned, or its id.',
      },
      formats: {
        type: 'array',
        items: { type: 'string', enum: [...ARTIFACT_EXPORT_FORMATS] },
        minItems: 1,
        uniqueItems: true,
        description: 'Defaults to ["html"]. png and pdf are produced once and then reused.',
      },
    },
    required: ['artifact'],
    additionalProperties: false,
  },
};

export const THEMES_DEFINITION: McpToolDefinition = {
  name: 'themes',
  annotations: READ_ONLY,
  description:
    'Choose a theme: one line per preset (mood, best-for, fonts, light background/text/accent colours), plus preset files found on disk and any that failed to load. Pass name for one preset in full.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'One preset: description and light and dark colours.' },
    },
    additionalProperties: false,
  },
};

/** The compact render summary every transport returns instead of the HTML. */
export interface RenderSummary {
  bytes: number;
  hash: string;
  title: string;
  theme: string;
  features: CompileResult['features'];
  nodes: number;
  warnings: CompileResult['warnings'];
}

export function renderSummary(result: CompileResult): RenderSummary {
  return {
    bytes: result.bytes,
    hash: result.hash,
    title: result.ir.meta.title,
    theme: result.theme.name,
    features: result.features,
    nodes: result.ir.nodes.length,
    warnings: result.warnings,
  };
}

/** The `themes` reply: one line per preset sorted by name, or one preset in full. */
export function themesResult(
  themes: Pick<ThemeCatalog, 'entries' | 'problems'>,
  args: Record<string, unknown> = {},
): ToolResult {
  const names = Object.keys(themes.entries).sort();
  const name = optionalString(args, 'name');
  if (name !== undefined) {
    const entry = Object.hasOwn(themes.entries, name) ? themes.entries[name] : undefined;
    if (entry === undefined) {
      throw new ToolArgumentError(
        `unknown theme preset ${JSON.stringify(name.slice(0, 64))}; presets: ${names.join(', ')}`,
      );
    }
    return text(presetDetail(themes.entries, entry));
  }
  // One preset per line: the listing is read by a model, and indentation costs tokens.
  const lines = names.map((key) =>
    JSON.stringify(presetSummary(themes.entries, themes.entries[key] as PresetEntry)),
  );
  // A preset file that failed to load is reported, not silently dropped.
  return text(
    `{"default":${JSON.stringify(DEFAULT_PRESET)},"colors":"light background, text, accent","presets":[\n${lines.join(',\n')}\n],"problems":${JSON.stringify(themes.problems)}}`,
  );
}

/**
 * `themes` for a server with no project or user presets on disk, such as a
 * remote one: the built-in presets, in the same reply shape as the local tool.
 */
export const BUILTIN_THEMES_TOOL: McpTool<unknown> = {
  ...THEMES_DEFINITION,
  description:
    'Choose a theme: one line per built-in preset (mood, best-for, fonts, light background/text/accent colours). Pass name for one preset in full.',
  run: (args) => themesResult({ entries: builtinPresetEntries(), problems: [] }, args),
};
