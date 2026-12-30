/**
 * `export` on the local server: a spec or a deck as PNG, PDF or PowerPoint,
 * through the same exporters as `ak-render export`. With `show` the PNG also
 * comes back as image content, so an agent with no other way to read the file
 * can look at its page.
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createLocalAssetCheck } from '../assets/local-asset-check.js';
import { createModelResolver } from '../assets/model-assets.js';
import { createPointCloudResolver } from '../assets/point-cloud-assets.js';
import { deckOmissions, omissionLines, staleSlideFiles } from '../cli-deck-export.js';
import { deckWithTheme } from '../deck/agent/theme-override.js';
import { compileDeck } from '../deck/html/compile.js';
import { exportDeckPptx } from '../deck/pptx/index.js';
import { ExportError, type ExportReceipt, exportPage } from '../export/page-export.js';
import { compile } from '../render/render.js';
import { buildThemeCatalog } from '../theme/theme-catalog.js';
import { writeWhole } from '../write-whole.js';
import { isDeckInput } from './mcp-deck.js';
import type { McpContext } from './mcp-local-tools.js';
import {
  failure,
  type ImageContent,
  ToolArgumentError,
  type ToolResult,
  text,
} from './mcp-protocol.js';
import {
  LOCAL_FILE_WRITE,
  type McpTool,
  optionalBoolean,
  optionalTheme,
  requireString,
  SPEC_FILE_INPUT,
} from './mcp-tool-definitions.js';

const FORMATS = ['png', 'pdf', 'pptx'] as const;
type Format = (typeof FORMATS)[number];

/** What one reply may carry as pictures: more would not fit a model's context. */
export const SHOWN_LIMITS = { images: 8, bytes: 4 * 1024 * 1024, pixels: 8000 } as const;

const PAGE_ONLY = ['width'] as const;
const PICTURE_ONLY = ['scale', 'show', 'slides', 'width'] as const;

interface Request {
  format: Format;
  out: string;
  spec: unknown;
  theme?: string;
  scheme?: 'light' | 'dark';
  width?: number;
  scale: number;
  show: boolean;
  slides?: number[];
  allowOverflow: boolean;
  allowFallback: boolean;
}

function numberWithin(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !(value >= min && value <= max)) {
    throw new ToolArgumentError(`"${key}" must be a number from ${min} to ${max}`);
  }
  return value;
}

function readRequest(args: Record<string, unknown>, cwd: string): Request {
  const format = requireString(args, 'format') as Format;
  if (!FORMATS.includes(format)) {
    throw new ToolArgumentError(`"format" must be one of ${FORMATS.join(', ')}`);
  }
  const out = resolve(cwd, requireString(args, 'out'));
  if (!out.toLowerCase().endsWith(`.${format}`)) {
    throw new ToolArgumentError(`"out" must end in .${format}`);
  }
  if (args.spec === undefined) throw new ToolArgumentError('pass "spec" or "file"');
  const ignored = PICTURE_ONLY.find((key) => args[key] !== undefined && format !== 'png');
  // PDF takes a viewport width; only PowerPoint and PDF have no pixels to scale.
  if (ignored !== undefined && !(format === 'pdf' && ignored === 'width')) {
    throw new ToolArgumentError(`"${ignored}" only applies to format png`);
  }
  const scheme = args.scheme;
  if (scheme !== undefined && scheme !== 'light' && scheme !== 'dark') {
    throw new ToolArgumentError('"scheme" must be light or dark');
  }
  const slides = args.slides;
  if (
    slides !== undefined &&
    !(Array.isArray(slides) && slides.every((item) => Number.isInteger(item) && item >= 1))
  ) {
    throw new ToolArgumentError('"slides" must be a list of slide numbers from 1');
  }
  if (args.allowFallback !== undefined && format !== 'pptx') {
    throw new ToolArgumentError('"allowFallback" only applies to format pptx');
  }
  const show = optionalBoolean(args, 'show');
  const theme = optionalTheme(args);
  const width = numberWithin(args, 'width', 320, 3840);
  return {
    format,
    out,
    spec: args.spec,
    ...(theme === undefined ? {} : { theme }),
    ...(scheme === undefined ? {} : { scheme }),
    ...(width === undefined ? {} : { width: Math.round(width) }),
    // A picture to look at needs no retina pixels, and they would not fit.
    scale: numberWithin(args, 'scale', 1, 3) ?? (show ? 1 : 2),
    show,
    // A slide asked for twice is one picture, not two of the eight a reply holds.
    ...(slides === undefined ? {} : { slides: [...new Set(slides as number[])] }),
    allowOverflow: optionalBoolean(args, 'allowOverflow'),
    allowFallback: optionalBoolean(args, 'allowFallback'),
  };
}

