/**
 * `publish(input, options)`: one bounded call from content to a verified page.
 *
 * It connects primitives that already exist and reimplements none of them:
 * `composeSpec` or `validate` + safe `repair` pick the spec, `compile` builds
 * the page exactly as `render` would, the quick `audit-ui` checks it, and the
 * caller's store keeps it. The receipt reports success only after the stored
 * bytes were read back and their SHA-256 matched; any other ending is a
 * `failed` receipt naming the phase and a typed failure.
 *
 * Bounded: every phase has a time ceiling, the whole call has one, storage is
 * tried at most MAX_PUBLISH_STORE_ATTEMPTS times, and nothing here calls a
 * model or the network (a remote store does its own I/O). `render(spec)` is
 * untouched.
 */

import type { Diagnostic } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { stableHash } from '../hash.js';
import { canonicalStringify } from '../json.js';
import { type CompileResult, compile } from '../render/render.js';
import { specHash } from '../spec/patch.js';
import { PACKAGE_NAME, VERSION } from '../version.js';
import { type PublishFailureInit, publishFailure } from './publish-failure.js';
import { resolvePublishSpec } from './publish-spec.js';
import { auditOf, auditRefuses, capped, settingsOf, successReceipt } from './publish-steps.js';
import { artifactHashOf, storeAndVerify, verifyStored } from './publish-store-loop.js';
import type {
  PublishArtifact,
  PublishInput,
  PublishOptions,
  PublishPhase,
  PublishReceipt,
} from './publish-types.js';

export { PUBLISH_DIAGNOSTICS_LIMIT } from './publish-steps.js';

