#!/usr/bin/env node

/**
 * `ak-render` command-line entry point.
 *
 * Help output is generated from the command table, so a command that is not
 * implemented cannot be advertised. Every command supports `--json` for
 * scripted and CI use, and never prompts.
 *
 * `ak-render <spec> [--out <file>]` is the documented primary surface; naming a
 * known command is optional.
 */

import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createLocalAssetCheck } from './assets/local-asset-check.js';
import { createModelResolver } from './assets/model-assets.js';
import { createPointCloudResolver } from './assets/point-cloud-assets.js';
import { auditUi, type UiAuditOptions } from './audit/ui-audit.js';
import { type UiAuditReport, type UiFinding, uiAuditFails } from './audit/ui-audit-report.js';
import {
  UI_AUDIT_PRESETS,
  UI_AUDIT_RUBRICS,
  UI_SEVERITIES,
  type UiAuditPreset,
  type UiAuditRubric,
} from './audit/ui-audit-rules.js';
import { CANVAS_USAGE, canvasCommand } from './canvas/cli/index.js';
import {
  auditDeckCommand,
  composeDeckCommand,
  deckOutlineInput,
  themedDeckText,
  unusedDeckFlag,
} from './cli-deck.js';
import { DESIGN_USAGE, runDesign } from './cli-deck-design.js';
import {
  DECK_EXPORT_FLAGS,
  deckOmissions,
  omissionLines,
  staleSlideFiles,
} from './cli-deck-export.js';
import { PPTX_FLAGS, PPTX_ONLY_FLAGS, PPTX_USAGE, runPptxExport } from './cli-deck-pptx.js';
import {
  composeStep,
  motionRefusal,
  notForDecks,
  renderRefusal,
  repairRefusal,
  validateStep,
} from './cli-deck-steps.js';
import {
  isVideoFormat,
  runVideoExport,
  VIDEO_EXPORT_FLAGS,
  VIDEO_ONLY_FLAGS,
  VIDEO_USAGE,
  videoDoctor,
  videoDoctorLine,
} from './cli-deck-video.js';
import { DESTINATION_USAGE, runDestinationCommand } from './cli-destination.js';
import { DOCS_USAGE, runDocsCommand } from './cli-docs.js';
import { DOCUMENT_SUMMARY, DOCUMENT_USAGE, runDocumentCommand } from './cli-document.js';
import { inputOverwrite, overwritesInput } from './cli-output-guard.js';
import { PRESENT_USAGE, runPresentCommand } from './cli-present.js';
import { PUBLISH_USAGE, runPublishCommand } from './cli-publish.js';
import { COMPOSE_INTENTS, compose, composeIntents } from './compose/compose.js';
import { DECK_OUTLINE_INTENT } from './deck/agent/outline-compose.js';
import { deckOutlineDescription, withDeckIntent } from './deck/agent/outline-describe.js';
import { describeDeck, formatDeckDescription } from './deck/describe.js';
import {
  compileDeckContext,
  isDeckSource,
  renderDeckCommand,
  validateDeckCommand,
} from './deck/html/cli.js';
import type { Diagnostic } from './diagnostics.js';
import { compileEditable } from './editor/editable-compiler.js';
import { isRenderError, type RenderError } from './errors.js';
import {
  DEFAULT_EXPORT_TIMEOUT_MS,
  EXPORT_FORMATS,
  ExportError,
  type ExportFormat,
  exportDoctor,
  exportPage,
  MAX_EXPORT_TIMEOUT_MS,
} from './export/page-export.js';
import {
  describeIcon,
  iconPackSummaries,
  isIconProblem,
  SEARCH_MAX_LIMIT,
  searchIcons,
  suggestNames,
} from './icons/icon-catalog.js';
import { ICON_PACK_IDS, isIconPack } from './icons/icon-packs.js';
import { readUtf8File } from './internal/utf8-file.js';
import { createLocalLiveHost } from './mcp/mcp-live-local.js';
import { profileSinkFor, writeProfile } from './mcp/mcp-profile.js';
import { serveMcp } from './mcp-server.js';
import {
  auditMotionHtml,
  auditMotionSpec,
  compareMotionAudits,
  MOTION_SEVERITIES,
  type MotionAuditReport,
  type MotionFinding,
  type MotionSeverity,
  motionAuditFails,
} from './motion/motion-audit.js';
import { describeMotion, motionCatalog, searchMotions } from './motion/motion-catalog.js';
import { startMotionStudio } from './motion/studio/studio-server.js';
import { printable, printableJson } from './printable.js';
import { nodeMemorySampler } from './profile/node-memory.js';
import {
  createStageProfiler,
  type ProfileStage,
  profilingRequested,
  type StageProfiler,
} from './profile/stage-profile.js';
import type { UiQgpOptions } from './quality/qgp-audit.js';
import { qgpCliOptions } from './quality/qgp-cli.js';
import type { QgpEnvelope } from './quality/qgp-contract.js';
import { auditMotionWithQgp } from './quality/qgp-motion.js';
import { QgpPolicyError } from './quality/qgp-policy.js';
import { QgpOverrideError } from './quality/qgp-verify.js';
import { type PageRecipe, recipe, recipes } from './recipes/index.js';
import { BLOCK_CATEGORIES } from './registry/block-module.js';
import { searchCatalog } from './registry/catalog-search.js';
import { catalogText } from './registry/catalog-text.js';
import { type CompactBlockDescription, describeBatch } from './registry/describe-many.js';
import { catalog, formatCatalogJson } from './registry/registry.js';
import type { BlockDefinition } from './registry/roster.js';
import { compile } from './render/render.js';
import { ResolvePostError, resolvePost } from './social/resolve-post.js';
import { parseSpec } from './spec/parse.js';
import { patchSpecFile } from './spec/patch-file.js';
import { repair } from './spec/repair.js';
import { validate } from './spec/validate.js';
import { presetDetail, presetSummary } from './theme/preset-guide.js';
import type { PresetEntry } from './theme/presets.js';
import { buildThemeCatalog, type ThemeCatalog } from './theme/theme-catalog.js';
import { PACKAGE_NAME, VERSION } from './version.js';
import {
  isPipeOrDevice,
  isStandardOutput,
  standardStreamsMerged,
  takesStandardError,
  writeNamed,
} from './write-whole.js';

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Reads the whole of standard input; used when the spec path is `-`. */
  stdin?: () => string;
  /** In a real shell these streams may lead to one file or pipe. */
  merged?: boolean;
}

const defaultIo: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  stdin: () => readFileSync(0, 'utf8'),
};

/** The spec path that means "read the spec from standard input". */
const STDIN_PATH = '-';

/** Source label for diagnostics: `<stdin>` rather than a misleading `-`. */
function sourceLabel(path: string): string {
  return path === STDIN_PATH ? '<stdin>' : path;
}

interface Flags {
  json: boolean;
  compact: boolean;
  dryRun: boolean;
  stableIds?: boolean;
  editable?: boolean;
  /** Decks only: write the presenter console. */
  presenter?: boolean;
  strict?: boolean;
  includeNotes?: boolean;
  includeHidden?: boolean;
  includeAuthor?: boolean;
  allowFallback?: boolean;
  /** Decks only: write the file although content would be clipped. */
  allowOverflow?: boolean;
  specOut?: string;
  suggest: boolean;
  category?: string;
  pack?: string;
  limit?: string;
  failOn?: string;
  baseline?: string;
  qgp?: string;
  qgpConfig?: string;
  qgpPrevious?: string;
  qgpOverrideBy?: string;
  qgpOverrideReason?: string;
  port?: string;
  preset?: string;
  rubric?: string;
  evidenceDir?: string;
  timeout?: string;
  chromium?: string;
  /** Video export only. */
  rehearsal?: string;
  captions?: string;
  ffmpeg?: string;
  baseHash?: string;
  quality?: string;
  idempotencyKey?: string;
  destination?: string;
  path?: string;
  visibility?: string;
  baseUrl?: string;
  store?: string;
  format?: string;
  frame?: string;
  scheme?: string;
  width?: string;
  scale?: string;
  out?: string;
  theme?: string;
  themeFile?: string;
  themeDiscovery: boolean;
  /** The options as typed, for a command that accepts only some. */
  given: string[];
  /** `--profile`: report stage timings on stderr as one JSON line. */
  profile: boolean;
  /** `mcp --live`: list the live-preview tool (a loopback listener starts on first use). */
  live: boolean;
  /** Set by `run()` when profiling is on, for the command to time its stages. */
  profiler?: StageProfiler;
}

/** Run a stage under the invocation's profiler, or plainly when profiling is off. */
function staged<T>(flags: Flags, stage: ProfileStage, work: () => T): T {
  return flags.profiler === undefined ? work() : flags.profiler.time(stage, work);
}

/** The profiler as a compile option, or nothing when profiling is off. */
function profilerOption(flags: Flags): { profiler?: StageProfiler } {
  return flags.profiler === undefined ? {} : { profiler: flags.profiler };
}

interface ParsedArgs {
  flags: Flags;
  positional: string[];
}

interface Command {
  summary: string;
  usage: string;
  run: (args: string[], io: CliIo, flags: Flags) => number | Promise<number>;
}

