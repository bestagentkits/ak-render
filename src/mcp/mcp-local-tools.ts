/**
 * The tool set the local stdio server runs.
 *
 * `catalog`, `search-catalog`, `describe`, `recipes`, `recipe` and `repair`
 * are the shared pure tools; `validate` is shared too, plus the missing-local-asset
 * check against the working directory. `audit-ui` adds the publication preset, which
 * launches a local browser. `render` and `compose` write the HTML to a file under the server's working directory and `themes`
 * discovers project and user presets on disk, which is why this module, unlike
 * the shared definitions, may touch the filesystem. Nothing here touches the
 * network.
 */

import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { createLocalAssetCheck } from '../assets/local-asset-check.js';
import { createModelResolver } from '../assets/model-assets.js';
import { createPointCloudResolver } from '../assets/point-cloud-assets.js';
import { auditUi } from '../audit/ui-audit.js';
import { deckOutlineInput } from '../cli-deck.js';
import { COMPOSE_INTENTS, compose as composeSpec } from '../compose/compose.js';
import { DECK_OUTLINE_INTENT } from '../deck/agent/outline-compose.js';
import {
  deckOutlineDescription,
  deckUnsupported,
  withDeckIntent,
} from '../deck/agent/outline-describe.js';
import type { ProfileStage, StageProfileReport, StageProfiler } from '../profile/stage-profile.js';
import { publish } from '../publish/publish.js';
import { createFileStore } from '../publish/publish-file-store.js';
import type { UiQgpOptions } from '../quality/qgp-audit.js';
import { QgpPolicyError } from '../quality/qgp-policy.js';
import { readQgpProjectPolicy } from '../quality/qgp-project-file.js';
import { compile } from '../render/render.js';
import { patchSpecFile } from '../spec/patch-file.js';
import { repairSpecFile } from '../spec/repair-file.js';
import { buildThemeCatalog, type ThemeCatalog } from '../theme/theme-catalog.js';
import { type McpAppsSurface, withRenderView } from './apps/mcp-app-view.js';
import type { McpDesigns } from './mcp-canvas-tool.js';
import {
  auditDeckTool,
  composeDeckTool,
  isDeckCompose,
  isDeckInput,
  renderDeckTool,
  validateDeckTool,
} from './mcp-deck.js';
import type { McpDocuments } from './mcp-document-tool.js';
import { exportTool } from './mcp-export-tool.js';
import { LOCAL_LIVE_TOOL, type LocalLiveHost } from './mcp-live-local.js';
import { LIVE_INSTRUCTIONS } from './mcp-live-tool.js';
import { failure, ToolArgumentError, type ToolResult, text } from './mcp-protocol.js';
import { LOCAL_PUBLISH_DEFINITION, publishToolArgs, receiptResult } from './mcp-publish-tool.js';
import {
  auditMotionTool,
  auditUiArgs,
  auditUiDefinition,
  CATALOG_TOOL,
  checkSpecArgument,
  composeReplyExtras,
  composeToolStep,
  DESCRIBE_ICON_TOOL,
  DESCRIBE_TOOL,
  effectiveAuditPreset,
  ICON_PACKS_TOOL,
  isComposeToolStep,
  LOCAL_COMPOSE_DEFINITION,
  LOCAL_FILE_WRITE,
  LOCAL_RENDER_DEFINITION,
  type McpTool,
  MOTIONS_TOOL,
  optionalTheme,
  PATCH_PROPERTIES,
  PATCH_TOOL,
  patchOptions,
  RECIPE_TOOL,
  RECIPES_TOOL,
  REPAIR_TOOL,
  renderSummary,
  requireString,
  SEARCH_CATALOG_TOOL,
  SEARCH_ICONS_TOOL,
  SPEC_FILE_INPUT,
  THEMES_DEFINITION,
  themesResult,
  VALIDATE_TOOL,
  validateToolResult,
} from './mcp-tool-definitions.js';

