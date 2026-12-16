/**
 * `ak-render publish <input> --out <file.html>`: the bounded publish workflow
 * from the command line. The input file is either a compose input (`intent`,
 * `content`, optional `theme`) or a Page Spec; the receipt goes to stdout.
 */

import type { PointCloudResolver } from './assets/point-cloud-assets.js';
import { localDestinationStore } from './cli-destination.js';
import { isRenderError } from './errors.js';
import { publish } from './publish/publish.js';
import type { PublishFailureInit } from './publish/publish-failure.js';
import { createFileStore } from './publish/publish-file-store.js';
import {
  PUBLISH_QUALITIES,
  type PublishQuality,
  type PublishReceipt,
  type PublishStore,
  type PublishVisibility,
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
  /** A local export folder: a durable, versioned report instead of one file. */
  destination?: string;
  path?: string;
  visibility?: string;
  baseUrl?: string;
  /** The private store folder of `--destination`. */
  store?: string;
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
  'ak-render publish <input.yaml|spec.yaml|-> (--out <file.html> | --destination <dir> --path <path> [--visibility <private|public>] [--base-url <url>] [--store <dir>]) [--quality <draft|standard|strict>] [--idempotency-key <key>] [--spec-out <spec.yaml>] [--theme <preset>] [--json]';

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
    const version = receipt.version === undefined ? '' : `version ${receipt.version}, `;
    // A private destination path writes nothing into the served folder: its
    // URL is where the page will be served once the path is made public.
    const unserved =
      receipt.canonicalUrl !== undefined && receipt.visibility === 'private'
        ? ' (not served until made public)'
        : '';
    return `${receipt.status}: ${receipt.canonicalUrl ?? receipt.out ?? receipt.artifactUrl}${unserved} (${version}${receipt.bytes} bytes, ${receipt.artifactHash}${replay})\n`;
  }
  const failure = receipt.failure;
  return `failed at ${receipt.phase} (${failure?.code}): ${failure?.message}\n  ${failure?.remediation}\n`;
}

/** A store that refuses before anything is written, so a refused target still gets a receipt. */
export function refusingStore(failure: PublishFailureInit): PublishStore {
  return {
    shares: false,
    publics: true,
    remembers: false,
    check: async () => failure,
    put: async () => {
      throw new Error('unreachable: check refused');
    },
    read: async () => undefined,
  };
}

export async function runPublishCommand(
  flags: PublishCommandFlags,
  context: PublishCommandContext,
  io: PublishCommandIo,
): Promise<number> {
  if ((flags.out === undefined) === (flags.destination === undefined)) {
    io.stderr(`ak-render: usage: ${PUBLISH_USAGE}\n`);
    return 2;
  }
  const visibility = flags.visibility ?? 'private';
  if (visibility !== 'private' && (visibility !== 'public' || flags.destination === undefined)) {
    io.stderr('ak-render: --visibility takes private, or public with --destination\n');
    return 2;
  }
  if (flags.destination !== undefined && flags.specOut !== undefined) {
    io.stderr(
      'ak-render: --spec-out is for --out; a destination keeps the spec beside its version\n',
    );
    return 2;
  }
  if (flags.destination === undefined && flags.store !== undefined) {
    io.stderr('ak-render: --store goes with --destination\n');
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
  let store: PublishStore;
  if (flags.destination !== undefined) {
    const made = await localDestinationStore(flags);
    if (typeof made === 'string') {
      io.stderr(`ak-render: ${made}\n`);
      return 2;
    }
    store = made.ok ? made.store : refusingStore(made.failure);
  } else {
    try {
      store = createFileStore({
        out: flags.out ?? '',
        ...(flags.specOut === undefined ? {} : { specOut: flags.specOut }),
      });
    } catch (error) {
      io.stderr(`ak-render: ${error instanceof Error ? error.message : String(error)}\n`);
      return 2;
    }
  }
  const receipt = await publish(publishInput(document, flags.theme), {
    store,
    quality: quality as PublishQuality,
    visibility: visibility as PublishVisibility,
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