function readSpecFile(
  path: string,
  io: CliIo,
  read: (path: string) => string = (file) => readFileSync(file, 'utf8'),
): string | undefined {
  try {
    if (path === STDIN_PATH) {
      if (io.stdin === undefined) throw new Error('standard input is not available');
      return io.stdin();
    }
    return read(path);
  } catch (error) {
    io.stderr(
      `ak-render: cannot read ${sourceLabel(path)}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return undefined;
  }
}

function reportDiagnostics(
  io: CliIo,
  diagnostics: readonly { severity: string; path: string; nodeId?: string; message: string }[],
): void {
  for (const diagnostic of diagnostics) {
    const location = diagnostic.nodeId === undefined ? '' : ` [${diagnostic.nodeId}]`;
    io.stderr(`${diagnostic.severity}: ${diagnostic.path}${location}: ${diagnostic.message}\n`);
  }
}

/** Longest JSON value a fix line prints before eliding the rest. */
const FIX_VALUE_PREVIEW = 60;

/** One line per suggested fix, under the diagnostics they belong to. */
function reportFixes(io: CliIo, diagnostics: readonly Diagnostic[]): void {
  for (const diagnostic of diagnostics) {
    for (const fix of diagnostic.fixes ?? []) {
      const edit = fix.patch.find((operation) => operation.op !== 'test');
      if (edit === undefined) continue;
      let action: string;
      if (edit.op === 'move') {
        action = `rename ${edit.from} to ${edit.path}`;
      } else {
        const value = JSON.stringify(edit.value);
        const preview =
          value.length > FIX_VALUE_PREVIEW ? `${value.slice(0, FIX_VALUE_PREVIEW)}...` : value;
        action = `${edit.op} ${edit.path} with ${preview}`;
      }
      io.stderr(`  fix (${fix.classification}, ${fix.rule}) ${fix.path}: ${action}\n`);
    }
  }
}

/**
 * Where a command says what it did: standard error once any file it writes is
 * standard output, so nothing follows that content. Ask before writing, which
 * may replace the file standard output is.
 */
function receiptStream(io: CliIo, ...outputs: (string | undefined)[]): CliIo['stdout'] {
  return outputs.some((out) => out !== undefined && isStandardOutput(out)) ? io.stderr : io.stdout;
}

function designCommand(args: string[], io: CliIo, flags: Flags): number {
  const [action, file, ...rest] = args;
  const unused = unusedDeckFlag(flags, ['out', 'json']);
  if (unused !== undefined) return refuseOutput(unused, flags, io);
  if (file === undefined) {
    io.stderr(`ak-render: design needs an action and a deck\n  ${DESIGN_USAGE}\n`);
    return 2;
  }
  // The input is never written over, so a repair can always be compared.
  const clash = inputOverwrite(file, { '--out': flags.out });
  if (clash !== undefined) return refuseOutput(clash, flags, io);
  const text = readSpecFile(file, io);
  if (text === undefined) return 2;
  return runDesign(action, rest, {
    io,
    json: flags.json,
    ...(flags.out === undefined ? {} : { out: flags.out }),
    input: file,
    text,
    dir: file === '-' ? process.cwd() : dirname(resolve(file)),
    write: (path, data) => writeOutput(path, data, io),
  });
}

function repairCommand(args: string[], io: CliIo, flags: Flags): number {
  const file = args[0];
  if (file === undefined) {
    io.stderr('ak-render: repair requires a spec path\n');
    return 2;
  }
  // The repaired text is written or printed, so a file must decode losslessly.
  const input = staged(flags, 'read', () =>
    readSpecFile(file, io, file === STDIN_PATH ? undefined : readUtf8File),
  );
  if (input === undefined) return 2;
  if (isDeckSource(input)) return refuseOutput(repairRefusal(file, input), flags, io);

  // Over its own source, the spec is edited in place or not at all.
  const inPlace = flags.out !== undefined && overwritesInput(flags.out, file);
  const result = staged(flags, 'repair', () =>
    repair(input, { source: sourceLabel(file), mode: 'safe', inPlace }),
  );
  const repaired = result.text ?? input;
  const parsed = result.spec !== undefined;
  const say = receiptStream(io, parsed ? flags.out : undefined);
  if (flags.out !== undefined && parsed) {
    try {
      mkdirSync(dirname(resolve(flags.out)), { recursive: true });
      writeNamed(flags.out, repaired);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      io.stderr(`ak-render: cannot write ${flags.out}: ${reason}\n`);
      return 2;
    }
  }

  // A parsed spec is written even when some errors remain (exit 1).
  // The change log must never become part of that spec.
  if (parsed && io.merged) {
    if (flags.out === undefined && !flags.json) {
      io.stdout(repaired);
      return result.ok ? 0 : 1;
    }
    if (flags.out !== undefined && isStandardOutput(flags.out)) return result.ok ? 0 : 1;
  }
  if (flags.json) {
    const { spec: _spec, text: _text, ...report } = result;
    say(
      `${JSON.stringify(
        {
          source: sourceLabel(file),
          out: flags.out ?? null,
          ...report,
          ...(flags.out === undefined && result.changed ? { text: repaired } : {}),
        },
        null,
        2,
      )}\n`,
    );
    return result.ok ? 0 : 1;
  }

  // The repaired spec is the artifact on stdout; the change log goes to stderr.
  if (flags.out === undefined && parsed) io.stdout(repaired);
  for (const change of result.changes) {
    io.stderr(`repaired: ${change.path}: ${change.rule}\n`);
  }
  const errors = result.diagnostics.filter((item) => item.severity === 'error');
  // A repair that could not be written is why nothing changed: say it too.
  reportDiagnostics(
    io,
    result.diagnostics.filter((item) => item.code === 'SPEC_PATCH_ERROR'),
  );
  reportDiagnostics(io, errors);
  reportFixes(io, errors);
  const where = flags.out === undefined ? '' : ` to ${flags.out}`;
  io.stderr(
    `ak-render: ${result.changes.length} safe change(s)${parsed ? where : ''}, ${errors.length} error(s) left\n`,
  );
  return result.ok ? 0 : 1;
}

/** Where a spec's relative assets live: beside the file, or the working directory for stdin. */
function specDir(file: string): string {
  return file === STDIN_PATH ? process.cwd() : dirname(resolve(file));
}

/** The deck a command acts on, or undefined once the refusal is printed. */
function deckText(
  text: string,
  io: CliIo,
  flags: Flags,
  allowed: readonly string[],
): string | undefined {
  const unused = unusedDeckFlag(flags, allowed);
  const themed = unused === undefined ? themedDeckText(text, flags.theme) : { refused: unused };
  if (!('refused' in themed)) return themed.text;
  refuseOutput(themed.refused, flags, io);
  return undefined;
}

const STRICT_SCOPE = '--strict only applies to a deck and to export --format pptx';
const PRESENTER_SCOPE = '--presenter only applies to a deck';
const PAGE_OVERFLOW = '--allow-overflow has no effect on a page; run the command without it';

/** What the deck commands need from an invocation. */
function deckContext(file: string, text: string, io: CliIo, flags: Flags) {
  const out = flags.out === undefined ? {} : { out: flags.out };
  return {
    text,
    source: sourceLabel(file),
    dir: specDir(file),
    json: flags.json,
    io,
    ...out,
    allowOverflow: flags.allowOverflow === true,
    strict: flags.strict === true,
    ...(flags.theme === undefined ? {} : { theme: flags.theme }),
  };
}

function compileCommand(args: string[], io: CliIo, flags: Flags): number {
  const file = args[0];
  if (file === undefined) {
    io.stderr('ak-render: a spec path is required\n');
    return 2;
  }
  const clash = inputOverwrite(file, { '--out': flags.out });
  if (clash !== undefined) return refuseOutput(clash, flags, io);
  const text = staged(flags, 'read', () => readSpecFile(file, io));
  if (text === undefined) return 2;
  if (isDeckSource(text)) {
    const options = ['out', 'theme', 'json', 'editable', 'presenter', 'allowOverflow', 'strict'];
    if (deckText(text, io, flags, options) === undefined) return 2;
    if (flags.editable === true && flags.presenter === true) {
      return refuseOutput(
        '--editable and --presenter write two different files; run the command once for each',
        flags,
        io,
      );
    }
    return renderDeckCommand({
      ...deckContext(file, text, io, flags),
      ...(flags.editable === true ? { editable: true } : {}),
      ...(flags.presenter === true ? { presenter: true } : {}),
    });
  }

  if (flags.strict === true) return refuseOutput(STRICT_SCOPE, flags, io);
  if (flags.allowOverflow === true) return refuseOutput(PAGE_OVERFLOW, flags, io);
  if (flags.presenter === true) return refuseOutput(PRESENTER_SCOPE, flags, io);

  // When the page goes to standard output, the receipt does not.
  const say = flags.out === undefined ? io.stderr : receiptStream(io, flags.out);
  // When the receipt itself occupies stderr, a warning line would spoil JSON.
  const together = flags.json && (io.merged || say === io.stderr);
  const warnings: Diagnostic[] = [];
  try {
    const result = staged(flags, 'compile', () =>
      (flags.editable === true ? compileEditable : compile)(text, {
        ...profilerOption(flags),
        source: sourceLabel(file),
        modelResolver: createModelResolver(specDir(file)),
        pointCloudResolver: createPointCloudResolver(specDir(file)),
        localAssetCheck: createLocalAssetCheck(specDir(file)),
        themeCatalog: themeCatalogFor(flags, io, together ? warnings : undefined),
        ...(flags.theme === undefined ? {} : { theme: flags.theme }),
      }),
    );

    if (flags.out !== undefined) {
      // A write failure is an environment problem, not a spec problem, so it
      // exits 2 like an unreadable input instead of 1 ("fix the spec").
      try {
        const out = flags.out;
        staged(flags, 'handoff', () => {
          mkdirSync(dirname(resolve(out)), { recursive: true });
          writeNamed(out, result.html);
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        io.stderr(`ak-render: cannot write ${flags.out}: ${reason}\n`);
        return 2;
      }
    } else {
      staged(flags, 'handoff', () => io.stdout(result.html));
      // Human-readable summary goes to stderr so stdout stays a clean artifact.
      if (!flags.json) {
        io.stderr(
          `ak-render: ${result.bytes} bytes, ${result.features.length} runtime features, hash ${result.hash}\n`,
        );
      }
    }

    if (flags.json) {
      say(
        `${JSON.stringify(
          {
            source: sourceLabel(file),
            out: flags.out ?? null,
            bytes: result.bytes,
            hash: result.hash,
            title: result.ir.meta.title,
            theme: result.theme.name,
            themeBase: result.theme.base,
            themeChain: result.theme.chain,
            features: result.features,
            nodes: result.ir.nodes.length,
            warnings: [...warnings, ...result.warnings],
          },
          null,
          2,
        )}\n`,
      );
    } else if (flags.out !== undefined) {
      say(
        `wrote ${result.bytes} bytes to ${flags.out} (${result.features.length} runtime features, hash ${result.hash})\n`,
      );
    }
    if (!together)
      for (const warning of result.warnings) {
        io.stderr(`warning: ${warning.path}: ${warning.message}\n`);
      }
    return 0;
  } catch (error) {
    if (isRenderError(error)) {
      const renderError = error as RenderError;
      io.stderr(`ak-render: ${renderError.message} (${renderError.path ?? '$'})\n`);
      const diagnostics = renderError.details?.diagnostics;
      if (Array.isArray(diagnostics)) {
        reportDiagnostics(
          io,
          diagnostics as { severity: string; path: string; nodeId?: string; message: string }[],
        );
      }
      return 1;
    }
    throw error;
  }
}

/** The full contract as text: the fields an author scans first. */
function contractText(contract: BlockDefinition): string {
  return `${contract.type} (${contract.kind}, v${contract.version})

purpose:  ${contract.purpose}
summary:  ${contract.summary}
props:    ${Object.keys(contract.props).join(', ') || '(none)'}
actions:  ${contract.actions.join(', ') || '(none)'}
features: ${contract.runtimeFeatures.join(', ') || '(none)'}
network:  ${contract.network}
sizes:    ${contract.sizing.sizes.join(', ')} (default: ${contract.sizing.default})
a11y:     ${contract.a11y}
`;
}

/** The compact contract as text: one line per prop, slot and parent. */
function compactContractText(contract: CompactBlockDescription): string {
  const lines = [
    `${contract.type} (${contract.kind}, ${contract.category}, v${contract.version}) — ${contract.summary}`,
    '  props:',
    ...contract.props.map((prop) => `    ${prop}`),
  ];
  if (contract.slots !== undefined) {
    lines.push('  slots:', ...contract.slots.map((slot) => `    ${slot}`));
  }
  if (contract.parents !== undefined) lines.push(`  parents: ${contract.parents.join(', ')}`);
  if (contract.data !== undefined) {
    const need = contract.data.required ? 'required' : 'optional';
    lines.push(`  data: ${need} — ${contract.data.description}`);
  }
  if (contract.actions !== undefined) lines.push(`  actions: ${contract.actions.join(', ')}`);
  if (contract.motion !== undefined) lines.push(`  motion: ${contract.motion.join(', ')}`);
  return `${lines.join('\n')}\n`;
}

function iconsCommand(args: string[], io: CliIo, flags: Flags): number {
  const [action, ...rest] = args;
  if (action === 'packs') {
    const packs = iconPackSummaries();
    if (flags.json) io.stdout(`${JSON.stringify(packs, null, 2)}\n`);
    else {
      for (const pack of packs) {
        io.stdout(`${pack.pack} (${pack.glyphs} icons, ${pack.license}) — ${pack.role}\n`);
        if (pack.attribution !== undefined) io.stdout(`  ${pack.attribution}\n`);
      }
    }
    return 0;
  }
  if (action === 'search') {
    if (rest.length === 0) {
      io.stderr('ak-render: icons search requires search terms\n');
      return 2;
    }
    if (flags.pack !== undefined && !isIconPack(flags.pack)) {
      io.stderr(`ak-render: --pack must be one of ${ICON_PACK_IDS.join(', ')}\n`);
      return 2;
    }
    const limit = flags.limit === undefined ? undefined : Number(flags.limit);
    if (
      limit !== undefined &&
      (!Number.isInteger(limit) || limit < 1 || limit > SEARCH_MAX_LIMIT)
    ) {
      io.stderr(`ak-render: --limit must be an integer from 1 to ${SEARCH_MAX_LIMIT}\n`);
      return 2;
    }
    const query = rest.join(' ');
    const hits = searchIcons(query, {
      ...(flags.pack === undefined || !isIconPack(flags.pack) ? {} : { pack: flags.pack }),
      ...(limit === undefined ? {} : { limit }),
    });
    if (flags.json) io.stdout(`${JSON.stringify(hits, null, 2)}\n`);
    else if (hits.length === 0) io.stdout(`no icons match "${query}"\n`);
    else for (const hit of hits) io.stdout(`${hit.icon}  [${hit.packs.join(', ')}]\n`);
    return 0;
  }
  if (action === 'describe') {
    const id = rest[0];
    if (id === undefined) {
      io.stderr('ak-render: icons describe requires an icon id\n');
      return 2;
    }
    const described = describeIcon(id);
    if (isIconProblem(described)) {
      io.stderr(`ak-render: ${described.message}\n`);
      const suggestions = (described.details as { suggestions?: string[] } | undefined)
        ?.suggestions;
      if (suggestions !== undefined && suggestions.length > 0) {
        io.stderr(`did you mean: ${suggestions.join(', ')}\n`);
      }
      return 1;
    }
    if (flags.json) io.stdout(`${JSON.stringify(described, null, 2)}\n`);
    else {
      io.stdout(`${described.icon} (${described.kind})\n`);
      for (const pack of described.packs) {
        io.stdout(
          `  ${pack.pack}: ${pack.glyph}  [${pack.variants.join(', ')}]  ${pack.license}\n`,
        );
      }
    }
    return 0;
  }
  io.stderr('ak-render: icons takes search, describe or packs\n');
  return 2;
}

function motionsCommand(args: string[], io: CliIo, flags: Flags): number {
  const [action, ...rest] = args;
  if (action === undefined) {
    const listing = motionCatalog();
    if (flags.json) {
      io.stdout(`${JSON.stringify(listing, null, 2)}\n`);
      return 0;
    }
    const width = Math.max(...listing.recipes.map((entry) => entry.id.length));
    for (const entry of listing.recipes) {
      const blocks = entry.blocks === '*' ? 'any block' : entry.blocks.join(', ');
      io.stdout(
        `${entry.id.padEnd(width)}  ${entry.triggers.join(', ')}${entry.script ? ' (adds script)' : ''} — ${entry.purpose}\n${' '.repeat(width + 2)}blocks: ${blocks}\n`,
      );
    }
    io.stdout(`\n${listing.usage}\n`);
    return 0;
  }
  if (action === 'search') {
    if (rest.length === 0) {
      io.stderr('ak-render: motions search requires search terms\n');
      return 2;
    }
    const query = rest.join(' ');
    const hits = searchMotions(query);
    if (flags.json) io.stdout(`${JSON.stringify(hits, null, 2)}\n`);
    else if (hits.length === 0) io.stdout(`no motion recipes match "${query}"\n`);
    else for (const hit of hits) io.stdout(`${hit.id} — ${hit.purpose}\n`);
    return 0;
  }
  if (action === 'describe') {
    if (rest.length === 0) {
      io.stderr('ak-render: motions describe requires a recipe id\n');
      return 2;
    }
    let described: ReturnType<typeof describeMotion>[];
    try {
      described = rest.map((id) => describeMotion(id, { compact: flags.compact }));
    } catch (error) {
      if (isRenderError(error)) {
        io.stderr(`ak-render: ${error.message}\n`);
        const suggestions = (error.details as { suggestions?: string[] } | undefined)?.suggestions;
        if (suggestions !== undefined && suggestions.length > 0) {
          io.stderr(`did you mean: ${suggestions.slice(0, 3).join(', ')}\n`);
        }
        return 1;
      }
      throw error;
    }
    if (flags.json) {
      io.stdout(`${JSON.stringify(rest.length === 1 ? described[0] : described, null, 2)}\n`);
      return 0;
    }
    io.stdout(described.map(motionDescriptionText).join('\n'));
    return 0;
  }
  io.stderr('ak-render: motions takes no argument, search <terms> or describe <id...>\n');
  return 2;
}

/** A recipe descriptor as text: one `field: value` line each, the example last. */
function motionDescriptionText(described: ReturnType<typeof describeMotion>): string {
  const lines = [`${described.id} — ${described.purpose}`];
  for (const [key, value] of Object.entries(described)) {
    if (key === 'id' || key === 'purpose' || key === 'example') continue;
    const text = Array.isArray(value)
      ? value.join(', ')
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
    lines.push(`  ${key}: ${text}`);
  }
  lines.push(`  example: ${JSON.stringify(described.example)}`);
  return `${lines.join('\n')}\n`;
}

const HTML_INPUT = /\.html?$/iu;

/** A piped page may open with a BOM or comments before its doctype. */
function looksLikeHtml(text: string): boolean {
  const start = text.replace(/^\uFEFF/u, '').replace(/^(?:\s*<!--[\s\S]*?-->)*\s*/u, '');
  // A YAML or JSON spec never starts with a tag, so any leading tag is a page
  // or a fragment of one.
  return /^<[!a-z]/iu.test(start);
}

function isMotionSeverity(value: string): value is MotionSeverity | 'none' {
  return value === 'none' || (MOTION_SEVERITIES as readonly string[]).includes(value);
}

function findingText(finding: MotionFinding): string {
  const where = finding.nodeId === undefined ? finding.path : `${finding.path} [${finding.nodeId}]`;
  const evidence = finding.evidence === undefined ? '' : `\n    evidence: ${finding.evidence}`;
  return `${finding.severity} ${finding.rule}: ${where}: ${finding.message}${evidence}\n    fix: ${finding.fix}\n`;
}

function motionCommand(args: string[], io: CliIo, flags: Flags): number | Promise<number> {
  const [action, file, ...extra] = args;
  if (action === 'studio' && file !== undefined && extra.length === 0) {
    return motionStudioCommand(file, io, flags);
  }
  if (action !== 'audit' || file === undefined || extra.length > 0) {
    io.stderr(`ak-render: usage: ${COMMANDS.motion?.usage ?? 'ak-render motion audit <spec>'}\n`);
    return 2;
  }
  const failOn = flags.failOn ?? 'error';
  if (!isMotionSeverity(failOn)) {
    io.stderr(`ak-render: --fail-on must be one of ${[...MOTION_SEVERITIES, 'none'].join(', ')}\n`);
    return 2;
  }
  const text = readSpecFile(file, io);
  if (text === undefined) return 2;
  if (isDeckSource(text)) return refuseDeckMotion('motion audit', file, flags, io);
  let baseline: MotionAuditReport | undefined;
  if (flags.baseline !== undefined) {
    try {
      baseline = JSON.parse(readFileSync(flags.baseline, 'utf8')) as MotionAuditReport;
      if (!Array.isArray(baseline.findings)) throw new Error('it has no findings list');
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      io.stderr(`ak-render: cannot read baseline ${flags.baseline}: ${reason}\n`);
      return 2;
    }
  }
  const html = HTML_INPUT.test(file) || (file === STDIN_PATH && looksLikeHtml(text));
  let qgp: UiQgpOptions | undefined;
  try {
    if (flags.qgpPrevious !== undefined) {
      throw new QgpPolicyError(
        '--qgp-previous applies to audit-ui; audit-motion always re-reads the spec',
      );
    }
    qgp = qgpCliOptions(flags, process.cwd());
  } catch (error) {
    if (!(error instanceof QgpPolicyError)) throw error;
    io.stderr(`ak-render: ${error.message}\n`);
    return 2;
  }
  // Without QGP the audit stays synchronous, exactly as before.
  if (qgp === undefined) {
    const result = html
      ? auditMotionHtml(text)
      : auditMotionSpec(text, { source: sourceLabel(file) });
    return motionAuditOutput(result, file, baseline, failOn, io, flags);
  }
  return auditMotionWithQgp(html ? { html: text } : { spec: text }, {
    source: sourceLabel(file),
    qgp,
  }).then(
    (result) => motionAuditOutput(result, file, baseline, failOn, io, flags),
    (error: unknown) => {
      if (!(error instanceof QgpPolicyError || error instanceof QgpOverrideError)) throw error;
      io.stderr(`ak-render: ${error.message}\n`);
      return 2;
    },
  );
}

function refuseDeckMotion(command: string, file: string, flags: Flags, io: CliIo): number {
  const text = readSpecFile(file, { ...io, stderr: () => undefined }) ?? '';
  return refuseOutput(motionRefusal(command, file, text), flags, io);
}

/** Print a motion report and return the exit code its gate gives. */
function motionAuditOutput(
  result: MotionAuditReport,
  file: string,
  baseline: MotionAuditReport | undefined,
  failOn: MotionSeverity | 'none',
  io: CliIo,
  flags: Flags,
): number {
  const comparison = baseline === undefined ? undefined : compareMotionAudits(baseline, result);
  // A baseline forgives known warnings and notes, never a standing error.
  const gated =
    comparison === undefined
      ? result.findings
      : [...comparison.added, ...result.findings.filter((finding) => finding.severity === 'error')];
  const failed =
    result.qgp?.decision.enforcement === 'enforce'
      ? result.qgp.decision.blocking
      : motionAuditFails(gated, failOn);

  if (flags.json) {
    io.stdout(
      `${JSON.stringify(
        {
          source: sourceLabel(file),
          ...result,
          ...(comparison === undefined ? {} : { baseline: comparison }),
          gate: { failOn, failed },
        },
        null,
        2,
      )}\n`,
    );
  } else {
    for (const finding of result.findings) io.stdout(findingText(finding));
    const { error, warning, info } = result.counts;
    io.stdout(
      `${sourceLabel(file)}: ${result.mode} audit (${result.reliability}), ${error} error(s), ${warning} warning(s), ${info} info; score ${result.score.value}/100 (advisory)\n`,
    );
    if (comparison !== undefined) {
      io.stdout(
        `baseline: ${comparison.added.length} new, ${comparison.resolved.length} resolved\n`,
      );
    }
    if (result.qgp !== undefined) io.stdout(qgpSummaryText(result.qgp));
    if (failed) io.stdout(`gate failed: findings at ${failOn} or above\n`);
  }
  return failed ? 1 : 0;
}

function uiFindingText(finding: UiFinding): string {
  const block =
    finding.nodeId === undefined
      ? ''
      : ` [${finding.nodeId}${finding.blockType === undefined ? '' : ` ${finding.blockType}`}]`;
  const check = [finding.viewport, finding.scheme, finding.mode].filter(
    (part) => part !== undefined,
  );
  const where = `${finding.path}${block}${check.length === 0 ? '' : ` @ ${check.join(' ')}`}`;
  const ref = finding.evidenceRef === undefined ? '' : ` (${finding.evidenceRef})`;
  return `${finding.severity} ${finding.rule}: ${where}: ${finding.message}\n    evidence: ${finding.evidence}${ref}\n    fix: ${finding.fix}\n`;
}

function isUiPreset(value: string): value is UiAuditPreset {
  return (UI_AUDIT_PRESETS as readonly string[]).includes(value);
}

function isUiSeverity(value: string): value is UiFinding['severity'] | 'none' {
  return value === 'none' || (UI_SEVERITIES as readonly string[]).includes(value);
}

async function auditUiCommand(args: string[], io: CliIo, flags: Flags): Promise<number> {
  const [file, ...extra] = args;
  if (file === undefined || extra.length > 0) {
    io.stderr(`ak-render: usage: ${COMMANDS['audit-ui']?.usage ?? 'ak-render audit-ui <spec>'}\n`);
    return 2;
  }
  let qgp: UiQgpOptions | undefined;
  try {
    qgp = qgpCliOptions(flags, process.cwd());
  } catch (error) {
    if (!(error instanceof QgpPolicyError)) throw error;
    io.stderr(`ak-render: ${error.message}\n`);
    return 2;
  }
  const preset = flags.preset ?? 'quick';
  if (!isUiPreset(preset)) {
    io.stderr(`ak-render: --preset must be one of ${UI_AUDIT_PRESETS.join(', ')}\n`);
    return 2;
  }
  const rubric = flags.rubric;
  if (rubric !== undefined && !(UI_AUDIT_RUBRICS as readonly string[]).includes(rubric)) {
    io.stderr(`ak-render: --rubric must be one of ${UI_AUDIT_RUBRICS.join(', ')}\n`);
    return 2;
  }
  const failOn = flags.failOn ?? 'error';
  if (!isUiSeverity(failOn)) {
    io.stderr(`ak-render: --fail-on must be one of ${[...UI_SEVERITIES, 'none'].join(', ')}\n`);
    return 2;
  }
  const timeoutMs = flags.timeout === undefined ? undefined : Number(flags.timeout);
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
    io.stderr('ak-render: --timeout must be a positive number of milliseconds\n');
    return 2;
  }
  const text = staged(flags, 'read', () => readSpecFile(file, io));
  if (text === undefined) return 2;
  if (isDeckSource(text)) {
    if (flags.preset !== undefined && flags.preset !== 'quick') {
      io.stderr(
        'ak-render: --preset has no effect on a deck, which has a static audit only; run audit-ui without it\n',
      );
      return 2;
    }
    const deck = deckText(text, io, flags, ['theme', 'json', 'failOn', 'preset']);
    return deck === undefined ? 2 : auditDeckCommand(deck, { json: flags.json, failOn, io });
  }
  const html = HTML_INPUT.test(file) || (file === STDIN_PATH && looksLikeHtml(text));
  const options: UiAuditOptions = {
    // With QGP, a profile picks the preset unless --preset names one.
    ...(qgp !== undefined && flags.preset === undefined ? {} : { preset }),
    ...(qgp === undefined ? {} : { qgp }),
    ...(rubric === undefined ? {} : { rubric: rubric as UiAuditRubric }),
    source: sourceLabel(file),
    // Relative assets resolve beside the spec or page, as they do when it opens.
    baseDir: file === STDIN_PATH ? process.cwd() : dirname(resolve(file)),
    ...(flags.theme === undefined || html ? {} : { theme: flags.theme }),
    ...(html ? {} : { themeCatalog: themeCatalogFor(flags, io) }),
    ...(flags.evidenceDir === undefined ? {} : { evidenceDir: resolve(flags.evidenceDir) }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(flags.chromium === undefined ? {} : { executablePath: flags.chromium }),
  };
  // A page read from a file is audited as HTML even when it does not open with a tag.
  const input = html && !looksLikeHtml(text) ? `<!-- page -->${text}` : text;
  let report: UiAuditReport;
  try {
    report =
      flags.profiler === undefined
        ? await auditUi(input, options)
        : await flags.profiler.timeAsync('audit', () => auditUi(input, options));
  } catch (error) {
    if (error instanceof QgpPolicyError || error instanceof QgpOverrideError) {
      io.stderr(`ak-render: ${error.message}\n`);
      return 2;
    }
    if (!isRenderError(error)) throw error;
    io.stderr(`ak-render: ${error.message} (${error.path ?? '$'})\n`);
    const diagnostics = error.details?.diagnostics;
    if (Array.isArray(diagnostics)) {
      reportDiagnostics(
        io,
        diagnostics as { severity: string; path: string; nodeId?: string; message: string }[],
      );
    }
    return 1;
  }
  // Under QGP enforce the decision is the gate (an override can clear it);
  // otherwise --fail-on gates exactly as before.
  const failed =
    report.qgp?.decision.enforcement === 'enforce'
      ? report.qgp.decision.blocking
      : uiAuditFails(report, failOn);
  if (flags.json) {
    io.stdout(
      `${JSON.stringify({ source: sourceLabel(file), ...report, gate: { failOn, failed } }, null, 2)}\n`,
    );
  } else {
    for (const finding of report.findings) io.stdout(uiFindingText(finding));
    const { error, warning, info } = report.counts;
    const scope =
      report.preset === 'quick'
        ? 'structural, no browser'
        : `${report.checks.length} browser check(s), scripts ${report.scripts}, ${report.blockedRequests} request(s) blocked`;
    const rubricLabel =
      report.rubric === undefined ? '' : ` + ${report.rubric.id} rubric v${report.rubric.version}`;
    io.stdout(
      `${sourceLabel(file)}: ${report.preset}${rubricLabel} audit (${scope})${report.complete ? '' : ', INCOMPLETE'}, ${error} error(s), ${warning} warning(s), ${info} info\n`,
    );
    if (report.qgp !== undefined) io.stdout(qgpSummaryText(report.qgp));
    if (failed)
      io.stdout(
        report.qgp?.decision.enforcement === 'enforce'
          ? `gate failed: QGP verdict ${report.qgp.decision.verdict} under enforce\n`
          : `gate failed: ${report.complete ? `findings at ${failOn} or above` : 'the audit did not complete'}\n`,
      );
  }
  return failed ? 1 : 0;
}

/** One line per QGP fact a reader acts on: verdict, coverage gaps, override. */
function qgpSummaryText(envelope: QgpEnvelope): string {
  const { receipt, decision } = envelope;
  const states = receipt.coverage.states;
  const untested = states.untested.length + states.unlisted;
  const lines = [
    `qgp: ${decision.verdict} (${decision.enforcement}${decision.blocking ? ', blocking' : ''}), profile ${receipt.policy.profile}, receipt ${receipt.digest.slice(0, 19)}`,
  ];
  if (states.planned > 0 || untested > 0) {
    lines.push(
      `qgp: states ${states.checked.length} checked, ${states.reused.length} reused, ${untested} untested of ${states.planned}`,
    );
  }
  for (const limitation of receipt.coverage.limitations)
    lines.push(`qgp: limitation: ${limitation}`);
  if (decision.override !== undefined) {
    lines.push(`qgp: overridden by ${decision.override.actor}: ${decision.override.reason}`);
  }
  return `${lines.join('\n')}\n`;
}

async function exportCommand(args: string[], io: CliIo, flags: Flags): Promise<number> {
  const fail = (code: string, message: string, extraFields: Record<string, unknown> = {}) => {
    if (flags.json)
      io.stdout(`${JSON.stringify({ ok: false, code, message, ...extraFields }, null, 2)}\n`);
    else io.stderr(`ak-render: export failed (${code}): ${message}\n`);
  };
  /** A usage problem: exit 2, and JSON on stdout when --json asked for it. */
  const bad = (message: string): number => {
    if (flags.json) fail('usage', message);
    else io.stderr(`ak-render: ${message}\n`);
    return 2;
  };
  const video = isVideoFormat(flags.format);
  const timeoutMs =
    video || flags.timeout === undefined ? DEFAULT_EXPORT_TIMEOUT_MS : Number(flags.timeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_EXPORT_TIMEOUT_MS) {
    return bad(
      `--timeout must be a whole number of milliseconds from 1 to ${MAX_EXPORT_TIMEOUT_MS}`,
    );
  }
  if (args[0] === 'doctor' && args.length === 1) {
    const report = await exportDoctor(flags.chromium, timeoutMs);
    const videos = await videoDoctor(flags.ffmpeg);
    if (flags.json) io.stdout(`${JSON.stringify({ ...report, video: videos }, null, 2)}\n`);
    else {
      for (const c of report.candidates)
        io.stdout(`${c.exists ? 'found  ' : 'missing'} ${c.source}: ${c.path}\n`);
      io.stdout(
        `driver: ${report.driver ? 'playwright-core found' : 'missing (npm i playwright-core)'}\n`,
      );
      io.stdout(
        report.chosen === undefined
          ? `no usable browser: ${report.problem ?? 'unknown'}\n`
          : `export uses ${report.chosen.path} ${report.version ?? ''}; WebGL 2: ${report.webgl2 ? report.renderer : `no (${report.problem ?? 'unknown'})`}\n`,
      );
      io.stdout(videoDoctorLine(videos));
    }
    return report.webgl2 ? 0 : 1;
  }
  const [file, ...extra] = args;
  const format = flags.format;
  if (file === undefined || extra.length > 0 || flags.out === undefined || format === undefined) {
    return bad(`usage: ${COMMANDS.export?.usage ?? 'ak-render export <spec>'}`);
  }
  const target = format === 'pdf' && flags.out === '-' ? '/dev/stdout' : flags.out;
  const clash = inputOverwrite(file, { '--out': target });
  if (clash !== undefined) return bad(clash);
  if (format !== 'pptx' && !video && !(EXPORT_FORMATS as readonly string[]).includes(format)) {
    return bad(`--format must be one of ${EXPORT_FORMATS.join(', ')}, pptx, mp4, webm`);
  }
  const videoOnly = Object.entries(VIDEO_ONLY_FLAGS).find(([, key]) => flags[key] !== undefined);
  if (!video && videoOnly !== undefined) {
    return bad(`${videoOnly[0]} only applies to export --format mp4 or webm`);
  }
  if (format === 'pptx') {
    const ignored = flags.given.filter((flag) => !PPTX_FLAGS.has(flag));
    if (ignored.length > 0) {
      return bad(`${ignored.join(', ')} cannot be used with --format pptx; leave it out`);
    }
  }
  if (flags.scheme !== undefined && flags.scheme !== 'light' && flags.scheme !== 'dark') {
    return bad('--scheme must be light or dark');
  }
  const width = flags.width === undefined ? 1440 : Number(flags.width);
  if (!Number.isInteger(width) || width < 320 || width > 3840) {
    return bad('--width must be a whole number of pixels from 320 to 3840');
  }
  const scale = flags.scale === undefined ? 2 : Number(flags.scale);
  if (!Number.isFinite(scale) || scale < 1 || scale > 3) {
    return bad('--scale must be a number from 1 to 3');
  }
  if (HTML_INPUT.test(file)) {
    return bad('export takes a spec; only compiler output runs in the export browser');
  }
  const unread: string[] = [];
  const text = staged(flags, 'read', () =>
    readSpecFile(file, flags.json ? { ...io, stderr: (line) => unread.push(line) } : io),
  );
  if (text === undefined) {
    if (!flags.json) return 2;
    fail(
      'invalid-input',
      unread
        .join('')
        .replace(/^ak-render: /u, '')
        .trim(),
    );
    return 2;
  }
  if (format === 'pptx') {
    const options = {
      strict: flags.strict === true,
      notes: flags.includeNotes === true,
      includeHidden: flags.includeHidden === true,
      includeAuthor: flags.includeAuthor === true,
      allowFallback: flags.allowFallback === true,
      allowOverflow: flags.allowOverflow === true,
      ...(flags.scheme === undefined ? {} : { scheme: flags.scheme as 'light' | 'dark' }),
      ...(flags.theme === undefined ? {} : { theme: flags.theme }),
    };
    return runPptxExport(text, flags.out, options, flags.json, io);
  }
  if (video && !isDeckSource(text)) {
    return bad(`--format ${format} exports a deck (kind: deck); a page has no video export`);
  }
  if (isDeckSource(text)) {
    return exportDeckCommand(file, target, format as ExportFormat, text, io, flags, {
      timeoutMs,
      scale,
      fail,
    });
  }
  const out = target === '/dev/stdout' ? target : resolve(target);
  // When the file goes to standard output, the receipt does not, and nothing
  // is said where standard error joins it. Asked before the export, which may
  // replace the file standard output is.
  const merged = takesStandardError(out);
  const warn: CliIo = merged ? { ...io, stderr: () => {} } : io;
  const say = merged ? () => {} : receiptStream(io, out);
  const together = flags.json && (io.merged || say === io.stderr);
  const warnings: Diagnostic[] = [];
  let html: string;
  try {
    const result = staged(flags, 'compile', () =>
      (flags.editable === true ? compileEditable : compile)(text, {
        ...profilerOption(flags),
        source: sourceLabel(file),
        modelResolver: createModelResolver(specDir(file)),
        pointCloudResolver: createPointCloudResolver(specDir(file)),
        localAssetCheck: createLocalAssetCheck(specDir(file)),
        ...(flags.theme === undefined ? {} : { theme: flags.theme }),
        themeCatalog: themeCatalogFor(flags, warn, together ? warnings : undefined),
      }),
    );
    html = result.html;
    if (together) warnings.push(...result.warnings);
    else
      for (const warning of result.warnings)
        warn.stderr(`warning: ${warning.path}: ${warning.message}\n`);
  } catch (error) {
    if (!isRenderError(error)) throw error;
    const renderError = error as RenderError;
    const diagnostics = Array.isArray(renderError.details?.diagnostics)
      ? (renderError.details.diagnostics as {
          severity: string;
          path: string;
          nodeId?: string;
          message: string;
        }[])
      : [];
    fail('invalid-spec', `${renderError.message} (${renderError.path ?? '$'})`, { diagnostics });
    if (!flags.json) reportDiagnostics(io, diagnostics);
    return 1;
  }
  try {
    const browserExport = () =>
      exportPage({
        html,
        format: format as ExportFormat,
        out,
        // A spec read from stdin resolves its relative assets against the working directory.
        baseDir: file === STDIN_PATH ? process.cwd() : dirname(resolve(file)),
        timeoutMs,
        viewport: { width, height: 900 },
        scale,
        ...(flags.scheme === undefined ? {} : { colorScheme: flags.scheme as 'light' | 'dark' }),
        ...(flags.chromium === undefined ? {} : { executablePath: flags.chromium }),
      });
    const receipt =
      flags.profiler === undefined
        ? await browserExport()
        : await flags.profiler.timeAsync('export', browserExport);
    if (receipt.missingAssets > 0 && !merged && !together)
      io.stderr(`warning: ${receipt.missingAssets} asset(s) were not found next to the spec\n`);
    if (flags.json)
      say(
        `${JSON.stringify({ ok: true, ...receipt, ...(warnings.length ? { warnings } : {}) }, null, 2)}\n`,
      );
    else {
      const issues = [
        receipt.missingAssets > 0 ? `${receipt.missingAssets} missing asset(s)` : '',
        receipt.blockedRequests > 0 ? `${receipt.blockedRequests} blocked request(s)` : '',
      ].filter(Boolean);
      say(
        `${receipt.out}: ${receipt.format} ${receipt.bytes} bytes in ${receipt.ms}ms, ${receipt.scenes} 3D scene(s) live on ${receipt.renderer || 'no WebGL'} (${receipt.browser.source} ${receipt.browser.version})${issues.length > 0 ? `; ${issues.join(', ')}` : ''}\n`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    // A refusal is not written onto standard output where the file was to go.
    const unwritten = error.code === 'write-failed' && isStandardOutput(out);
    if (unwritten && flags.json) {
      io.stderr(
        `${JSON.stringify({ ok: false, code: error.code, message: error.message }, null, 2)}\n`,
      );
    } else fail(error.code, error.message);
    return unwritten ? 2 : 1;
  }
}
/** `export <deck> --format pdf|png`, once the flags every export reads are checked. */
async function exportDeckCommand(
  file: string,
  target: string,
  format: ExportFormat,
  text: string,
  io: CliIo,
  flags: Flags,
  given: {
    timeoutMs: number;
    scale: number;
    fail: (code: string, message: string, extra?: Record<string, unknown>) => void;
  },
): Promise<number> {
  const { fail } = given;
  // --scale sizes pixels, so a PDF has no use for it.
  const video = isVideoFormat(format) ? format : undefined;
  const allowed =
    video !== undefined
      ? VIDEO_EXPORT_FLAGS
      : format === 'png'
        ? [...DECK_EXPORT_FLAGS, 'scale']
        : DECK_EXPORT_FLAGS;
  const unused = unusedDeckFlag(flags, allowed);
  if (unused !== undefined) return refuseOutput(unused, flags, io);
  if (format === 'png' && (target === STDIN_PATH || isPipeOrDevice(target))) {
    return refuseOutput(
      'a deck exports one PNG per slide; name a file for --out, not standard output, a pipe or a device',
      flags,
      io,
    );
  }
  const themed = themedDeckText(text, flags.theme);
  if ('refused' in themed) return refuseOutput(themed.refused, flags, io);
  const out = target === '/dev/stdout' ? target : resolve(target);
  const merged = format === 'pdf' && takesStandardError(out);
  const warn: CliIo = merged ? { ...io, stderr: () => {} } : io;
  let compiled: ReturnType<typeof compileDeckContext>;
  try {
    compiled = compileDeckContext(deckContext(file, text, io, flags));
  } catch (error) {
    if (!isRenderError(error)) throw error;
    const found = error.details?.diagnostics;
    const diagnostics = Array.isArray(found) ? (found as Diagnostic[]) : [];
    const next = `check it with \`${validateStep(file)}\``;
    fail('invalid-spec', `${error.message} (${error.path ?? '$'}); ${next}`, { diagnostics });
    if (!flags.json) reportDiagnostics(io, diagnostics);
    return 1;
  }
  if (!flags.json) reportDiagnostics(warn, compiled.diagnostics);
  if (video !== undefined) {
    if (target === STDIN_PATH) return refuseOutput('a video needs a file for --out', flags, io);
    return runVideoExport({
      inputFile: file,
      html: compiled.html,
      warnings: compiled.diagnostics,
      text: themed.text,
      format: video,
      out,
      baseDir: specDir(file),
      ...(flags.rehearsal === undefined ? {} : { rehearsalFile: flags.rehearsal }),
      ...(flags.captions === undefined ? {} : { captions: flags.captions }),
      ...(flags.ffmpeg === undefined ? {} : { ffmpeg: flags.ffmpeg }),
      ...(flags.chromium === undefined ? {} : { chromium: flags.chromium }),
      ...(flags.timeout === undefined ? {} : { timeout: flags.timeout }),
      ...(flags.scale === undefined ? {} : { scale: flags.scale }),
      ...(flags.scheme === undefined ? {} : { scheme: flags.scheme as 'light' | 'dark' }),
      json: flags.json,
      io,
    });
  }
  const omitted = deckOmissions(text);
  const say = merged ? () => {} : receiptStream(io, out);
  try {
    const receipt = await exportPage({
      html: compiled.html,
      deck: true,
      format,
      out,
      baseDir: specDir(file),
      ...(flags.timeout === undefined ? {} : { timeoutMs: given.timeoutMs }),
      scale: given.scale,
      ...(flags.scheme === undefined ? {} : { colorScheme: flags.scheme as 'light' | 'dark' }),
      ...(flags.chromium === undefined ? {} : { executablePath: flags.chromium }),
    });
    const { slides = 0, files = [], stills = 0 } = receipt.deck ?? {};
    const lines = omissionLines(omitted, stills);
    const stale = format === 'png' ? staleSlideFiles(out, slides) : [];
    if (stale.length > 0) {
      lines.push(
        `${stale.length} file(s) from an earlier export were not removed: ${stale.join(', ')}`,
      );
    }
    if (flags.json) {
      say(
        `${JSON.stringify({ ok: true, ...receipt, omitted, stale, warnings: compiled.diagnostics }, null, 2)}\n`,
      );
    } else {
      for (const line of lines) warn.stderr(`note: ${line}\n`);
      const written = format === 'png' ? `${files[0]} to ${files.at(-1)}` : receipt.out;
      say(
        `${written}: ${format} ${slides} slide(s), ${receipt.bytes} bytes in ${receipt.ms}ms (${receipt.browser.source} ${receipt.browser.version})\n`,
      );
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    const unwritten = error.code === 'write-failed' && isStandardOutput(out);
    if (unwritten && flags.json) {
      io.stderr(
        `${JSON.stringify({ ok: false, code: error.code, message: error.message }, null, 2)}\n`,
      );
    } else fail(error.code, error.message);
    return unwritten ? 2 : 1;
  }
}

/**
 * Start the loopback Motion Studio for one spec file. The server keeps the
 * process alive until it is interrupted; a failed start sets the exit code.
 */
function motionStudioCommand(file: string, io: CliIo, flags: Flags): number {
  if (file === STDIN_PATH || HTML_INPUT.test(file)) {
    io.stderr('ak-render: motion studio edits a YAML or JSON spec file, not stdin or HTML\n');
    return 2;
  }
  const port = flags.port === undefined ? 0 : Number(flags.port);
  if (!/^\d{1,5}$/u.test(flags.port ?? '0') || port > 65_535) {
    io.stderr('ak-render: --port must be an integer from 0 to 65535\n');
    return 2;
  }
  if (!existsSync(file)) {
    io.stderr(`ak-render: cannot read ${file}: no such file\n`);
    return 2;
  }
  // What cannot be read is left to the studio, which says why it did not start.
  const source = readSpecFile(file, { ...io, stderr: () => undefined });
  if (source !== undefined && isDeckSource(source)) {
    return refuseDeckMotion('motion studio', file, flags, io);
  }
  startMotionStudio({ file, port, themeCatalog: themeCatalogFor(flags, io) }).then(
    (studio) => {
      io.stdout(
        flags.json
          ? `${JSON.stringify({ url: studio.url, port: studio.port, file })}\n`
          : `Motion Studio for ${file}\n  ${studio.url}\nPress Ctrl-C to stop.\n`,
      );
      const stop = () => {
        void studio.close().then(() => process.exit(0));
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    },
    (error: unknown) => {
      io.stderr(
        `ak-render: motion studio failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    },
  );
  return 0;
}

/** A usage error for an output that would destroy the input. */
function refuseOutput(message: string, flags: Flags, io: CliIo): number {
  if (flags.json) {
    io.stdout(`${JSON.stringify({ ok: false, code: 'usage', message }, null, 2)}\n`);
  } else io.stderr(`ak-render: ${message}\n`);
  return 2;
}

/** Write `text` to `path`, reporting a failure as an environment problem. */
function writeOutput(path: string, text: string, io: CliIo): boolean {
  try {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    writeNamed(path, text);
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    io.stderr(`ak-render: cannot write ${path}: ${reason}\n`);
    return false;
  }
}

function composeCommand(args: string[], io: CliIo, flags: Flags): number {
  const file = args[0];
  if (file === 'intents') {
    const listing = [...composeIntents(), deckOutlineDescription('cli')];
    if (flags.json) io.stdout(`${JSON.stringify(listing, null, 2)}\n`);
    else for (const entry of listing) io.stdout(`${entry.intent}  ${entry.summary}\n`);
    return 0;
  }
  if (file === undefined) {
    io.stderr(
      `ak-render: compose requires an input path (intents: ${[...COMPOSE_INTENTS, DECK_OUTLINE_INTENT].join(', ')})\n`,
    );
    return 2;
  }
  const clash = inputOverwrite(file, { '--out': flags.out, '--spec-out': flags.specOut });
  if (clash !== undefined) return refuseOutput(clash, flags, io);
  // The spec and the page on one stream could not be told apart.
  const pageToo =
    !flags.dryRun && (flags.out === undefined ? !flags.json : isStandardOutput(flags.out));
  if (pageToo && flags.specOut !== undefined && isStandardOutput(flags.specOut)) {
    return refuseOutput(
      '--spec-out and --out would both write to standard output (the page goes there without --out); give the page a file, e.g. --out page.html',
      flags,
      io,
    );
  }
  const text = staged(flags, 'read', () => readSpecFile(file, io));
  if (text === undefined) return 2;

  if (flags.dryRun && flags.out !== undefined) {
    io.stderr('ak-render: --dry-run compiles nothing, so --out is ignored\n');
  }
  const deckInput = deckOutlineInput(text);
  if (deckInput !== undefined) {
    const unused = unusedDeckFlag(flags, ['out', 'specOut', 'theme', 'dryRun', 'json']);
    if (unused !== undefined) {
      io.stderr(`ak-render: ${unused}\n`);
      return 2;
    }
    return composeDeckCommand(deckInput, {
      dir: specDir(file),
      dryRun: flags.dryRun === true,
      json: flags.json,
      write: (path, data) => writeOutput(path, data, io),
      io: { ...io, stdout: receiptStream(io, flags.specOut, flags.dryRun ? undefined : flags.out) },
      ...(flags.theme === undefined ? {} : { theme: flags.theme }),
      ...(flags.specOut === undefined ? {} : { specOut: flags.specOut }),
      ...(flags.out === undefined ? {} : { out: flags.out }),
    });
  }
  const composed = compose(text, {
    ...profilerOption(flags),
    dryRun: flags.dryRun,
    themeCatalog: themeCatalogFor(flags, io),
    ...(flags.theme === undefined ? {} : { theme: flags.theme }),
  });
  if (!composed.ok || composed.spec === undefined) {
    const diagnostics = withDeckIntent(composed.diagnostics);
    if (flags.json) io.stdout(`${JSON.stringify({ ok: false, diagnostics }, null, 2)}\n`);
    else reportDiagnostics(io, diagnostics);
    return 1;
  }
  const specText = stringify(composed.spec);
  const result = composed.result;
  const out = flags.out;
  const say = receiptStream(io, flags.specOut, result === undefined ? undefined : out);
  if (flags.specOut !== undefined && !writeOutput(flags.specOut, specText, io)) return 2;
  if (
    result !== undefined &&
    out !== undefined &&
    !staged(flags, 'handoff', () => writeOutput(out, result.html, io))
  ) {
    return 2;
  }

  if (flags.json) {
    say(
      `${JSON.stringify(
        {
          ok: true,
          diagnostics: composed.diagnostics,
          specOut: flags.specOut ?? null,
          out: result === undefined ? null : (flags.out ?? null),
          ...(result === undefined
            ? { spec: composed.spec }
            : {
                bytes: result.bytes,
                hash: result.hash,
                title: result.ir.meta.title,
                theme: result.theme.name,
                nodes: result.ir.nodes.length,
                warnings: result.warnings,
              }),
        },
        null,
        2,
      )}\n`,
    );
  } else if (result === undefined) {
    // A dry run's product is the spec itself.
    if (flags.specOut === undefined) io.stdout(specText);
  } else if (flags.out === undefined) {
    io.stdout(result.html);
  } else {
    say(`wrote ${result.bytes} bytes to ${flags.out} (hash ${result.hash})\n`);
  }
  if (!flags.json) {
    for (const warning of composed.diagnostics.filter((item) => item.severity === 'warning')) {
      io.stderr(`warning: ${warning.path}: ${warning.message}\n`);
    }
  }
  return 0;
}

function publishCommand(args: string[], io: CliIo, flags: Flags): number | Promise<number> {
  const file = args[0];
  if (file === undefined || args.length > 1) {
    io.stderr(`ak-render: usage: ${PUBLISH_USAGE}\n`);
    return 2;
  }
  const clash = inputOverwrite(file, { '--out': flags.out, '--spec-out': flags.specOut });
  if (clash !== undefined) return refuseOutput(clash, flags, io);
  const text = readSpecFile(file, io);
  if (text === undefined) return 2;
  if (deckOutlineInput(text) !== undefined) {
    const step = composeStep(file);
    const again = file === STDIN_PATH ? ', piping the same input in' : '';
    io.stderr(`ak-render: ${notForDecks('publish', 'compose the deck first', step)}${again}\n`);
    return 2;
  }
  if (isDeckSource(text)) {
    io.stderr(`ak-render: ${renderRefusal('publish', file, text)}\n`);
    return 2;
  }
  return runPublishCommand(
    flags,
    {
      text,
      source: sourceLabel(file),
      themeCatalog: themeCatalogFor(flags, io),
      modelResolver: createModelResolver(specDir(file)),
      pointCloudResolver: createPointCloudResolver(specDir(file)),
      localAssetCheck: createLocalAssetCheck(specDir(file)),
    },
    io,
  );
}

/**
 * `ak-render patch <spec> <ops>`: edit the spec file in place. Ops are inline
 * JSON (an argument starting with `[`), a JSON or YAML file, or `-` for stdin.
 * The output is the hash and change list, never the spec.
 */
function patchCommand(args: string[], io: CliIo, flags: Flags): number {
  const [file, opsArg] = args;
  if (file === undefined || opsArg === undefined) {
    io.stderr('ak-render: patch requires a spec file and operations\n');
    return 2;
  }
  if (file === STDIN_PATH) {
    io.stderr('ak-render: patch edits a spec file in place; pass a file path, not -\n');
    return 2;
  }
  const inline = opsArg.trimStart().startsWith('[');
  const opsText = inline ? opsArg : staged(flags, 'read', () => readSpecFile(opsArg, io));
  if (opsText === undefined) return 2;
  let ops: unknown;
  try {
    ops = parseSpec(opsText, { source: inline ? '<ops>' : sourceLabel(opsArg) });
  } catch (error) {
    if (!isRenderError(error)) throw error;
    io.stderr(`ak-render: ${error.message}\n`);
    return 2;
  }

  let result: ReturnType<typeof patchSpecFile>;
  try {
    result = staged(flags, 'patch', () =>
      patchSpecFile(file, ops, {
        dryRun: flags.dryRun,
        ...(flags.stableIds === true ? { stableIds: true } : {}),
        ...(flags.baseHash === undefined ? {} : { baseHash: flags.baseHash }),
      }),
    );
  } catch (error) {
    if (isRenderError(error)) throw error;
    io.stderr(
      `ak-render: cannot patch ${file}: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }

  if (flags.json) {
    io.stdout(`${JSON.stringify({ source: file, ...result }, null, 2)}\n`);
  } else {
    if (result.written) {
      io.stdout(
        `patched ${file}: ${result.changes.length} operations, hash ${result.hash} (was ${result.baseHash})\n`,
      );
    } else if (result.applied) {
      const why = flags.dryRun
        ? 'dry run'
        : result.changes.length === 0
          ? 'no operations'
          : 'the patch adds errors';
      io.stdout(
        `not written (${why}): ${file}, hash ${result.hash} (current ${result.baseHash})\n`,
      );
    }
    if (!result.preserved && result.written) {
      io.stderr(`warning: ${file} was re-serialized; YAML comments and layout were not kept\n`);
    }
    reportDiagnostics(io, result.diagnostics);
  }
  return result.ok ? 0 : 1;
}

/**
 * Authoring-time helper: turn a public post URL into a `social-post` fragment.
 * It is the only command that reaches the network, and only to a fixed
 * endpoint allowlist; compile and validate never call it.
 */
async function resolvePostCommand(args: string[], io: CliIo, flags: Flags): Promise<number> {
  const url = args[0];
  if (url === undefined || args.length > 1) {
    io.stderr('ak-render: resolve-post requires exactly one post URL\n');
    return 2;
  }
  let timeoutMs: number | undefined;
  if (flags.timeout !== undefined) {
    timeoutMs = Number(flags.timeout);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
      io.stderr('ak-render: --timeout must be an integer between 1 and 60000 ms\n');
      return 2;
    }
  }
  try {
    const block = await resolvePost(url, timeoutMs === undefined ? {} : { timeoutMs });
    io.stdout(
      flags.json
        ? `${JSON.stringify({ ok: true, platform: block.platform, block }, null, 2)}\n`
        : stringify(block, { lineWidth: 0 }),
    );
    return 0;
  } catch (error) {
    if (!(error instanceof ResolvePostError)) throw error;
    if (flags.json) {
      io.stdout(
        `${JSON.stringify({ ok: false, code: error.code, message: error.message }, null, 2)}\n`,
      );
    } else {
      io.stderr(`ak-render: resolve-post: ${error.message}\n`);
    }
    return 1;
  }
}

const COMMANDS: Record<string, Command> = {
  compile: {
    summary: 'Compile a Page Spec to a standalone HTML artifact.',
    usage:
      'ak-render <spec.yaml|spec.json|-> [--out <file.html>] [--theme <preset>] [--editable] [--presenter] [--allow-overflow] [--strict] [--json]',
    run: compileCommand,
  },
  present: {
    summary: 'Present a deck with a phone remote on a trusted local network.',
    usage: PRESENT_USAGE,
    run: runPresentCommand,
  },
  design: {
    summary:
      'Three looks of one deck, an approved brand kit from local files, and bounded repairs. Review a deck with `audit-ui`.',
    usage: DESIGN_USAGE,
    run: designCommand,
  },
  compose: {
    summary:
      'Build a page from a typed intent and content slots; writes the expanded spec on request. `compose intents` lists them, deck-outline (a slide deck) among them.',
    usage:
      'ak-render compose <input.yaml|input.json|-> [--out <file.html>] [--spec-out <spec.yaml>] [--theme <preset>] [--dry-run] [--json]\n  ak-render compose intents [--json]',
    run: composeCommand,
  },
  publish: {
    summary:
      'One bounded call from content to a verified page file or a versioned report in a destination folder: compose or validate, safe repair, compile, quick audit, write, read back; prints a receipt.',
    usage: PUBLISH_USAGE,
    run: publishCommand,
  },
  destination: {
    summary:
      'Manage reports in a local destination folder: list versions, roll back, make public or private, revoke.',
    usage: DESTINATION_USAGE,
    run: (args, io, flags) => runDestinationCommand(args, flags, io),
  },
  document: {
    summary: DOCUMENT_SUMMARY,
    usage: DOCUMENT_USAGE,
    run: (args, io) => runDocumentCommand(args, io),
  },
  docs: {
    summary:
      'Local documents with history: list, create, restore, export, or edit them in Docs Studio.',
    usage: DOCS_USAGE,
    run: (args, io) => runDocsCommand(args, io),
  },
  validate: {
    summary: 'Validate a Page Spec without rendering it.',
    usage:
      'ak-render validate <spec.yaml|spec.json|-> [--suggest] [--allow-overflow] [--strict] [--json]',
    run: (args, io, flags) => {
      const file = args[0];
      if (file === undefined) {
        io.stderr('ak-render: validate requires a spec path\n');
        return 2;
      }
      const text = staged(flags, 'read', () => readSpecFile(file, io));
      if (text === undefined) return 2;
      if (isDeckSource(text)) {
        const options = ['theme', 'json', 'allowOverflow', 'strict'];
        if (deckText(text, io, flags, options) === undefined) return 2;
        return validateDeckCommand(deckContext(file, text, io, flags));
      }
      if (flags.strict === true) return refuseOutput(STRICT_SCOPE, flags, io);
      if (flags.allowOverflow === true) return refuseOutput(PAGE_OVERFLOW, flags, io);

      const result = staged(flags, 'validate', () =>
        validate(text, {
          source: sourceLabel(file),
          suggest: flags.suggest,
          localAssetCheck: createLocalAssetCheck(specDir(file)),
          themeCatalog: themeCatalogFor(flags, io),
        }),
      );
      if (flags.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.ok) {
        const { summary } = result;
        io.stdout(
          printable(
            `ok: ${sourceLabel(file)}\n  title: ${summary.title}\n  theme: ${summary.themePreset}\n  blocks: ${summary.blocks} (nodes: ${summary.nodes})\n  depth: ${summary.depth}, bytes: ${summary.bytes}\n`,
          ),
        );
      } else {
        reportDiagnostics(io, result.diagnostics);
        reportFixes(io, result.diagnostics);
      }
      // A failed run already listed every diagnostic, warnings included.
      if (!flags.json && result.ok) {
        for (const warning of result.diagnostics.filter((item) => item.severity === 'warning')) {
          io.stderr(`warning: ${warning.path}: ${warning.message}\n`);
        }
      }
      return result.ok ? 0 : 1;
    },
  },
  repair: {
    summary:
      'Apply only semantics-preserving fixes to a Page Spec, revalidate, and log each change.',
    usage: 'ak-render repair <spec.yaml|spec.json|-> [--out <file>] [--json]',
    run: repairCommand,
  },
  patch: {
    summary:
      'Edit a spec file in place with a JSON Patch; /blocks/@<id> addresses a block by its id.',
    usage:
      "ak-render patch <spec.yaml|spec.json> <ops.json|-|'[...]'> [--base-hash <hash>] [--stable-ids] [--dry-run] [--json]\n  (Windows PowerShell drops the double quotes in inline JSON: pass the operations as a file.)",
    run: patchCommand,
  },
  catalog: {
    summary: 'List available blocks by category, and actions (compact).',
    usage: `ak-render catalog [--category <${BLOCK_CATEGORIES.join('|')}>] [--json]`,
    run: (_args, io, flags) => {
      const listing = catalog(flags.category === undefined ? {} : { category: flags.category });
      io.stdout(`${flags.json ? formatCatalogJson(listing) : catalogText(listing)}\n`);
      return 0;
    },
  },
  'search-catalog': {
    summary: 'Find block types by intent words, best match first.',
    usage: 'ak-render search-catalog <terms...> [--json]',
    run: (args, io, flags) => {
      if (args.length === 0) {
        io.stderr('ak-render: search-catalog requires search terms\n');
        return 2;
      }
      const query = args.join(' ');
      const hits = searchCatalog(query);
      if (flags.json) {
        io.stdout(`${JSON.stringify(hits, null, 2)}\n`);
      } else if (hits.length === 0) {
        io.stdout(`no blocks match "${query}"\n`);
      } else {
        for (const hit of hits) {
          const use = hit.use === undefined ? '' : ` [${hit.use}]`;
          io.stdout(`${hit.type} (${hit.category}) — ${hit.summary}${use}\n`);
        }
      }
      return 0;
    },
  },
  icons: {
    summary: 'Find and describe icons: search <query>, describe <icon>, packs.',
    usage: `ak-render icons <search <query...> [--pack <${ICON_PACK_IDS.join('|')}>] [--limit <n>]|describe <icon>|packs> [--json]`,
    run: (args, io, flags) => iconsCommand(args, io, flags),
  },
  describe: {
    summary: 'Show the contract for block types, or for the deck document.',
    usage: 'ak-render describe <type...> [--compact] [--json]\n  ak-render describe deck [--json]',
    run: (args, io, flags) => {
      if (args.length === 0) {
        io.stderr('ak-render: describe requires a block type, or deck\n');
        return 2;
      }
      if (args.length === 1 && args[0] === DECK_OUTLINE_INTENT) {
        io.stdout(`${JSON.stringify(deckOutlineDescription('cli'), null, 2)}\n`);
        return 0;
      }
      if (args.length === 1 && args[0] === 'deck') {
        const deck = describeDeck();
        io.stdout(`${flags.json ? JSON.stringify(deck, null, 2) : formatDeckDescription(deck)}\n`);
        return 0;
      }
      let entries: ReturnType<typeof describeBatch>;
      try {
        entries = describeBatch(args, { compact: flags.compact });
      } catch (error) {
        if (isRenderError(error)) {
          io.stderr(`ak-render: ${error.message}\n`);
          return 1;
        }
        throw error;
      }
      // An unknown type among known ones still fails the run, after the rest print.
      const unknown = entries.flatMap((entry) => ('error' in entry ? [entry.error] : []));
      for (const message of unknown) io.stderr(`ak-render: ${message}\n`);
      const code = unknown.length === 0 ? 0 : 1;
      if (flags.json) {
        // The reply's shape follows the call: one type, one object.
        io.stdout(`${JSON.stringify(args.length === 1 ? entries[0] : entries, null, 2)}\n`);
        return code;
      }
      const sections = entries.flatMap((entry) => {
        if ('error' in entry) return [];
        return ['purpose' in entry ? contractText(entry) : compactContractText(entry)];
      });
      io.stdout(sections.join('\n'));
      return code;
    },
  },
  recipes: {
    summary: 'List page recipes: complete starter specs for common pages.',
    usage: 'ak-render recipes [--json]',
    run: (_args, io, flags) => {
      const listing = recipes();
      if (flags.json) {
        io.stdout(`${JSON.stringify(listing, null, 2)}\n`);
        return 0;
      }
      const width = Math.max(...listing.map((entry) => entry.name.length));
      for (const entry of listing) io.stdout(`${entry.name.padEnd(width)}  ${entry.summary}\n`);
      return 0;
    },
  },
  recipe: {
    summary: 'Print one page recipe as a starter Page Spec (YAML).',
    usage: 'ak-render recipe <name> [--json]',
    run: (args, io, flags) => {
      const name = args[0];
      if (name === undefined) {
        io.stderr('ak-render: recipe requires a recipe name (see ak-render recipes)\n');
        return 2;
      }
      let found: PageRecipe;
      try {
        found = recipe(name);
      } catch (error) {
        if (isRenderError(error)) {
          io.stderr(`ak-render: ${error.message}\n`);
          return 1;
        }
        throw error;
      }
      io.stdout(flags.json ? `${JSON.stringify(found, null, 2)}\n` : found.spec);
      return 0;
    },
  },
  motions: {
    summary: 'List, search and describe compiler-owned motion recipes.',
    usage: 'ak-render motions [search <terms...>|describe <id...> [--compact]] [--json]',
    run: motionsCommand,
  },
  motion: {
    summary:
      'Audit the motion of a Page Spec or compiled page, or open the local Motion Studio for a spec.',
    usage:
      'ak-render motion audit <spec|page.html|-> [--fail-on <error|warning|info|none>] [--baseline <report.json>] [--qgp <mode|profile|json>] [--qgp-config <file>] [--json]\n  ak-render motion studio <spec> [--port <n>] [--json]',
    run: motionCommand,
  },
  'audit-ui': {
    summary:
      'Audit the visual quality of a compiled page: quick (structural) or publication (real browser, 375/768/1440, light/dark, print, no-JS, reduced motion).',
    usage:
      'ak-render audit-ui <spec|page.html|-> [--preset <quick|publication>] [--rubric editorial] [--fail-on <error|warning|info|none>] [--evidence-dir <dir>] [--timeout <ms>] [--chromium <path>] [--theme <preset>] [--qgp <mode|profile|json>] [--qgp-config <file>] [--qgp-previous <report.json>] [--qgp-override-by <actor> --qgp-override-reason <text>] [--json]',
    run: auditUiCommand,
  },
  canvas: {
    summary: 'Edit design files in a local studio, import or export them, and share libraries.',
    usage: CANVAS_USAGE,
    run: canvasCommand,
  },
  export: {
    summary:
      'Export a spec or a deck to PNG or PDF through a local Chrome, Edge or Playwright Chromium (never downloaded); 3D scenes on a page must draw a live WebGL frame. A deck gives one PDF page, or one numbered PNG, per visible slide, or a narrated MP4 or WebM video through a local ffmpeg. `export doctor` reports the browser and its WebGL 2 support.',
    usage: `ak-render export <spec|-> --format <png|pdf> --out <file> [--scheme <light|dark>] [--width <px>] [--scale <1-3>] [--chromium <path>] [--timeout <ms>] [--theme <preset>] [--json]\n  ${PPTX_USAGE}\n  ${VIDEO_USAGE}\n  ak-render export doctor [--chromium <path>] [--ffmpeg <path>] [--json]`,
    run: exportCommand,
  },
  'resolve-post': {
    summary:
      'Fetch a public X, YouTube, Bluesky, Reddit or Hacker News post and print it as a social-post block (authoring time only; compile stays offline).',
    usage: 'ak-render resolve-post <post-url> [--timeout <ms>] [--json]',
    run: resolvePostCommand,
  },
  mcp: {
    summary:
      'Serve the catalog, describe, icon, motion, recipe, validate, repair, patch, audit-motion, audit-ui, compose, publish, render, export and themes tools over MCP stdio; --live adds the opt-in live-preview tool.',
    usage: 'ak-render mcp [--profile] [--live [--port <n>]]',
    run: (_args, io, flags) => {
      // The server keeps the process alive until its client closes stdin.
      // With profiling on, each tool call reports its own stage profile.
      // --live adds the `live` tool; its loopback preview listener starts on
      // the first `live start`, never before, and only on 127.0.0.1.
      const port = flags.port === undefined ? 0 : Number(flags.port);
      if (
        flags.port !== undefined &&
        (!flags.live || !/^\d{1,5}$/u.test(flags.port) || port > 65_535)
      ) {
        io.stderr('ak-render: mcp --port needs --live and an integer from 0 to 65535\n');
        return 2;
      }
      serveMcp({
        cwd: process.cwd(),
        home: homedir(),
        ...(io.merged ? {} : profileSinkFor(flags.profile, (line) => io.stderr(line))),
        ...(flags.live ? { live: createLocalLiveHost(process.cwd(), homedir(), port) } : {}),
      });
      return 0;
    },
  },
  themes: {
    summary: 'List theme presets (mood, best-for, fonts, colours), or one in full.',
    usage: 'ak-render themes [name] [--theme-file <file>] [--no-theme-discovery] [--json]',
    run: (args, io, flags) => {
      const catalog = themeCatalogFor(flags, io);
      const names = Object.keys(catalog.entries).sort();
      const [name, ...extra] = args;
      if (extra.length > 0) {
        io.stderr('ak-render: themes takes at most one preset name\n');
        return 2;
      }
      if (name !== undefined) {
        const entry = Object.hasOwn(catalog.entries, name) ? catalog.entries[name] : undefined;
        if (entry === undefined) {
          io.stderr(`ak-render: unknown theme preset "${name}"; presets: ${names.join(', ')}\n`);
          return 2;
        }
        const detail = presetDetail(catalog.entries, entry);
        if (flags.json) {
          io.stdout(`${JSON.stringify(detail, null, 2)}\n`);
          return 0;
        }
        const { fonts, colors, ...rest } = detail;
        for (const [key, value] of Object.entries(rest)) io.stdout(`${key.padEnd(12)}${value}\n`);
        io.stdout(
          `fonts       heading ${fonts.heading}, body ${fonts.body}, mono ${fonts.mono}\n` +
            `colors      light ${colors.light}; dark ${colors.dark} (background text accent)\n`,
        );
        return 0;
      }
      const summaries = names.map((key) =>
        presetSummary(catalog.entries, catalog.entries[key] as PresetEntry),
      );
      if (flags.json) {
        io.stdout(`[\n${summaries.map((summary) => JSON.stringify(summary)).join(',\n')}\n]\n`);
        return 0;
      }
      for (const summary of summaries) {
        const about =
          summary.mood === undefined
            ? (summary.description ?? '')
            : `${summary.mood}; ${summary.bestFor}`;
        const file = summary.file === undefined ? '' : ` (${summary.file})`;
        io.stdout(
          `${summary.name.padEnd(17)} ${summary.origin.padEnd(8)} ${about} | ${summary.fonts} | ${summary.colors}${file}\n`,
        );
      }
      return 0;
    },
  },
};

function helpText(): string {
  const usage = Object.values(COMMANDS)
    .map((command) => `  ${command.usage}`)
    .join('\n');
  const width = Math.max(...Object.keys(COMMANDS).map((name) => name.length));
  const summaries = Object.entries(COMMANDS)
    .map(([name, command]) => `  ${name.padEnd(width)} ${command.summary}`)
    .join('\n');
  return `${PACKAGE_NAME} ${VERSION}

Deterministic, offline compiler from a declarative Page Spec (JSON/YAML) to a
self-contained interactive HTML artifact. The local compiler is canonical: no
account, no network, no server.

Usage:
${usage}
  ak-render --help
  ak-render --version

Commands:
${summaries}

The first positional argument may be a spec path with the compile command
implied. Pass - as the spec path to read the spec from standard input. No
command prompts, and every command except mcp accepts --json.

--profile (or AK_RENDER_PROFILE=1) writes one JSON line of stage timings,
counts and peak memory to stderr; it never contains spec or page content and
never changes the output. With mcp it reports once per tool call.
`;
}

const VALUE_FLAGS = [
  '--out',
  '--spec-out',
  '--theme',
  '--theme-file',
  '--category',
  '--pack',
  '--limit',
  '--fail-on',
  '--baseline',
  '--port',
  '--preset',
  '--rubric',
  '--evidence-dir',
  '--timeout',
  '--chromium',
  '--rehearsal',
  '--captions',
  '--ffmpeg',
  '--base-hash',
  '--quality',
  '--idempotency-key',
  '--destination',
  '--path',
  '--visibility',
  '--base-url',
  '--store',
  '--format',
  '--frame',
  '--scheme',
  '--width',
  '--scale',
  '--qgp',
  '--qgp-config',
  '--qgp-previous',
  '--qgp-override-by',
  '--qgp-override-reason',
] as const;

/** Build the preset catalog for this invocation from flags and discovery. */
function themeCatalogFor(flags: Flags, io: CliIo, warnings?: Diagnostic[]): ThemeCatalog {
  const catalog = buildThemeCatalog({
    cwd: process.cwd(),
    home: homedir(),
    ...(flags.themeFile === undefined ? {} : { files: [flags.themeFile] }),
    discovery: flags.themeDiscovery,
  });
  for (const problem of catalog.problems) {
    if (warnings) warnings.push({ code: 'SPEC_VALIDATION_ERROR', severity: 'warning', ...problem });
    else io.stderr(`warning: ${problem.path}: ${problem.message}\n`);
  }
  return catalog;
}

function parseArgs(args: string[]): ParsedArgs | { error: string } {
  const flags: Flags = {
    json: false,
    compact: false,
    dryRun: false,
    suggest: false,
    themeDiscovery: true,
    profile: false,
    live: false,
    given: [],
  };
  const positional: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg.startsWith('--')) flags.given.push(arg);
    if (arg === '--json') {
      flags.json = true;
      continue;
    }
    if (arg === '--compact') {
      flags.compact = true;
      continue;
    }
    if (arg === '--dry-run') {
      flags.dryRun = true;
      continue;
    }
    if (arg === '--allow-overflow') {
      flags.allowOverflow = true;
      continue;
    }
    if (arg === '--stable-ids') {
      flags.stableIds = true;
      continue;
    }
    if (arg === '--editable') {
      flags.editable = true;
      continue;
    }
    if (arg === '--presenter') {
      flags.presenter = true;
      continue;
    }
    if (arg === '--strict') {
      flags.strict = true;
      continue;
    }
    if (arg === '--include-notes') {
      flags.includeNotes = true;
      continue;
    }
    if (arg === '--include-hidden') {
      flags.includeHidden = true;
      continue;
    }
    if (arg === '--include-author') {
      flags.includeAuthor = true;
      continue;
    }
    if (arg === '--allow-fallback') {
      flags.allowFallback = true;
      continue;
    }
    if (arg === '--suggest') {
      flags.suggest = true;
      continue;
    }
    if (arg === '--no-theme-discovery') {
      flags.themeDiscovery = false;
      continue;
    }
    if (arg === '--profile') {
      flags.profile = true;
      continue;
    }
    if (arg === '--live') {
      flags.live = true;
      continue;
    }
    const valueFlag = VALUE_FLAGS.find((candidate) => candidate === arg);
    if (valueFlag !== undefined) {
      const value = args[index + 1];
      if (value === undefined) return { error: `${valueFlag} requires a value` };
      if (valueFlag === '--out') flags.out = value;
      else if (valueFlag === '--spec-out') flags.specOut = value;
      else if (valueFlag === '--theme') flags.theme = value;
      else if (valueFlag === '--category') flags.category = value;
      else if (valueFlag === '--pack') flags.pack = value;
      else if (valueFlag === '--limit') flags.limit = value;
      else if (valueFlag === '--fail-on') flags.failOn = value;
      else if (valueFlag === '--baseline') flags.baseline = value;
      else if (valueFlag === '--port') flags.port = value;
      else if (valueFlag === '--preset') flags.preset = value;
      else if (valueFlag === '--rubric') flags.rubric = value;
      else if (valueFlag === '--evidence-dir') flags.evidenceDir = value;
      else if (valueFlag === '--timeout') flags.timeout = value;
      else if (valueFlag === '--chromium') flags.chromium = value;
      else if (valueFlag === '--rehearsal') flags.rehearsal = value;
      else if (valueFlag === '--captions') flags.captions = value;
      else if (valueFlag === '--ffmpeg') flags.ffmpeg = value;
      else if (valueFlag === '--base-hash') flags.baseHash = value;
      else if (valueFlag === '--quality') flags.quality = value;
      else if (valueFlag === '--idempotency-key') flags.idempotencyKey = value;
      else if (valueFlag === '--destination') flags.destination = value;
      else if (valueFlag === '--path') flags.path = value;
      else if (valueFlag === '--visibility') flags.visibility = value;
      else if (valueFlag === '--base-url') flags.baseUrl = value;
      else if (valueFlag === '--store') flags.store = value;
      else if (valueFlag === '--format') flags.format = value;
      else if (valueFlag === '--frame') flags.frame = value;
      else if (valueFlag === '--scheme') flags.scheme = value;
      else if (valueFlag === '--width') flags.width = value;
      else if (valueFlag === '--scale') flags.scale = value;
      else if (valueFlag === '--qgp') flags.qgp = value;
      else if (valueFlag === '--qgp-config') flags.qgpConfig = value;
      else if (valueFlag === '--qgp-previous') flags.qgpPrevious = value;
      else if (valueFlag === '--qgp-override-by') flags.qgpOverrideBy = value;
      else if (valueFlag === '--qgp-override-reason') flags.qgpOverrideReason = value;
      else flags.themeFile = value;
      index += 1;
      continue;
    }
    positional.push(arg);
  }
  return { flags, positional };
}

/** Under --json a terminal may show the answer; a page or spec is left as written. */
const jsonSafe = (io: CliIo): CliIo => ({
  ...io,
  stdout: (text) => io.stdout(/^[[{]/u.test(text) ? printableJson(text) : text),
});

/**
 * Run the CLI. Returns the process exit code, or a promise of it for a command
 * that has to wait (the publication audit drives a browser).
 */
export function run(argv: readonly string[], to: CliIo = defaultIo): number | Promise<number> {
  // Every message goes through here; an artifact on stdout is left as written.
  const io: CliIo = { ...to, stderr: (text) => to.stderr(printable(text)) };
  const args = argv.filter((arg) => arg !== '');
  const first = args[0];

  if (args.length === 0) {
    io.stdout(helpText());
    return 2;
  }
  if (first === '--help' || first === '-h' || first === 'help') {
    io.stdout(helpText());
    return 0;
  }
  if (first === '--version' || first === '-v' || first === 'version') {
    io.stdout(`${VERSION}\n`);
    return 0;
  }

  // `ak-render <command> --help` prints that command's usage instead of
  // treating the flag as a spec path; `ak-render page.yaml --help` means compile.
  const named = (first === undefined ? undefined : COMMANDS[first]) ?? COMMANDS.compile;
  if (named !== undefined && args.slice(1).some((arg) => arg === '--help' || arg === '-h')) {
    io.stdout(`${named.summary}\n\nUsage:\n  ${named.usage}\n`);
    return 0;
  }

  if (first === 'present') return runPresentCommand(args.slice(1), io);

  // `document` owns its options, so they reach it unparsed.
  if (first === 'document' || first === 'docs') {
    const answers = args.includes('--json') ? jsonSafe(io) : io;
    const command = first === 'document' ? runDocumentCommand : runDocsCommand;
    return command(args.slice(1), answers);
  }

  const mistyped = mistypedCommand(first);
  if (mistyped !== undefined) {
    io.stderr(
      `ak-render: unknown command "${first}"; did you mean "${mistyped}"? (ak-render --help lists the commands; to compile a file of that name, write ./${first})\n`,
    );
    return 2;
  }

  const parsed = parseArgs(args.slice(1));
  if ('error' in parsed) {
    io.stderr(`ak-render: ${parsed.error}\n`);
    return 2;
  }

  // `ak-render page.yaml --out page.html` is the documented primary surface.
  const command = first === undefined ? undefined : COMMANDS[first];
  const resolved = command ?? COMMANDS.compile;
  const positional =
    command === undefined && first !== undefined
      ? [first, ...parsed.positional]
      : parsed.positional;

  const name = command === undefined ? 'compile' : (first ?? 'compile');
  if (name !== 'export' || parsed.flags.format !== 'pptx') {
    // Compile and validate take --strict for a deck, and only they can tell.
    const takesStrict = name === 'compile' || name === 'validate';
    const stray = Object.entries(PPTX_ONLY_FLAGS).find(
      ([flag, key]) => parsed.flags[key] === true && !(takesStrict && flag === '--strict'),
    );
    if (stray !== undefined) {
      const message =
        stray[0] === '--strict' ? STRICT_SCOPE : `${stray[0]} only applies to export --format pptx`;
      return refuseOutput(message, parsed.flags, io);
    }
  }
  const merged = to === defaultIo && standardStreamsMerged();
  if (merged) io.merged = true;
  const profiled =
    !merged &&
    name !== 'mcp' &&
    (parsed.flags.profile || profilingRequested(process.env.AK_RENDER_PROFILE));
  if (profiled) {
    parsed.flags.profiler = createStageProfiler({ operation: name, memory: nodeMemorySampler() });
  }
  // A receipt on a joined pipe would append text to the HTML or spec.
  // Preserve diagnostics on failure.
  const messages =
    merged &&
    ['compile', 'compose'].includes(name) &&
    (parsed.flags.out === undefined ||
      isStandardOutput(parsed.flags.out) ||
      (name === 'compose' &&
        parsed.flags.specOut !== undefined &&
        isStandardOutput(parsed.flags.specOut)))
      ? ([] as string[])
      : undefined;
  const finish = (code: number): number => {
    if (messages && code !== 0) io.stderr(messages.join(''));
    if (parsed.flags.profiler !== undefined) {
      writeProfile(parsed.flags.profiler.report(code === 0 ? 'ok' : 'failed'), (line) =>
        io.stderr(line),
      );
    }
    return code;
  };

  const answers = messages ? { ...io, stderr: (line: string) => messages.push(line) } : io;
  const output = parsed.flags.json ? jsonSafe(answers) : answers;

  let outcome: number | Promise<number>;
  try {
    outcome = resolved === undefined ? 2 : resolved.run(positional, output, parsed.flags);
  } catch (error) {
    if (isRenderError(error)) {
      io.stderr(`ak-render: ${error.message}\n`);
      return finish(1);
    }
    finish(1);
    throw error;
  }
  if (typeof outcome === 'number') return finish(outcome);
  return outcome.then(finish, (error: unknown) => {
    finish(1);
    throw error;
  });
}

/**
 * The command a first argument most likely meant, when it names no command and
 * no file. A spec path has a dot or a slash, so a bare word that is not on disk
 * is a mistyped command rather than a missing spec.
 */
function mistypedCommand(first: string | undefined): string | undefined {
  if (first === undefined || Object.hasOwn(COMMANDS, first)) return undefined;
  if (!/^[a-z][a-z-]*$/iu.test(first) || existsSync(first)) return undefined;
  // Swapped letters (`valdiate`) are within the typo distance this ranks.
  return suggestNames(first.toLowerCase(), Object.keys(COMMANDS), 1)[0];
}

/** True when this module is the process entry point (npm bin symlinks included). */
function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  // Where standard error cannot be written either, the exit code still says it.
  process.stderr.on('error', () => {});
  // A consumer can also close a pipe while a receipt is draining.
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    process.exitCode = 2;
  });
  const code = run(process.argv.slice(2));
  if (typeof code === 'number') process.exitCode = code;
  else {
    code.then(
      (value) => {
        process.exitCode ??= value;
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        process.stderr.write(printable(`ak-render: ${message}\n`));
        process.exitCode = 1;
      },
    );
  }
}