export interface McpContext {
  /** Directory relative `out` paths and theme discovery resolve against. */
  cwd: string;
  home: string;
  /** Receives one stage profile per tool call; profiling is off without it. */
  profile?: (report: StageProfileReport) => void;
  /** The current call's profiler, set by the transport when `profile` is on. */
  profiler?: StageProfiler;
  /** Present only with `AK_RENDER_DOCUMENTS_DIR`: the `document` tool's directory. */
  documents?: McpDocuments;
  /** Present only with `AK_RENDER_DESIGNS_DIR`: the `canvas` tool's folder. */
  designs?: McpDesigns;
  /** Present only when the server was started for live preview (`mcp --live`). */
  live?: LocalLiveHost;
  /** The experimental MCP App view's state; present only with `AK_RENDER_MCP_APPS=1`. */
  apps?: McpAppsSurface;
  /** Set by the transport for one call whose client gets the view's data. */
  view?: McpAppsSurface;
}

function staged<T>(context: McpContext, stage: ProfileStage, work: () => T): T {
  return context.profiler === undefined ? work() : context.profiler.time(stage, work);
}

function profilerOption(context: McpContext): { profiler?: StageProfiler } {
  return context.profiler === undefined ? {} : { profiler: context.profiler };
}

export const LOCAL_INSTRUCTIONS = `AK Render compiles a Page Spec (YAML or JSON) into one self-contained, offline HTML file.
Fastest path: compose builds a whole page from a typed intent and content (investment-report, news-digest; describe with intent gives its content schema) in one call; pass dryRun or returnSpec to get the Page Spec back for edits.
Full control: call catalog once (or search-catalog with a few words), describe only the block types you plan to use (several at once with types, compact: true for the short form), find icons by meaning with search-icons (describe-icon, icon-packs for detail), find motion recipes with motions, optionally start from a recipe (list them with recipes), validate the spec and fix every diagnostic by its JSON path (repair applies the safe fixes; validate with suggest: true lists the rest as JSON Patches; audit-motion checks the motion it names), then render to a file (themes helps choose a preset). publish does the whole loop in one call (compose or validate, safe repair, compile, quick audit, write, read back) and returns a receipt with the file path and hashes. audit-ui checks the page visually: quick needs no browser, publication runs a real one before you publish. For a later edit, patch the spec file in place (file plus ops, paths like /blocks/@<id>/title) instead of rewriting it, then render with file.
export turns a spec or a deck into PNG, PDF or (deck) PPTX with a local browser; show: true returns the PNG as an image you can look at. A slide deck (kind: deck) is its own document: describe deck, or compose with intent deck-outline. repair, audit-ui, audit-motion and publish also take file.
Describe meaning, not presentation: the compiler owns layout, colour, typography and motion.`;

/** Points at the served skill; only a client that can read `skill://` gets it. */
export const LOCAL_SKILL_NOTE =
  'The ak-render skill (skill://ak-render/SKILL.md) covers theme choice, common diagnostics, decks, charts and the edit loop.';

const HTML_FILE = /\.html?$/iu;
const SPEC_FILE = /\.(?:ya?ml|json)$/iu;

function themeCatalogFor(context: McpContext): ThemeCatalog {
  return buildThemeCatalog({ cwd: context.cwd, home: context.home, discovery: true });
}

const LOCAL_RENDER_TOOL: McpTool<McpContext, ToolResult | Promise<ToolResult>> = {
  ...LOCAL_RENDER_DEFINITION,
  run: (args, context) => {
    const out = resolve(context.cwd, requireString(args, 'out'));
    // The tool only ever writes pages; refusing other extensions keeps a
    // misdirected call from replacing a config or source file with HTML.
    if (!HTML_FILE.test(out)) throw new TypeError('"out" must end in .html or .htm');
    args = withSpecFile(args, context);
    if (isDeckInput(args.spec)) return renderDeckTool(args, context.cwd, out);
    refusePageOverflow(args, 'render');
    const theme = optionalTheme(args);
    const result = staged(context, 'compile', () =>
      compile(args.spec, {
        ...profilerOption(context),
        source: '<spec>',
        themeCatalog: themeCatalogFor(context),
        // Local models resolve against the server working directory, like audit-ui assets.
        modelResolver: createModelResolver(context.cwd),
        pointCloudResolver: createPointCloudResolver(context.cwd),
        localAssetCheck: createLocalAssetCheck(context.cwd),
        ...(theme === undefined ? {} : { theme }),
      }),
    );
    staged(context, 'handoff', () => {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, result.html, 'utf8');
    });
    const summary = text({ out, ...renderSummary(result) });
    // `content` stays the summary; the view gets a handle, never the HTML.
    return context.view === undefined ? summary : withRenderView(summary, result, context.view);
  },
};

