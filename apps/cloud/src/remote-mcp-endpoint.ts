/**
 * The remote MCP endpoint: `POST /mcp` over Streamable HTTP.
 *
 * This is the package's transport-independent MCP server wired to the worker.
 * Tool names, descriptions and schemas come from the shared tool contract; the
 * HTTP framing comes from the package's Fetch-API transport. What this module
 * adds is what only a hosted server needs:
 *
 *   - authorization per tool, with the same scopes as the REST routes;
 *   - the same per-subject rate limits, so MCP is not a way around REST limits;
 *   - the same request, output and node budgets (the body ceiling here, the
 *     output and node ceilings inside `renderArtifact`);
 *   - a stored artifact URL in place of a filesystem path for `render`;
 *   - error results that never carry an internal message.
 *
 * `catalog`, `search-catalog`, `describe`, `recipes`, `recipe` and `themes`
 * answer without a bearer so a client can discover the server before it is
 * configured with a token. They take no spec and read only static compiler
 * data (a search query is at most 200 characters), but each call still builds a response of
 * several kilobytes, so they count per client IP, and the transport caps a
 * batch at 16 members. `validate` and `repair` parse an arbitrary spec, so they need a
 * bearer with the render grant and counts against its own limit.
 *
 * A request that presents a bearer is authenticated before any message runs.
 * A rejected bearer answers HTTP 401 with `WWW-Authenticate: Bearer`, which is
 * what an MCP client expects from a protected resource. Where OAuth is enabled
 * (`OAUTH_RESOURCE`), a request without a bearer gets the same 401, carrying
 * the protected-resource metadata URL so the client can sign in. Otherwise it
 * is still served: discovery works, and `validate`/`compose`/`render` answer a tool
 * error with code `UNAUTHENTICATED`.
 */

import { auditUi } from '../../../src/audit/ui-audit.js';
import { isRenderError } from '../../../src/errors.js';
import { handleMcpHttpRequest } from '../../../src/mcp/mcp-http-transport.js';
import {
  JSON_RPC_ERRORS,
  rpcError,
  ToolArgumentError,
  SUPPORTED_VERSIONS,
  text,
  type ToolResult,
} from '../../../src/mcp/mcp-protocol.js';
import {
  ARTIFACT_EXPORT_FORMATS,
  type ArtifactExportFormat,
  auditMotionTool,
  AUDIT_UI_QUICK_TOOL,
  AUDIT_UI_TIMEOUT_LIMITS,
  auditUiArgs,
  effectiveAuditPreset,
  auditUiDefinition,
  BUILTIN_THEMES_TOOL,
  CATALOG_TOOL,
  composeReplyExtras,
  checkComposeFlags,
  checkSpecArgument,
  composeToolStep,
  DESCRIBE_ICON_TOOL,
  DESCRIBE_TOOL,
  ICON_PACKS_TOOL,
  isComposeToolStep,
  type McpTool,
  MOTIONS_TOOL,
  PATCH_TOOL,
  optionalTheme,
  RECIPE_TOOL,
  RECIPES_TOOL,
  REMOTE_ARTIFACT_EXPORT_DEFINITION,
  REMOTE_COMPOSE_DEFINITION,
  REMOTE_RENDER_DEFINITION,
  SEARCH_CATALOG_TOOL,
  SEARCH_ICONS_TOOL,
  REPAIR_TOOL,
  VALIDATE_TOOL,
} from '../../../src/mcp/mcp-tool-definitions.js';
import { REMOTE_SKILLS } from '../../../src/mcp/skills/skill-methods.js';
import { PACKAGE_NAME, VERSION } from '../../../src/version.js';
import {
  type AuthOutcome,
  authenticate,
  bearerChallenge,
  type Principal,
} from './auth.js';
import type { Env } from './bindings.js';
import { browserRenderingLauncher, canRunPublicationAudit } from './browser-rendering-audit.js';
import { MAX_REQUEST_BYTES } from './config.js';
import { exportLinks, parseArtifactRef } from './download.js';
import { oauthConfig } from './oauth-access-token.js';
import {
  buildShaOf,
  type FailureContext,
  reportFailure,
} from './failure.js';
import { classify, isNewerContract } from './failure-classify.js';
import { checkRateLimit, clientIp, rateLimitFailure } from './rate-limit.js';
import {
  admit,
  badArgument,
  guard,
  type RemoteMcpContext,
  type RemoteTool,
  toolFailure,
} from './remote-mcp-guard.js';
import { REMOTE_DESTINATION_TOOL } from './remote-destination-tool.js';
import { REMOTE_DOCUMENT_TOOL } from './remote-document-tool.js';
import { documentsListed } from './document-contract.js';
import { REMOTE_PUBLISH_TOOL } from './remote-publish-tool.js';
import { renderArtifact, renderProfile, retainedSpec } from './render.js';
import { createArtifact, createShare, storageFailure } from './share.js';

