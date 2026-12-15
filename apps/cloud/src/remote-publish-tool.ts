/**
 * Remote MCP `publish`: the bounded workflow against private R2.
 *
 * Authorization and metering match `render`: a private page needs the render
 * grant and counts against `render`; a share needs the share grant too and
 * counts against `share`. Budgets match POST /v1/render. Every answer is a
 * receipt; a failed one carries the hosted failure envelope (with requestId
 * and buildSha) and is reported server-side first, without spec content.
 */

import { text, type ToolResult, failure } from '../../../src/mcp/mcp-protocol.js';
import {
  publishToolArgs,
  REMOTE_PUBLISH_DEFINITION,
} from '../../../src/mcp/mcp-publish-tool.js';
import { publish } from '../../../src/publish/publish.js';
import { type PublishFailureInit, publishFailure } from '../../../src/publish/publish-failure.js';
import type { PublishReceipt } from '../../../src/publish/publish-types.js';
import { PACKAGE_NAME, VERSION } from '../../../src/version.js';
import { checkNodes, checkOutputBytes } from './config.js';
import { buildShaOf, envelope, type Failure, type FailureCode, reportFailure } from './failure.js';
import { visibilityRefusal } from '../../../src/publish/destination/destination.js';
import { createDestinationStore } from '../../../src/publish/destination/destination-store.js';
import type { PublishStore } from '../../../src/publish/publish-types.js';
import { createR2PublishStore } from './publish-store.js';
import { DESTINATION_STATUS, hostedAccess } from './remote-destination-tool.js';
import { admit, failureWhere, type RemoteMcpContext, type RemoteTool } from './remote-mcp-guard.js';

const STATUS: Readonly<Record<string, number>> = {
  BAD_REQUEST: 400,
  SPEC_INVALID: 422,
  CONTRACT_MISMATCH: 422,
  OUTPUT_TOO_LARGE: 413,
  AUDIT_FAILED: 422,
  STORAGE_UNAVAILABLE: 503,
  VERIFY_FAILED: 503,
  TIMEOUT: 504,
  IDEMPOTENCY_CONFLICT: 409,
  ...DESTINATION_STATUS,
};

/** The hosted output and node budgets, as POST /v1/render applies them. */
function hostedBudget(result: { bytes: number; ir: { nodes: unknown[] } }): PublishFailureInit | undefined {
  const violations = [checkOutputBytes(result.bytes), checkNodes(result.ir.nodes.length)].filter(
    (violation) => violation !== undefined,
  );
  if (violations.length === 0) return undefined;
  return {
    code: 'OUTPUT_TOO_LARGE',
    message: `the artifact exceeds the ${violations[0]?.budget ?? 'output'} budget`,
    details: violations,
  };
}

/** Report a failed receipt and replace its failure with the hosted envelope. */
function hostedReceipt(context: RemoteMcpContext, receipt: PublishReceipt, cause?: Failure): ToolResult {
  if (receipt.ok) return text(receipt);
  const local = receipt.failure;
  const value: Failure = cause ?? {
    status: STATUS[local?.code ?? ''] ?? 500,
    code: local?.code ?? 'INTERNAL_ERROR',
    message: local?.message ?? 'the publish failed',
    failure: (local?.failure ?? 'INTERNAL_ERROR') as FailureCode,
    ...(local?.retryable === undefined ? {} : { retryable: local.retryable }),
    ...(local?.details === undefined ? {} : { extra: { details: local.details } }),
    internal: `publish:${receipt.phase}`,
  };
  const where = failureWhere(context, 'publish');
  reportFailure(value, where);
  return failure({ ...receipt, failure: envelope(value, where) });
}

/**
 * A receipt for a request refused before any work: nothing is composed,
 * compiled or written, and the receipt keeps the visibility the caller asked for.
 */
function refusedReceipt(
  context: RemoteMcpContext,
  parsed: ReturnType<typeof publishToolArgs>,
  phase: PublishReceipt['phase'],
  init?: PublishFailureInit,
): PublishReceipt {
  return {
    ok: false,
    status: 'failed',
    phase,
    quality: parsed.quality,
    visibility: parsed.visibility,
    shared: false,
    diagnostics: [],
    attempts: { store: 0 },
    ...(init === undefined ? {} : { failure: publishFailure(init) }),
    build: { name: PACKAGE_NAME, version: VERSION, buildSha: buildShaOf(context.env) },
  };
}

export const REMOTE_PUBLISH_TOOL: RemoteTool = {
  ...REMOTE_PUBLISH_DEFINITION,
  auth: 'render',
  run: async (args, context) => {
    const parsed = publishToolArgs(args);
    const share = parsed.visibility !== 'private';
    const admitted = await admit(
      context,
      share ? ['render', 'share'] : ['render'],
      share ? 'share' : 'render',
    );
    if (!admitted.ok) {
      return hostedReceipt(context, refusedReceipt(context, parsed, 'auth'), admitted.failure);
    }
    let store: PublishStore = createR2PublishStore({
      env: context.env,
      principal: admitted.principal,
      now: context.now,
      origin: context.origin,
    });
    if (parsed.destination !== undefined) {
      // A durable report: the destination comes from the operator's allowlist
      // by name, never from a URL in the request.
      // An unknown destination, a bad path, another owner's destination or a
      // visibility its policy refuses is answered here, before any compile
      // spends Worker CPU on a page that could never be stored.
      const refuse = (init: PublishFailureInit) =>
        hostedReceipt(context, refusedReceipt(context, parsed, 'input', init));
      const opened = hostedAccess(context, admitted.principal, parsed.destination.name);
      if (!opened.ok) return refuse(opened.failure);
      const made = await createDestinationStore({
        ...opened.access,
        path: parsed.destination.path,
      });
      if (!made.ok) return refuse(made.failure);
      const policyRefusal =
        parsed.visibility === 'share'
          ? undefined
          : visibilityRefusal(opened.access.policy, parsed.visibility);
      if (policyRefusal !== undefined) return refuse(policyRefusal);
      store = made.store;
    }
    const receipt = await publish(parsed.input, {
      store,
      quality: parsed.quality,
      visibility: parsed.visibility,
      retainSpec: parsed.retainSpec,
      ...(parsed.idempotencyKey === undefined ? {} : { idempotencyKey: parsed.idempotencyKey }),
      checkCompiled: hostedBudget,
      now: () => context.now,
      buildSha: buildShaOf(context.env),
    });
    return hostedReceipt(context, receipt);
  },
};