/**
 * `audit-ui` with both presets. Relative assets resolve against the server
 * working directory; the browser blocks every network request.
 */
const AUDIT_UI_DEFINITION = auditUiDefinition(['quick', 'publication']);
const LOCAL_AUDIT_UI_TOOL: McpTool<McpContext, ToolResult | Promise<ToolResult>> = {
  ...AUDIT_UI_DEFINITION,
  inputSchema: acceptingFile(AUDIT_UI_DEFINITION.inputSchema),
  run: async (input, context) => {
    const args = fileAsSpec(input, context, ['html']);
    const parsed = auditUiArgs(args, ['quick', 'publication']);
    if (args.spec !== undefined && isDeckInput(args.spec)) return auditDeckTool(args);
    const qgp = localQgp(parsed.qgp, context);
    const preset = effectiveAuditPreset(parsed, ['quick', 'publication'], qgp);
    const audit = () =>
      auditUi(parsed.input, {
        ...(qgp === undefined || parsed.explicitPreset ? { preset } : {}),
        ...(qgp === undefined ? {} : { qgp }),
        ...(parsed.rubric === undefined ? {} : { rubric: parsed.rubric }),
        themeCatalog: themeCatalogFor(context),
        baseDir: context.cwd,
        ...(parsed.theme === undefined ? {} : { theme: parsed.theme }),
        ...(parsed.timeoutMs === undefined ? {} : { timeoutMs: parsed.timeoutMs }),
      });
    try {
      const report =
        context.profiler === undefined
          ? await audit()
          : await context.profiler.timeAsync('audit', audit);
      return text(report);
    } catch (error) {
      if (error instanceof QgpPolicyError) throw new ToolArgumentError(error.message);
      throw error;
    }
  },
};

/** The project layer from the working directory, read per call so an edit takes effect at once. */
function projectQgp(context: McpContext): unknown {
  try {
    return readQgpProjectPolicy(context.cwd);
  } catch (error) {
    if (error instanceof QgpPolicyError) throw new ToolArgumentError(error.message);
    throw error;
  }
}

/** QGP options for a local call: the invocation and project layers, local site. */
function localQgp(invocation: unknown, context: McpContext): UiQgpOptions | undefined {
  const project = projectQgp(context);
  if (invocation === undefined && project === undefined) return undefined;
  return {
    ...(invocation === undefined ? {} : { invocation }),
    ...(project === undefined ? {} : { project }),
    site: 'local',
    projectFloor: true,
  };
}

const AUDIT_MOTION_TOOL = auditMotionTool<McpContext>('local', projectQgp);
const LOCAL_AUDIT_MOTION_TOOL: typeof AUDIT_MOTION_TOOL = {
  ...AUDIT_MOTION_TOOL,
  inputSchema: acceptingFile(AUDIT_MOTION_TOOL.inputSchema),
  run: (input, context) => {
    const args = fileAsSpec(input, context, ['html']);
    return isDeckInput(args.spec)
      ? failure({ ok: false, message: deckUnsupported('audit-motion') })
      : AUDIT_MOTION_TOOL.run(args, context);
  },
};