/** Points at the served skill; only a client that can read `skill://` gets it. */
const REMOTE_SKILL_NOTE =
  'The ak-render skill (skill://ak-render/SKILL.md) covers theme choice, common diagnostics, charts and the edit loop.';

export const REMOTE_INSTRUCTIONS = `AK Render compiles a Page Spec (YAML or JSON) into one self-contained, offline HTML file.
Fastest path: compose builds a whole page from a typed intent and content (investment-report, news-digest; describe with intent gives its content schema) in one call; pass dryRun or returnSpec to get the Page Spec back for edits.
Full control: call catalog once (or search-catalog with a few words), describe only the block types you plan to use (several at once with types, compact: true for the short form), find icons by meaning with search-icons (describe-icon, icon-packs for detail), find motion recipes with motions, optionally start from a recipe (list them with recipes), validate the spec and fix every diagnostic by its JSON path (repair applies the safe fixes; validate with suggest: true lists the rest as JSON Patches; audit-motion checks the motion it names), then render (themes helps choose a preset). publish does the whole loop in one call (compose or validate, safe repair, compile, quick audit, store, read back) and returns a receipt whose artifactUrl is confirmed by a hash readback; visibility: share makes it a public link, and the same idempotencyKey replays instead of storing twice. For a durable report pass destination and path (destination with action list names them): each change becomes an immutable version behind a stable canonicalUrl that outlives preview links; visibility: public exposes it only where the destination allows, and destination versions, rollback, visibility and revoke manage it. For a later edit, send patch ops (paths like /blocks/@<id>/title) instead of rewriting the spec.
On this remote server render stores the page and returns its artifactUrl and a short summary, never the HTML. Pass share: true for a longer-lived share link, and retainSpec: true to keep the spec for later local editing.
artifact-export turns an artifactUrl into signed download URLs for html, png, pdf or the retained spec.
audit-ui quick needs no browser; publication runs a real browser here too, under its own stricter limit.
validate, repair, patch, audit-motion, audit-ui, compose, publish, render, artifact-export and destination need an AgentKit API key or OAuth access token as the bearer in the Authorization header.
Describe meaning, not presentation: the compiler owns layout, colour, typography and motion.`;

export type { RemoteMcpContext } from './remote-mcp-guard.js';

/** A tool that answers without a bearer, counted per client IP. */
function anonymous(tool: McpTool<unknown>): RemoteTool {
  return {
    ...tool,
    auth: 'none',
    run: async (args, context) => {
      const limited = await checkRateLimit(context.env, 'anon-ip', context.clientIp);
      if (!limited.ok) {
        return toolFailure(context, tool.name, rateLimitFailure('anon-ip', limited.reason));
      }
      return tool.run(args, context);
    },
  };
}

const REMOTE_REPAIR_TOOL: RemoteTool = {
  ...REPAIR_TOOL,
  auth: 'render',
  run: async (args, context) => {
    // Up to REPAIR_MAX_ATTEMPTS revalidations per call: charged like a render.
    const guarded = await guard(context, REPAIR_TOOL.name, ['render'], 'render');
    if (!guarded.ok) return guarded.result;
    return REPAIR_TOOL.run(args, context);
  },
};

const REMOTE_VALIDATE_TOOL: RemoteTool = {
  ...VALIDATE_TOOL,
  auth: 'render',
  run: async (args, context) => {
    const guarded = await guard(context, VALIDATE_TOOL.name, ['render'], 'validate');
    if (!guarded.ok) return guarded.result;
    return VALIDATE_TOOL.run(args, context);
  },
};