/** The pictures of `files` that fit in a reply, and why any is left out. */
function pictures(
  files: readonly string[],
  wanted: readonly number[] | undefined,
): { images: ImageContent[]; shown: number[]; notShown: string[] } {
  const images: ImageContent[] = [];
  const shown: number[] = [];
  const notShown: string[] = [];
  let bytes = 0;
  const numbers = wanted ?? files.map((_, index) => index + 1);
  for (const number of numbers) {
    const file = files[number - 1];
    if (file === undefined) {
      notShown.push(`${number}: there are ${files.length}`);
      continue;
    }
    const png = readFileSync(file);
    // A PNG names its size at bytes 16 to 23, in its first chunk.
    const side = Math.max(png.readUInt32BE(16), png.readUInt32BE(20));
    const why =
      side > SHOWN_LIMITS.pixels
        ? `${side} px is too large to attach; export with a smaller width`
        : images.length >= SHOWN_LIMITS.images || bytes + png.length > SHOWN_LIMITS.bytes
          ? 'the reply is full; ask for it with "slides"'
          : undefined;
    if (why !== undefined) {
      notShown.push(`${number}: ${why}`);
      continue;
    }
    bytes += png.length;
    shown.push(number);
    images.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
  }
  return { images, shown, notShown };
}

/** A deck's text with the requested theme, or the refusal that names the problem. */
function themedDeck(request: Request): unknown {
  const result = deckWithTheme(request.spec, request.theme);
  if (!result.ok) throw new ToolArgumentError(result.message);
  return result.spec;
}

const asText = (spec: unknown): string => (typeof spec === 'string' ? spec : JSON.stringify(spec));

function exportPowerPoint(request: Request): ToolResult {
  const { bytes, report, diagnostics, ok } = exportDeckPptx(request.spec, {
    allowOverflow: request.allowOverflow,
    allowFallback: request.allowFallback,
    ...(request.theme === undefined ? {} : { theme: request.theme }),
    ...(request.scheme === undefined ? {} : { scheme: request.scheme }),
  });
  if (bytes === undefined) return failure({ ok: false, diagnostics, report });
  writeWhole(request.out, bytes);
  const reply = {
    ok,
    out: request.out,
    format: 'pptx',
    bytes: bytes.length,
    summary: report?.summary,
    verification: report?.verification,
    diagnostics,
  };
  return ok ? text(reply) : failure(reply);
}