const LOCAL_COMPOSE_TOOL: McpTool<McpContext> = {
  ...LOCAL_COMPOSE_DEFINITION,
  run: (args, context) => {
    if (isDeckCompose(args)) {
      return composeDeckTool(args, () => {
        const out = resolve(context.cwd, requireString(args, 'out'));
        if (!HTML_FILE.test(out)) throw new TypeError('"out" must end in .html or .htm');
        return out;
      });
    }
    const { intent, content } = args;
    if (typeof intent === 'string' && !(COMPOSE_INTENTS as readonly string[]).includes(intent)) {
      const { diagnostics } = composeSpec({ intent, content });
      return failure({ ok: false, diagnostics: withDeckIntent(diagnostics) });
    }
    const step = staged(context, 'compose', () => composeToolStep(args, themeCatalogFor(context)));
    if (!isComposeToolStep(step)) return step;
    if (step.dryRun) return text({ ok: true, ...composeReplyExtras(step) });
    const out = resolve(context.cwd, requireString(args, 'out'));
    if (!HTML_FILE.test(out)) throw new TypeError('"out" must end in .html or .htm');
    const result = staged(context, 'compile', () =>
      compile(step.composed.spec, {
        ...profilerOption(context),
        source: '<composed spec>',
        themeCatalog: themeCatalogFor(context),
        modelResolver: createModelResolver(context.cwd),
        pointCloudResolver: createPointCloudResolver(context.cwd),
        localAssetCheck: createLocalAssetCheck(context.cwd),
      }),
    );
    staged(context, 'handoff', () => {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, result.html, 'utf8');
    });
    return text({ ok: true, out, ...renderSummary(result), ...composeReplyExtras(step) });
  },
};

/**
 * Local `patch` also edits a spec file in place (`file`), so a small change
 * never resends the spec either way. The reply then carries no spec.
 */
const LOCAL_PATCH_TOOL: McpTool<McpContext> = {
  ...PATCH_TOOL,
  // With `file` it rewrites that spec in place.
  annotations: LOCAL_FILE_WRITE,
  description:
    'Edit a spec file in place (file) or a Page Spec (spec) with JSON Patch ops. Returns the new hash for baseHash, the changes and diagnostics; a file reply carries no spec.',
  inputSchema: {
    ...PATCH_TOOL.inputSchema,
    properties: {
      ...(PATCH_TOOL.inputSchema.properties as Record<string, unknown>),
      file: {
        type: 'string',
        description:
          'Spec file (.yaml, .yml or .json) to edit in place, relative to the working directory.',
      },
      ...PATCH_PROPERTIES,
    },
    required: ['ops'],
  },
  run: (args, context) => {
    if (args.file === undefined) {
      if (args.spec === undefined) throw new ToolArgumentError('pass "spec" or "file"');
      return PATCH_TOOL.run(args, context);
    }
    if (args.spec !== undefined) throw new ToolArgumentError('pass "spec" or "file", not both');
    const file = specFileInside(context.cwd, requireString(args, 'file'));
    const { source: _source, ...options } = patchOptions(args);
    let patched: ReturnType<typeof patchSpecFile>;
    try {
      patched = patchSpecFile(file, args.ops, options);
    } catch (error) {
      if (error instanceof TypeError) throw new ToolArgumentError(error.message);
      throw error;
    }
    const result = { file, ...patched };
    return result.ok ? text(result) : failure(result);
  },
};

/**
 * The real path of `file` when it is a non-empty file under the working
 * directory. An agent edits the project's specs, never a file elsewhere on the
 * machine.
 */
function specFileInside(cwd: string, file: string): string {
  let real: string;
  try {
    real = realpathSync(resolve(cwd, file));
  } catch {
    throw new ToolArgumentError(`${file} does not exist`);
  }
  const inside = relative(realpathSync(cwd), real);
  if (inside === '' || inside.split(sep)[0] === '..' || isAbsolute(inside)) {
    throw new ToolArgumentError(`${file} is outside the working directory`);
  }
  const stat = statSync(real);
  if (!stat.isFile()) {
    throw new ToolArgumentError(
      `${file} is ${stat.isDirectory() ? 'a directory' : 'not a regular file'}; pass the path of a spec file (.yaml, .yml or .json) instead`,
    );
  }
  if (readFileSync(real, 'utf8').trim() === '') {
    throw new ToolArgumentError(
      `${file} is empty; write a Page Spec into it, or pass the text as "spec" instead`,
    );
  }
  return real;
}

/**
 * `publish` to a file: the bounded workflow with a receipt. Only private pages
 * exist locally, so the schema offers no visibility.
 */