/** `patch` is metered like `validate`: it parses and validates, and stores nothing. */
const REMOTE_PATCH_TOOL: RemoteTool = {
  ...PATCH_TOOL,
  auth: 'render',
  run: async (args, context) => {
    const guarded = await guard(context, PATCH_TOOL.name, ['render'], 'validate');
    if (!guarded.ok) return guarded.result;
    return PATCH_TOOL.run(args, context);
  },
};

/**
 * The Worker refuses request bodies over MAX_REQUEST_BYTES. The schema states
 * that as an upper bound on the page: the envelope, escaping and multi-byte
 * characters all count against the same cap, so a page near it can still be
 * refused.
 */
const AUDIT_MOTION_REMOTE = auditMotionTool<RemoteMcpContext>('remote');
const AUDIT_MOTION_PROPERTIES = AUDIT_MOTION_REMOTE.inputSchema.properties as Record<string, object>;
const REMOTE_AUDIT_MOTION_SCHEMA = {
  ...AUDIT_MOTION_REMOTE.inputSchema,
  properties: {
    ...AUDIT_MOTION_PROPERTIES,
    html: { ...AUDIT_MOTION_PROPERTIES.html, maxLength: MAX_REQUEST_BYTES },
  },
};

const REMOTE_AUDIT_MOTION_TOOL: RemoteTool = {
  ...AUDIT_MOTION_REMOTE,
  auth: 'render',
  inputSchema: REMOTE_AUDIT_MOTION_SCHEMA,
  run: async (args, context) => {
    const guarded = await guard(context, AUDIT_MOTION_REMOTE.name, ['render'], 'validate');
    if (!guarded.ok) return guarded.result;
    return AUDIT_MOTION_REMOTE.run(args, context);
  },
};

/**
 * `audit-ui` with both presets. `quick` needs no browser and is counted like
 * `validate`. `publication` runs the shared audit core in a Browser Run session
 * (see browser-rendering-audit.ts) with the local budget and every request
 * blocked, and counts against its own `audit` limit. A deployment without the
 * binding refuses it with `AUDIT_UNAVAILABLE` before anything is counted.
 */
const AUDIT_UI_PRESETS = ['quick', 'publication'] as const;
/**
 * The remote browser budget. A Browser Run session counts against the whole
 * account's concurrent-browser limit while it is open, so one caller may hold
 * one for at most a minute (the local default), not the local 300 s ceiling.
 */
export const REMOTE_AUDIT_UI_TIMEOUT_LIMITS = { min: AUDIT_UI_TIMEOUT_LIMITS.min, max: 60_000 } as const;
const AUDIT_UI_DEFINITION = auditUiDefinition(AUDIT_UI_PRESETS, REMOTE_AUDIT_UI_TIMEOUT_LIMITS);
const AUDIT_UI_PROPERTIES = AUDIT_UI_DEFINITION.inputSchema.properties as Record<string, object>;

/** Advice for a publication audit this deployment cannot run. */
export const AUDIT_UNAVAILABLE_REMEDIATION =
  'This deployment has no Browser Run binding, so the publication preset cannot run here. Run `ak-render audit-ui <spec> --preset publication` locally, or call audit-ui with preset quick.';

/** Advice when Browser Run could not start a session for the audit. */
export const AUDIT_FAILED_REMEDIATION =
  'Browser Run could not start a browser for the audit; retry once later, or run `ak-render audit-ui <spec> --preset publication` locally.';