export async function publish(
  input: PublishInput | unknown,
  options: PublishOptions,
): Promise<PublishReceipt> {
  const clock = options.clock ?? Date.now;
  const started = clock();
  const build = {
    name: PACKAGE_NAME,
    version: VERSION,
    ...(options.buildSha === undefined ? {} : { buildSha: options.buildSha }),
  };
  const settings = settingsOf(options);
  const base = {
    quality: typeof settings === 'string' ? (options.quality ?? 'standard') : settings.quality,
    visibility:
      typeof settings === 'string' ? (options.visibility ?? 'private') : settings.visibility,
    shared: false,
    attempts: { store: 0 },
    build,
  };
  const fail = (
    phase: PublishPhase,
    failure: PublishFailureInit,
    extra: Partial<PublishReceipt> = {},
  ): PublishReceipt => ({
    ok: false,
    status: 'failed',
    phase,
    ...base,
    diagnostics: [],
    ...extra,
    failure: publishFailure(failure),
    shared: false,
  });

  if (typeof settings === 'string')
    return fail('input', { code: 'BAD_REQUEST', message: settings });
  if (settings.visibility === 'public' && options.store.publics !== true) {
    return fail('input', {
      code: 'DESTINATION_UNAVAILABLE',
      message:
        'public reports need a destination; this store keeps private pages or share links only',
    });
  }
  if (settings.visibility === 'share' && !options.store.shares) {
    return fail('input', {
      code: 'SHARE_UNAVAILABLE',
      message: 'this store keeps private pages only; share links need the hosted server',
    });
  }
  const remaining = () => settings.timeouts.total - (clock() - started);
  const keyField =
    settings.idempotencyKey === undefined ? {} : { idempotencyKey: settings.idempotencyKey };

  const resolved = resolvePublishSpec(input, settings.quality, options.render?.themeCatalog);
  if (!resolved.ok) {
    return fail(resolved.phase, resolved.failure, {
      diagnostics: capped(resolved.diagnostics),
      ...keyField,
    });
  }
  const repairs = resolved.repairs === undefined ? {} : { repairs: resolved.repairs };
  const hash = specHash(resolved.spec);
  const fingerprint = `f-${stableHash(
    canonicalStringify({
      specHash: hash,
      theme: resolved.theme ?? null,
      visibility: settings.visibility,
      retainSpec: settings.retainSpec,
      ...(options.store.scope === undefined ? {} : { scope: options.store.scope }),
    }),
  )}`;

  // A key that already published: the same request replays, a different one conflicts.
  if (settings.idempotencyKey !== undefined && options.store.remembers && options.store.recall) {
    let recalled: Awaited<ReturnType<NonNullable<typeof options.store.recall>>>;
    try {
      recalled = await options.store.recall(settings.idempotencyKey);
    } catch {
      return fail(
        'store',
        { code: 'STORAGE_UNAVAILABLE', message: 'the idempotency record could not be read' },
        keyField,
      );
    }
    // A pending record counts too: its page may already be stored and handed out
    // (the commit that follows a verified store can fail), so only a retry of
    // the very same request may write to its location again.
    if (recalled !== undefined && recalled.fingerprint !== fingerprint) {
      return fail(
        'input',
        {
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'this idempotencyKey already published a different page or options',
        },
        keyField,
      );
    }
    if (recalled?.state === 'committed') {
      const expected = recalled.receipt.artifactHash ?? '';
      const gone = await verifyStored(
        options.store,
        recalled.stored,
        expected,
        settings.timeouts.verify,
      );
      if (gone === undefined) return { ...recalled.receipt, replayed: true };
    }
  }

  const compileStarted = clock();
  let result: CompileResult;
  try {
    result = compile(resolved.spec, {
      ...options.render,
      source: '<publish>',
      ...(resolved.theme === undefined ? {} : { theme: resolved.theme }),
    });
  } catch (error) {
    if (!isRenderError(error)) throw error;
    const diagnostic: Diagnostic = {
      code: error.code,
      severity: 'error',
      message: error.message,
      path: error.path ?? '$',
    };
    return fail(
      'compile',
      { code: 'SPEC_INVALID', message: error.message },
      {
        diagnostics: [diagnostic],
        specHash: hash,
        ...keyField,
      },
    );
  }
  const known = {
    specHash: hash,
    title: result.ir.meta.title,
    theme: result.theme.name,
    ...keyField,
    ...repairs,
  };
  const diagnostics = capped([...resolved.diagnostics, ...result.warnings]);
  if (clock() - compileStarted > settings.timeouts.compile || remaining() <= 0) {
    return fail(
      'compile',
      { code: 'TIMEOUT', message: 'compiling ran past its time ceiling', retryable: false },
      { ...known, diagnostics },
    );
  }
  const budget = options.checkCompiled?.(result);
  if (budget !== undefined) return fail('compile', budget, { ...known, diagnostics });

  const auditStarted = clock();
  const auditSummary = auditOf(result, settings.quality);
  if (clock() - auditStarted > settings.timeouts.audit || remaining() <= 0) {
    return fail(
      'audit',
      { code: 'TIMEOUT', message: 'the audit ran past its time ceiling', retryable: false },
      { ...known, diagnostics, auditSummary },
    );
  }
  if (auditRefuses(auditSummary)) {
    return fail(
      'audit',
      {
        code: 'AUDIT_FAILED',
        message: `the quick audit found ${auditSummary.counts.error} error(s) and ${auditSummary.counts.warning} warning(s) at the ${auditSummary.gate} gate`,
      },
      { ...known, diagnostics, auditSummary },
    );
  }

  const artifact: PublishArtifact = {
    html: result.html,
    artifactHash: await artifactHashOf(result.html),
    specHash: hash,
    spec: resolved.spec,
    visibility: settings.visibility,
    fingerprint,
    retainSpec: settings.retainSpec,
    ...keyField,
  };
  const refused = await options.store.check?.(artifact);
  if (refused !== undefined) {
    return fail('store', refused, { ...known, diagnostics, auditSummary });
  }
  const outcome = await storeAndVerify(options.store, artifact, {
    attempts: settings.attempts,
    storeMs: settings.timeouts.store,
    verifyMs: settings.timeouts.verify,
    remaining,
  });
  if (!outcome.ok) {
    return fail(outcome.phase, outcome.failure, {
      ...known,
      diagnostics,
      auditSummary,
      attempts: { store: outcome.attempts },
    });
  }
  if (settings.visibility !== 'private' && !outcome.stored.shared) {
    // Never downgrade a requested share to a private page and call it done.
    return fail(
      'store',
      {
        code: 'STORAGE_UNAVAILABLE',
        message: 'the store did not publish a share link; no URL was issued',
      },
      { ...known, diagnostics, auditSummary, attempts: { store: outcome.attempts } },
    );
  }
  const receipt = successReceipt(
    outcome.stored,
    settings,
    {
      ...known,
      artifactHash: artifact.artifactHash,
      bytes: result.bytes,
      auditSummary,
      diagnostics,
      attempts: { store: outcome.attempts },
      build,
      quality: settings.quality,
      visibility: settings.visibility,
    },
    (options.now?.() ?? new Date(clock())).toISOString(),
  );
  if (settings.idempotencyKey !== undefined && options.store.commit) {
    try {
      await options.store.commit(artifact, outcome.stored, receipt);
    } catch {
      // The page is stored and verified; only the replay record is missing, so a
      // retry under this key reuses the pending record's location instead.
    }
  }
  return receipt;
}