async function exportPicture(request: Request, context: McpContext): Promise<ToolResult> {
  const { format, out } = request;
  if (format === 'pptx') throw new Error('not a picture format');
  const deck = isDeckInput(request.spec);
  const resolvers = {
    modelResolver: createModelResolver(context.cwd),
    pointCloudResolver: createPointCloudResolver(context.cwd),
    localAssetCheck: createLocalAssetCheck(context.cwd),
  };
  const pageOnly = PAGE_ONLY.find((key) => deck && request[key] !== undefined);
  if (pageOnly !== undefined) {
    throw new ToolArgumentError(`"${pageOnly}" has no effect on a deck; leave it out`);
  }
  if (!deck && request.allowOverflow) {
    throw new ToolArgumentError('"allowOverflow" has no effect on a page; leave it out');
  }
  if (!deck && request.slides !== undefined) {
    throw new ToolArgumentError('"slides" picks slides of a deck; a page is one picture');
  }
  if (request.slides !== undefined && !request.show) {
    throw new ToolArgumentError('"slides" picks the pictures to attach; add show: true');
  }
  const deckSpec = deck ? themedDeck(request) : undefined;
  const compiled = deck
    ? compileDeck(deckSpec, {
        source: '<spec>',
        ...resolvers,
        overflowOption: 'allowOverflow: true',
        ...(request.allowOverflow ? { allowOverflow: true } : {}),
      })
    : compile(request.spec, {
        source: '<spec>',
        themeCatalog: buildThemeCatalog({ cwd: context.cwd, home: context.home, discovery: true }),
        ...resolvers,
        ...(request.theme === undefined ? {} : { theme: request.theme }),
      });
  mkdirSync(dirname(out), { recursive: true });
  let receipt: ExportReceipt;
  try {
    receipt = await exportPage({
      html: compiled.html,
      format,
      out,
      baseDir: context.cwd,
      scale: request.scale,
      ...(deck ? { deck: true } : { viewport: { width: request.width ?? 1440, height: 900 } }),
      ...(request.scheme === undefined ? {} : { colorScheme: request.scheme }),
    });
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    return failure({ ok: false, code: error.code, message: error.message });
  }
  const files = receipt.deck?.files ?? [out];
  const notes = deck
    ? omissionLines(deckOmissions(asText(deckSpec)), receipt.deck?.stills ?? 0)
    : [];
  const stale = deck && format === 'png' ? staleSlideFiles(out, files.length) : [];
  if (stale.length > 0) {
    notes.push(
      `${stale.length} file(s) from an earlier export were not removed: ${stale.join(', ')}`,
    );
  }
  const seen = request.show ? pictures(files, request.slides) : undefined;
  const reply = text({
    ok: true,
    format,
    ...(deck ? { kind: 'deck', slides: receipt.deck?.slides, files } : { out: receipt.out }),
    bytes: receipt.bytes,
    missingAssets: receipt.missingAssets,
    blockedRequests: receipt.blockedRequests,
    ...(notes.length > 0 ? { notes } : {}),
    ...(seen === undefined ? {} : { shown: seen.shown }),
    ...(seen === undefined || seen.notShown.length === 0 ? {} : { notShown: seen.notShown }),
  });
  return seen === undefined ? reply : { content: [...reply.content, ...seen.images] };
}

/** The `export` tool; `fromFile` is how the local server reads a `file` argument. */
export function exportTool(
  fromFile: (args: Record<string, unknown>, context: McpContext) => Record<string, unknown>,
): McpTool<McpContext, Promise<ToolResult>> {
  return {
    name: 'export',
    annotations: LOCAL_FILE_WRITE,
    description:
      'Export a spec or deck to PNG, PDF or (deck) PPTX at the path given in `out`. PNG and PDF need a local Chrome, Edge or Chromium. Deck PNG: one file per slide. show: true returns the PNG to view.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: {
          description: 'The Page Spec or deck: YAML or JSON text, or the parsed object.',
          anyOf: [{ type: 'string' }, { type: 'object' }],
        },
        file: SPEC_FILE_INPUT,
        format: { type: 'string', enum: [...FORMATS] },
        out: {
          type: 'string',
          description:
            'File to write, ending in the format (.png, .pdf, .pptx). It is written to exactly the path given, anywhere on this machine; a relative path resolves against the server working directory.',
        },
        theme: { type: 'string', description: 'Optional preset name overriding the spec theme.' },
        scheme: { type: 'string', enum: ['light', 'dark'], description: 'Default light.' },
        width: {
          type: 'integer',
          minimum: 320,
          maximum: 3840,
          description: 'Page viewport width in px; default 1440, 390 shows a phone.',
        },
        scale: {
          type: 'number',
          minimum: 1,
          maximum: 3,
          description: 'PNG pixel ratio; default 2, or 1 with show.',
        },
        show: { type: 'boolean', description: 'PNG: attach the pictures to the reply.' },
        slides: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          description: 'Deck only, needs show: true: which slides to attach, from 1.',
        },
        allowOverflow: {
          type: 'boolean',
          description: 'Deck only: export although content is cut off.',
        },
        allowFallback: {
          type: 'boolean',
          description: 'pptx: replace or drop what PowerPoint cannot carry instead of refusing.',
        },
      },
      required: ['format', 'out'],
      additionalProperties: false,
    },
    run: async (input, context) => {
      const request = readRequest(fromFile(input, context), context.cwd);
      if (request.format !== 'pptx') return exportPicture(request, context);
      if (!isDeckInput(request.spec)) {
        throw new ToolArgumentError('PowerPoint export is for a deck (kind: deck); use png or pdf');
      }
      return exportPowerPoint(request);
    },
  };
}