const REMOTE_AUDIT_UI_TOOL: RemoteTool = {
  ...AUDIT_UI_DEFINITION,
  auth: 'render',
  inputSchema: {
    ...AUDIT_UI_DEFINITION.inputSchema,
    properties: {
      ...AUDIT_UI_PROPERTIES,
      html: { ...AUDIT_UI_PROPERTIES.html, maxLength: MAX_REQUEST_BYTES },
    },
  },
  run: async (args, context) => {
    const operation = AUDIT_UI_DEFINITION.name;
    // Scope first; the rate-limit class depends on the preset, counted below.
    const authorized = await admit(context, ['render'], undefined);
    if (!authorized.ok) return toolFailure(context, operation, authorized.failure);
    const parsed = auditUiArgs(args, AUDIT_UI_PRESETS, REMOTE_AUDIT_UI_TIMEOUT_LIMITS);
    const { input, rubric, theme, timeoutMs } = parsed;
    const binding = context.env.BROWSER;
    const browser = canRunPublicationAudit(binding) ? binding : undefined;
    // A QGP profile may choose the preset only among what this deployment runs:
    // without Browser Run it runs quick, and the receipt says what is missing.
    // Only the invocation layer exists here; the host grants nothing (no vision).
    const qgp = parsed.qgp === undefined ? undefined : { invocation: parsed.qgp, site: 'remote' as const, projectFloor: true };
    const preset = effectiveAuditPreset(
      parsed,
      browser === undefined ? ['quick'] : AUDIT_UI_PRESETS,
      qgp,
    );
    if (preset === 'publication' && browser === undefined) {
      return toolFailure(context, operation, {
        ...classify({
          status: 501,
          code: 'AUDIT_UNAVAILABLE',
          message: 'this deployment has no Browser Run binding, so the publication audit is disabled',
        }),
        remediation: AUDIT_UNAVAILABLE_REMEDIATION,
      });
    }
    const limit = preset === 'publication' ? 'audit' : 'validate';
    const limited = await checkRateLimit(context.env, limit, authorized.principal.subject);
    if (!limited.ok) {
      return toolFailure(context, operation, rateLimitFailure(limit, limited.reason));
    }
    if (preset === 'quick' || browser === undefined) {
      return AUDIT_UI_QUICK_TOOL.run({ ...args, ...(qgp === undefined ? {} : { preset: 'quick' }) }, context);
    }
    // An explicit allowlist: the Worker never forwards a filesystem option
    // (`baseDir`, `evidenceDir`, `executablePath`) to the audit core, so its
    // Node built-in paths stay unreachable here whatever the args grow.
    // `rubric` only adds in-page measurements and report rules, so it passes.
    const report = await auditUi(input, {
      preset,
      ...(qgp === undefined ? {} : { qgp }),
      ...(rubric === undefined ? {} : { rubric }),
      ...(theme === undefined ? {} : { theme }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      launch: browserRenderingLauncher(browser),
    });
    // Locally a launch failure is a finding whose fix is to install Playwright;
    // here it is a Browser Run fault (no session, or the account's browser
    // limit), so it gets the typed failure a caller can retry on.
    if (report.findings.some((finding) => finding.rule === 'audit/browser-unavailable')) {
      return toolFailure(context, operation, {
        ...classify({
          status: 502,
          code: 'AUDIT_FAILED',
          message: 'Browser Run did not start a browser session for the audit',
        }),
        remediation: AUDIT_FAILED_REMEDIATION,
        internal: 'audit:launch',
      });
    }
    return text(report);
  },
};

/** Check the `share` flag and run the guard for a storing call. */
async function guardStore(
  args: Record<string, unknown>,
  context: RemoteMcpContext,
  operation: string,
): Promise<{ ok: true; principal: Principal; share: boolean } | { ok: false; result: ToolResult }> {
  if (args.share !== undefined && typeof args.share !== 'boolean') {
    return { ok: false, result: badArgument(context, operation, '"share" must be a boolean') };
  }
  const share = args.share === true;
  // A shared render counts against `share` only, exactly like POST /v1/share:
  // each call consumes the one class that matches what it stores.
  const guarded = await guard(
    context,
    operation,
    share ? ['render', 'share'] : ['render'],
    share ? 'share' : 'render',
  );
  return guarded.ok ? { ...guarded, share } : guarded;
}

/**
 * Compile through the same path as POST /v1/render, budgets included, so the
 * stored bytes are exactly what the REST route would have returned, then store
 * the artifact and describe it.
 */
async function renderAndStore(
  spec: unknown,
  theme: string | undefined,
  principal: Principal,
  share: boolean,
  context: RemoteMcpContext,
  operation: string,
  retain = false,
): Promise<ToolResult | Record<string, unknown>> {
  // Keyed by the call's request id, like its failure envelope and header.
  const profile = renderProfile(context.env, context.requestId, operation);
  const rendered = renderArtifact({ spec, ...(theme === undefined ? {} : { theme }) }, profile);
  if (!rendered.ok) return toolFailure(context, operation, classify(rendered));
  // The retained spec is the caller's own input, kept only on request and
  // with the page's owner and expiry. A theme argument is not part of it, so
  // the export names the override for a local re-render.
  const options = retain
    ? {
        spec: retainedSpec(spec),
        ...(theme === undefined ? {} : { themeOverride: theme }),
      }
    : {};
  const create = share ? createShare : createArtifact;
  let stored: Awaited<ReturnType<typeof create>>;
  try {
    stored = await profile.time(share ? 'share' : 'store', () =>
      create(context.env, principal, rendered.artifact, context.now, options),
    );
  } catch (error) {
    // No URL, expiry or `shared: true` on a failed write, and a share is never
    // downgraded to a one-hour artifact.
    const failure = storageFailure(error);
    profile.finish(failure.code);
    return toolFailure(context, operation, failure);
  }
  profile.finish();
  return {
    ...rendered.artifact.summary,
    artifactUrl: `${context.origin}${stored.url}`,
    expiresAt: stored.expiresAt,
    shared: share,
    ...(retain ? { specRetained: true } : {}),
    version: rendered.artifact.version,
  };
}

function isToolResult(value: ToolResult | Record<string, unknown>): value is ToolResult {
  return Array.isArray(value.content);
}

const REMOTE_RENDER_TOOL: RemoteTool = {
  ...REMOTE_RENDER_DEFINITION,
  auth: 'render',
  run: async (args, context) => {
    checkSpecArgument(args.spec, 'this server cannot read files; send the YAML or JSON text');
    if (args.retainSpec !== undefined && typeof args.retainSpec !== 'boolean') {
      return badArgument(context, 'render', '"retainSpec" must be a boolean');
    }
    const guarded = await guardStore(args, context, 'render');
    if (!guarded.ok) return guarded.result;
    const stored = await renderAndStore(
      args.spec,
      optionalTheme(args),
      guarded.principal,
      guarded.share,
      context,
      'render',
      args.retainSpec === true,
    );
    return isToolResult(stored) ? stored : text(stored);
  },
};

const REMOTE_COMPOSE_TOOL: RemoteTool = {
  ...REMOTE_COMPOSE_DEFINITION,
  auth: 'render',
  run: async (args, context) => {
    checkComposeFlags(args);
    if (args.dryRun === true) {
      // A dry run stores nothing, so it is metered like validate.
      const guarded = await guard(context, 'compose', ['render'], 'validate');
      if (!guarded.ok) return guarded.result;
      const step = composeToolStep(args);
      return isComposeToolStep(step) ? text({ ok: true, ...composeReplyExtras(step) }) : step;
    }
    const guarded = await guardStore(args, context, 'compose');
    if (!guarded.ok) return guarded.result;
    const step = composeToolStep(args);
    if (!isComposeToolStep(step)) return step;
    // The theme is already in the composed spec.
    const stored = await renderAndStore(
      step.composed.spec,
      undefined,
      guarded.principal,
      guarded.share,
      context,
      'compose',
    );
    return isToolResult(stored) ? stored : text({ ok: true, ...stored, ...composeReplyExtras(step) });
  },
};

function exportFormats(value: unknown): ArtifactExportFormat[] | undefined {
  if (value === undefined) return ['html'];
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const known = ARTIFACT_EXPORT_FORMATS as readonly unknown[];
  if (!value.every((entry) => known.includes(entry))) return undefined;
  // Duplicates collapse instead of failing: the answer is keyed by format.
  return [...new Set(value as ArtifactExportFormat[])];
}

/**
 * Signed download URLs for a page the caller owns. Reading needs the render
 * grant only, whichever kind the page is. A call that asks for png or pdf
 * counts against `export`, like POST /v1/screenshot, even when the file is
 * reused; any other call counts against `validate`. Either way it is counted
 * after authorization and before any storage read, so a refused or failing
 * call still pays for the reads it caused.
 */
const REMOTE_ARTIFACT_EXPORT_TOOL: RemoteTool = {
  ...REMOTE_ARTIFACT_EXPORT_DEFINITION,
  auth: 'render',
  run: async (args, context) => {
    const ref = parseArtifactRef(args.artifact);
    if (ref === undefined) {
      return badArgument(
        context,
        'artifact-export',
        '"artifact" must be an artifactUrl or share URL from render, or its id',
      );
    }
    const formats = exportFormats(args.formats);
    if (formats === undefined) {
      return badArgument(
        context,
        'artifact-export',
        `"formats" must be a non-empty list of ${ARTIFACT_EXPORT_FORMATS.join(', ')}`,
      );
    }
    const browser = formats.includes('png') || formats.includes('pdf');
    const guarded = await guard(
      context,
      'artifact-export',
      ['render'],
      browser ? 'export' : 'validate',
    );
    if (!guarded.ok) return guarded.result;
    const outcome = await exportLinks(
      context.env,
      guarded.principal.subject,
      ref,
      formats,
      context.now,
    );
    if (!outcome.ok) {
      const status = outcome.code === 'NOT_FOUND' ? 404 : outcome.code === 'EXPIRED' ? 410 : 502;
      return toolFailure(context, 'artifact-export', classify({ status, ...outcome }));
    }
    const downloads = Object.fromEntries(
      Object.entries(outcome.downloads).map(([format, path]) => [
        format,
        `${context.origin}${path}`,
      ]),
    );
    return text({
      kind: outcome.kind,
      id: outcome.id,
      expiresAt: outcome.expiresAt,
      urlsExpireAt: outcome.urlsExpireAt,
      downloads,
      ...(outcome.themeOverride === undefined ? {} : { themeOverride: outcome.themeOverride }),
    });
  },
};

/**
 * Remote tools: the stdio server's, in its order and with its names, then the
 * tools only a hosted server has.
 */
export const REMOTE_TOOLS: readonly RemoteTool[] = [
  anonymous(CATALOG_TOOL),
  anonymous(SEARCH_CATALOG_TOOL),
  anonymous(DESCRIBE_TOOL),
  anonymous(SEARCH_ICONS_TOOL),
  anonymous(DESCRIBE_ICON_TOOL),
  anonymous(ICON_PACKS_TOOL),
  anonymous(MOTIONS_TOOL),
  anonymous(RECIPES_TOOL),
  anonymous(RECIPE_TOOL),
  REMOTE_VALIDATE_TOOL,
  REMOTE_REPAIR_TOOL,
  REMOTE_PATCH_TOOL,
  REMOTE_AUDIT_MOTION_TOOL,
  REMOTE_AUDIT_UI_TOOL,
  REMOTE_COMPOSE_TOOL,
  REMOTE_PUBLISH_TOOL,
  REMOTE_RENDER_TOOL,
  anonymous(BUILTIN_THEMES_TOOL),
  // Remote only: a local render writes the file itself.
  REMOTE_ARTIFACT_EXPORT_TOOL,
  // Remote only: durable report destinations are configured per deployment.
  REMOTE_DESTINATION_TOOL,
];

/**
 * When `DOCUMENTS_ENABLED=1`, the `remoteDocuments` manifest surface
 * includes these tools alongside the base remote tools.
 */
export const REMOTE_DOCUMENT_TOOLS: readonly RemoteTool[] = [REMOTE_DOCUMENT_TOOL];

const WITH_DOCUMENTS: readonly RemoteTool[] = [...REMOTE_TOOLS, ...REMOTE_DOCUMENT_TOOLS];

/** The tools this deployment lists and runs. */
export function remoteTools(env: Pick<Env, 'DOCUMENTS_ENABLED'>): readonly RemoteTool[] {
  return documentsListed(env) ? WITH_DOCUMENTS : REMOTE_TOOLS;
}

/** What `GET /v1/version` reports: enough to tell whether a deploy is current. */
export interface RemoteVersion {
  name: string;
  version: string;
  /** Commit the Worker was built from, or null when the deploy did not say. */
  build: string | null;
  protocolVersions: readonly string[];
  tools: string[];
}

export function remoteVersion(env: Pick<Env, 'BUILD_SHA' | 'DOCUMENTS_ENABLED'>): RemoteVersion {
  return {
    name: PACKAGE_NAME,
    version: VERSION,
    build: buildShaOf(env),
    protocolVersions: SUPPORTED_VERSIONS,
    tools: remoteTools(env).map((tool) => tool.name),
  };
}

/**
 * A thrown error as a tool failure a stranger may see. Compiler and argument
 * errors keep their message, path and diagnostics, because the caller needs
 * them to fix the call; anything else is a generic `INTERNAL_ERROR` whose
 * server event keeps only the error's name.
 */
function remoteToolError(context: RemoteMcpContext, error: unknown): ToolResult {
  if (isRenderError(error)) {
    const failed = classify({
      status: 422,
      code: error.code,
      message: error.message,
      details: error.path ?? '$',
      ...(isNewerContract(error) ? { contractMismatch: true } : {}),
    });
    return toolFailure(context, 'tools/call', {
      ...failed,
      extra: {
        path: error.path ?? '$',
        ...(error.details?.diagnostics === undefined
          ? {}
          : { diagnostics: error.details.diagnostics }),
      },
    });
  }
  if (error instanceof ToolArgumentError) {
    return badArgument(context, 'tools/call', error.message);
  }
  return toolFailure(context, 'tools/call', {
    ...classify({ status: 500, code: 'INTERNAL_ERROR', message: 'the tool failed; try again later' }),
    internal: `unhandled:${error instanceof Error ? error.name : typeof error}`,
  });
}

/**
 * HTTP 401 for a rejected bearer, or a missing one where OAuth can supply it.
 * The JSON-RPC body is unchanged; the answer carries `x-request-id` and one
 * redacted failure event is logged under it, so a refused call is traceable.
 */
function rejectedBearer(request: Request, context: RemoteMcpContext, message: string): Response {
  const where: FailureContext = {
    requestId: context.requestId,
    buildSha: buildShaOf(context.env),
    surface: 'mcp',
    operation: 'POST /mcp',
  };
  reportFailure(
    { ...classify({ status: 401, code: 'UNAUTHENTICATED', message }), internal: 'auth:bearer' },
    where,
  );
  return new Response(JSON.stringify(rpcError(null, JSON_RPC_ERRORS.invalidRequest, message)), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'www-authenticate': bearerChallenge(request, context.env),
      'x-request-id': context.requestId,
    },
  });
}

