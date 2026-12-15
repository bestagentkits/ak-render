/**
 * Remote MCP `destination`: list the configured destinations, and read, roll
 * back, expose or revoke the caller's own durable reports.
 *
 * Reads need the render grant and count against `validate`; anything that
 * changes what a URL serves needs the share grant too and counts against
 * `share`, like publishing a public report does. Every operation runs as the
 * caller, so another tenant's path answers like a missing one. Answers carry
 * URLs, versions and hashes, never a page, a bucket name or a credential.
 */

import { text, type ToolResult } from '../../../src/mcp/mcp-protocol.js';
import {
  DESTINATION_MUTATIONS,
  destinationToolArgs,
  REMOTE_DESTINATION_DEFINITION,
} from '../../../src/mcp/mcp-destination-tool.js';
import type { DestinationAccess } from '../../../src/publish/destination/destination.js';
import {
  listVersions,
  revoke,
  rollback,
  setVisibility,
} from '../../../src/publish/destination/destination-operations.js';
import type { PublishFailureInit } from '../../../src/publish/publish-failure.js';
import { PUBLISH_FAILURE_CLASSES } from '../../../src/publish/publish-failure.js';
import type { Principal } from './auth.js';
import type { Failure, FailureCode } from './failure.js';
import { destinationsOf, policyOf, r2Backend } from './destinations.js';
import { guard, type RemoteMcpContext, type RemoteTool, toolFailure } from './remote-mcp-guard.js';

/** HTTP-like status per failure a destination operation can return. */
export const DESTINATION_STATUS: Readonly<Record<string, number>> = {
  BAD_REQUEST: 400,
  NOT_FOUND: 404,
  DESTINATION_UNAVAILABLE: 404,
  DESTINATION_FORBIDDEN: 403,
  VERIFY_FAILED: 503,
  STORAGE_UNAVAILABLE: 503,
  PROMOTION_FAILED: 503,
};

/** A destination failure in the hosted envelope's shape. */
export function hostedFailure(init: PublishFailureInit, internal: string): Failure {
  return {
    status: DESTINATION_STATUS[init.code] ?? 500,
    code: init.code,
    message: init.message,
    failure: init.code as FailureCode,
    ...(init.retryable === undefined ? {} : { retryable: init.retryable }),
    ...(init.remediation === undefined ? {} : { remediation: init.remediation }),
    internal,
  };
}

/** The caller's access to one configured destination, or why there is none. */
export function hostedAccess(
  context: RemoteMcpContext,
  principal: Principal,
  name: string,
): { ok: true; access: DestinationAccess } | { ok: false; failure: PublishFailureInit } {
  const configured = destinationsOf(context.env);
  const destination = configured.ok
    ? configured.destinations.find((item) => item.name === name)
    : undefined;
  const backend = destination === undefined ? undefined : r2Backend(context.env, destination);
  if (destination === undefined || backend === undefined) {
    return {
      ok: false,
      failure: {
        code: 'DESTINATION_UNAVAILABLE',
        message: `no destination named ${JSON.stringify(name)} is configured on this deployment`,
        remediation: PUBLISH_FAILURE_CLASSES.DESTINATION_UNAVAILABLE.remediation,
      },
    };
  }
  return {
    ok: true,
    access: {
      backend,
      policy: policyOf(destination, context.origin),
      subject: principal.subject,
      clock: () => context.now.getTime(),
    },
  };
}

export const REMOTE_DESTINATION_TOOL: RemoteTool = {
  ...REMOTE_DESTINATION_DEFINITION,
  auth: 'render',
  run: async (args, context): Promise<ToolResult> => {
    // Authorize before checking arguments, so a caller without a bearer learns
    // nothing but that it needs one.
    const mutates = (DESTINATION_MUTATIONS as readonly unknown[]).includes(args.action);
    const admitted = await guard(
      context,
      'destination',
      mutates ? ['render', 'share'] : ['render'],
      mutates ? 'share' : 'validate',
    );
    if (!admitted.ok) return admitted.result;
    const parsed = destinationToolArgs(args);

    if (parsed.action === 'list') {
      const configured = destinationsOf(context.env);
      const destinations = (configured.ok ? configured.destinations : [])
        .filter((item) => item.owner === undefined || item.owner === admitted.principal.subject)
        .map((item) => {
          const policy = policyOf(item, context.origin);
          return {
            name: policy.name,
            visibilities: policy.visibilities,
            retention: policy.retention,
            singleOwner: item.owner !== undefined,
            baseUrl: policy.baseUrl,
          };
        });
      return text({ destinations });
    }

    const opened = hostedAccess(context, admitted.principal, parsed.destination ?? '');
    if (!opened.ok) {
      return toolFailure(context, 'destination', hostedFailure(opened.failure, 'destination:config'));
    }
    const { access } = opened;
    const outcome =
      parsed.action === 'versions'
        ? await listVersions(access, parsed.path)
        : parsed.action === 'rollback'
          ? await rollback(access, parsed.path, parsed.version)
          : parsed.action === 'visibility'
            ? await setVisibility(access, parsed.path, parsed.visibility)
            : await revoke(access, parsed.path, parsed.version);
    if (!outcome.ok) {
      return toolFailure(
        context,
        'destination',
        hostedFailure(outcome.failure, `destination:${parsed.action}`),
      );
    }
    return text(outcome.value);
  },
};
