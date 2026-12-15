/**
 * `ak-render publish <input> --out <file.html>`: the bounded publish workflow
 * from the command line. The input file is either a compose input (`intent`,
 * `content`, optional `theme`) or a Page Spec; the receipt goes to stdout.
 */

import type { PointCloudResolver } from './assets/point-cloud-assets.js';
import { isRenderError } from './errors.js';
import { publish } from './publish/publish.js';
import { createFileStore } from './publish/publish-file-store.js';
import {
  PUBLISH_QUALITIES,
  type PublishQuality,
  type PublishReceipt,
} from './publish/publish-types.js';
import type { ModelResolver } from './render/render.js';
import type { LocalAssetCheck } from './spec/local-asset-references.js';
import { parseSpec } from './spec/parse.js';
import type { ThemeCatalog } from './theme/theme-catalog.js';

export interface PublishCommandIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export interface PublishCommandFlags {
  json: boolean;
  out?: string;
  specOut?: string;
  theme?: string;
  quality?: string;
  idempotencyKey?: string;
}

export interface PublishCommandContext {
  /** The input file's text, already read, and its label for diagnostics. */
  text: string;
  source: string;
  themeCatalog: ThemeCatalog;
  modelResolver: ModelResolver;
  pointCloudResolver: PointCloudResolver;
  localAssetCheck: LocalAssetCheck;
}

export const PUBLISH_USAGE =
  'ak-render publish <input.yaml|spec.yaml|-> --out <file.html> [--quality <draft|standard|strict>] [--idempotency-key <key>] [--spec-out <spec.yaml>] [--theme <preset>] [--json]';

/** A compose input names an intent; anything else is read as a Page Spec. */
function publishInput(document: unknown, theme: string | undefined): Record<string, unknown> {
  const record =
    typeof document === 'object' && document !== null && !Array.isArray(document)
      ? (document as Record<string, unknown>)
      : undefined;
  if (record !== undefined && 'intent' in record && !('blocks' in record)) {
    return { ...record, ...(theme === undefined ? {} : { theme }) };
  }
  return { spec: document, ...(theme === undefined ? {} : { theme }) };
}

function receiptLine(receipt: PublishReceipt): string {
  if (receipt.ok) {
    const replay = receipt.replayed === true ? ', unchanged' : '';
    return `${receipt.status}: ${receipt.out ?? receipt.artifactUrl} (${receipt.bytes} bytes, ${receipt.artifactHash}${replay})\n`;
  }
  const failure = receipt.failure;
  return `failed at ${receipt.phase} (${failure?.code}): ${failure?.message}\n  ${failure?.remediation}\n`;
}

export async function runPublishCommand(
  flags: PublishCommandFlags,
  context: PublishCommandContext,
  io: PublishCommandIo,
): Promise<number> {
  if (flags.out === undefined) {
    io.stderr(`ak-render: usage: ${PUBLISH_USAGE}\n`);
    return 2;
  }
  const quality = flags.quality ?? 'standard';
  if (!(PUBLISH_QUALITIES as readonly string[]).includes(quality)) {
    io.stderr(`ak-render: --quality must be one of ${PUBLISH_QUALITIES.join(', ')}\n`);
    return 2;
  }
  let document: unknown;
  try {
    document = parseSpec(context.text, { source: context.source });
  } catch (error) {
    if (!isRenderError(error)) throw error;
    // An unparseable spec still gets a receipt: publish reports it at validate.
    document = context.text;
  }
  let store: ReturnType<typeof createFileStore>;
  try {
    store = createFileStore({
      out: flags.out,
      ...(flags.specOut === undefined ? {} : { specOut: flags.specOut }),
    });
  } catch (error) {
    io.stderr(`ak-render: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const receipt = await publish(publishInput(document, flags.theme), {
    store,
    quality: quality as PublishQuality,
    retainSpec: flags.specOut !== undefined,
    ...(flags.idempotencyKey === undefined ? {} : { idempotencyKey: flags.idempotencyKey }),
    render: {
      themeCatalog: context.themeCatalog,
      modelResolver: context.modelResolver,
      pointCloudResolver: context.pointCloudResolver,
      localAssetCheck: context.localAssetCheck,
    },
  });
  if (flags.json) {
    io.stdout(`${JSON.stringify(receipt, null, 2)}\n`);
  } else {
    io.stdout(receiptLine(receipt));
    for (const diagnostic of receipt.diagnostics) {
      io.stderr(`${diagnostic.severity}: ${diagnostic.path}: ${diagnostic.message}\n`);
    }
  }
  return receipt.ok ? 0 : 1;
}