export function handleMcp(request: Request, env: Env, now: Date): Promise<Response> {
  let principal: Promise<AuthOutcome> | undefined;
  const context: RemoteMcpContext = {
    env,
    now,
    origin: new URL(request.url).origin,
    clientIp: clientIp(request),
    // Resolved at most once per HTTP request: a batch authenticates once, and a
    // request without a bearer never reaches the entitlements endpoint.
    principal: () => {
      principal ??= authenticate(request, env, now.getTime());
      return principal;
    },
    requestId: crypto.randomUUID(),
  };
  return handleMcpHttpRequest(request, {
    tools: remoteTools(env),
    context,
    instructions: REMOTE_INSTRUCTIONS,
    skillNote: REMOTE_SKILL_NOTE,
    skills: REMOTE_SKILLS,
    maxRequestBytes: MAX_REQUEST_BYTES,
    toolError: (error) => remoteToolError(context, error),
    // A presented bearer is checked before any message runs, so a rejected one
    // is an HTTP 401 an MCP client can act on, not a tool result.
    //
    // Where OAuth is enabled, a request without a bearer is refused the same
    // way: that 401 and its `resource_metadata` are what make an MCP client
    // start the sign-in flow. Without OAuth there is no way for a client to
    // obtain a token interactively, so discovery stays anonymous.
    preflight: async () => {
      if (!request.headers.has('authorization')) {
        return oauthConfig(env) === undefined
          ? undefined
          : rejectedBearer(request, context, 'a bearer token is required');
      }
      const outcome = await context.principal();
      return !outcome.ok && outcome.status === 401
        ? rejectedBearer(request, context, outcome.message)
        : undefined;
    },
  });
}