const LOCAL_PUBLISH_TOOL: McpTool<McpContext, Promise<ToolResult>> = {
  ...LOCAL_PUBLISH_DEFINITION,
  inputSchema: acceptingFile(LOCAL_PUBLISH_DEFINITION.inputSchema),
  run: async (input, context) => {
    const args = fileAsSpec(input, context, ['intent', 'content']);
    const outline =
      args.intent === DECK_OUTLINE_INTENT ||
      (typeof args.spec === 'string'
        ? deckOutlineInput(args.spec) !== undefined
        : (args.spec as { intent?: unknown } | undefined)?.intent === DECK_OUTLINE_INTENT);
    if (outline || (args.spec !== undefined && isDeckInput(args.spec))) {
      return failure({ ok: false, message: deckUnsupported('publish', outline) });
    }
    const parsed = publishToolArgs(args);
    const out = resolve(context.cwd, requireString(args, 'out'));
    if (!HTML_FILE.test(out)) throw new ToolArgumentError('"out" must end in .html or .htm');
    const specOut =
      args.specOut === undefined ? undefined : resolve(context.cwd, requireString(args, 'specOut'));
    if (specOut !== undefined && !SPEC_FILE.test(specOut)) {
      throw new ToolArgumentError('"specOut" must end in .yaml, .yml or .json');
    }
    const receipt = await publish(parsed.input, {
      store: createFileStore({ out, ...(specOut === undefined ? {} : { specOut }) }),
      quality: parsed.quality,
      retainSpec: parsed.retainSpec,
      ...(parsed.idempotencyKey === undefined ? {} : { idempotencyKey: parsed.idempotencyKey }),
      render: {
        themeCatalog: themeCatalogFor(context),
        modelResolver: createModelResolver(context.cwd),
        pointCloudResolver: createPointCloudResolver(context.cwd),
        localAssetCheck: createLocalAssetCheck(context.cwd),
      },
    });
    return receiptResult(receipt);
  },
};

/** `allowOverflow` speaks of slides: on a page it is refused, not ignored. */
function refusePageOverflow(args: Record<string, unknown>, tool: string): undefined {
  if (args.allowOverflow === true) {
    throw new ToolArgumentError(`"allowOverflow" has no effect on a page; call ${tool} without it`);
  }
}

/**
 * `file` in place of `spec`: after a `patch` of a spec file, the agent renders
 * or checks that file without reading it back into the call.
 */
function withSpecFile(args: Record<string, unknown>, context: McpContext): Record<string, unknown> {
  if (args.file === undefined) {
    checkSpecArgument(args.spec, 'pass the YAML or JSON text, or use "file" for a spec file');
    return args;
  }
  return fileAsSpec(args, context);
}

/** `args` with the text of `file` as `spec`; unchanged without a `file`. */
function fileAsSpec(
  args: Record<string, unknown>,
  context: McpContext,
  alternatives: readonly string[] = [],
): Record<string, unknown> {
  if (args.file === undefined) return args;
  const other = ['spec', ...alternatives].find((key) => args[key] !== undefined);
  if (other !== undefined) throw new ToolArgumentError(`pass "${other}" or "file", not both`);
  const file = specPath(context.cwd, requireString(args, 'file'));
  const { file: _file, ...rest } = args;
  return { ...rest, spec: readFileSync(file, 'utf8') };
}

/** A spec file under the working directory, by its real path. */
function specPath(cwd: string, name: string): string {
  const file = specFileInside(cwd, name);
  if (!SPEC_FILE.test(file)) {
    throw new ToolArgumentError('"file" must end in .yaml, .yml or .json');
  }
  return file;
}

/** A tool's schema with the local `file` argument beside `spec`. */
function acceptingFile(schema: Record<string, unknown>): Record<string, unknown> {
  return {
    ...schema,
    properties: {
      ...(schema.properties as Record<string, unknown>),
      file: SPEC_FILE_INPUT,
    },
  };
}

/** `validate` that also reports local image and media files missing under the working directory. */
const LOCAL_VALIDATE_TOOL: McpTool<McpContext> = {
  ...VALIDATE_TOOL,
  inputSchema: {
    ...VALIDATE_TOOL.inputSchema,
    properties: {
      ...(VALIDATE_TOOL.inputSchema.properties as Record<string, unknown>),
      file: SPEC_FILE_INPUT,
      allowOverflow: {
        type: 'boolean',
        description: 'Deck only: accept cut-off content, as --allow-overflow does.',
      },
    },
    required: [],
  },
  run: (input, context) => {
    const args = withSpecFile(input, context);
    return isDeckInput(args.spec)
      ? validateDeckTool(args, context.cwd)
      : (refusePageOverflow(args, 'validate') ??
          validateToolResult(args, createLocalAssetCheck(context.cwd), themeCatalogFor(context)));
  },
};

/** Local `repair` also fixes a spec file in place (`file`), as `patch` edits one. */
const LOCAL_REPAIR_TOOL: McpTool<McpContext> = {
  ...REPAIR_TOOL,
  annotations: LOCAL_FILE_WRITE,
  description:
    'Apply only the safe fixes to spec, or to a spec file in place (file), revalidate, and return the change log and what is left. A file reply carries no spec.',
  inputSchema: { ...acceptingFile(REPAIR_TOOL.inputSchema), required: [] },
  run: (args, context) => {
    const spec = args.file === undefined ? args.spec : fileAsSpec(args, context).spec;
    if (isDeckInput(spec)) return failure({ ok: false, message: deckUnsupported('repair') });
    if (args.file === undefined) return REPAIR_TOOL.run(args, context);
    if (args.mode !== undefined && args.mode !== 'safe') {
      throw new ToolArgumentError('"mode" must be "safe"');
    }
    const file = specPath(context.cwd, requireString(args, 'file'));
    let repaired: ReturnType<typeof repairSpecFile>;
    try {
      repaired = repairSpecFile(file);
    } catch (error) {
      if (error instanceof TypeError) throw new ToolArgumentError(error.message);
      throw error;
    }
    const result = { file, ...repaired };
    return result.ok ? text(result) : failure(result);
  },
};

/** `describe` that also answers for the intent only this server composes. */
const LOCAL_DESCRIBE_TOOL: McpTool<unknown> = {
  ...DESCRIBE_TOOL,
  inputSchema: {
    ...DESCRIBE_TOOL.inputSchema,
    properties: {
      ...(DESCRIBE_TOOL.inputSchema.properties as Record<string, unknown>),
      intent: {
        type: 'string',
        enum: [...COMPOSE_INTENTS, DECK_OUTLINE_INTENT],
        description: 'A compose intent: its summary, default theme and content JSON Schema.',
      },
    },
  },
  run: (args, context) =>
    args.intent === DECK_OUTLINE_INTENT && args.type === undefined && args.types === undefined
      ? text(deckOutlineDescription('mcp'))
      : DESCRIBE_TOOL.run(args, context),
};

const LOCAL_THEMES_TOOL: McpTool<McpContext> = {
  ...THEMES_DEFINITION,
  run: (args, context) => themesResult(themeCatalogFor(context), args),
};

/** Local tools, in the order an agent uses them. */
export const LOCAL_TOOLS: readonly McpTool<McpContext, ToolResult | Promise<ToolResult>>[] = [
  CATALOG_TOOL,
  SEARCH_CATALOG_TOOL,
  LOCAL_DESCRIBE_TOOL,
  SEARCH_ICONS_TOOL,
  DESCRIBE_ICON_TOOL,
  ICON_PACKS_TOOL,
  MOTIONS_TOOL,
  RECIPES_TOOL,
  RECIPE_TOOL,
  LOCAL_VALIDATE_TOOL,
  LOCAL_REPAIR_TOOL,
  LOCAL_PATCH_TOOL,
  LOCAL_AUDIT_MOTION_TOOL,
  LOCAL_AUDIT_UI_TOOL,
  LOCAL_COMPOSE_TOOL,
  LOCAL_PUBLISH_TOOL,
  LOCAL_RENDER_TOOL,
  exportTool(fileAsSpec),
  LOCAL_THEMES_TOOL,
];

/**
 * The tool set of a server started with `--live`: the local tools plus `live`.
 * The default server lists LOCAL_TOOLS only, so live costs nothing unless asked for.
 */
export const LOCAL_LIVE_TOOLS: readonly McpTool<McpContext, ToolResult | Promise<ToolResult>>[] = [
  ...LOCAL_TOOLS,
  LOCAL_LIVE_TOOL,
];

export const LOCAL_LIVE_INSTRUCTIONS = `${LOCAL_INSTRUCTIONS}\n${LIVE_INSTRUCTIONS}`;
