/**
 * A deck to one self-contained HTML file: validate, resolve geometry, project
 * for the audience, render, and lock down with a content policy. Pure and
 * deterministic; the same deck and compiler version produce the same bytes.
 */

import type { Diagnostic } from '../../diagnostics.js';
import { DiagnosticBag } from '../../diagnostics.js';
import { isRenderError, RenderError } from '../../errors.js';
import { stableHash } from '../../hash.js';
import { inlinePlainText } from '../../inline-text.js';
import type { IrDocument } from '../../ir.js';
import type { JsonValue } from '../../json.js';
import { MOTION_EASINGS } from '../../motion/recipes.js';
import { localizeChromeRuntime } from '../../render/chrome-runtime.js';
import { type Chrome, type ChromeKey, chromeFor } from '../../render/chrome-strings.js';
import { escapeAttribute, escapeText, serializeJsonForScript } from '../../render/escape.js';
import { embeddedFamilies, embeddedFontCss } from '../../render/font-faces.js';
import {
  applyMotionPolicy,
  motionDiagnostics,
  motionPolicyOf,
  rootMotionAttribute,
} from '../../render/motion.js';
import type { RenderOptions } from '../../render/render.js';
import { verifyDocument } from '../../render/verify.js';
import { parseEmbeddedAssets } from '../../spec/embedded-assets.js';
import { VERSION } from '../../version.js';
import { audienceDeck } from '../audience.js';
import { brandLogo, brandTheme, logoAlignsRight, logoBox } from '../design/brand.js';
import { type EditableDeckOptions, editableParts } from '../editor/editable-page.js';
import { hostResolvers } from '../editor/host-files.js';
import {
  handPlacedNote,
  likelyCutText,
  type ResolvedDeck,
  resolveDeck,
  resolveDeckTheme,
} from '../geometry.js';
import {
  entranceBuild,
  type SlideTransition,
  slideTimeline,
  slideTransition,
  type Timeline,
} from '../motion/timeline.js';
import { seriesCss } from '../series-colors.js';
import { STAGE } from '../stage.js';
import { fontFromStack } from '../text-metrics.js';
import type { DeckDocument } from '../types.js';
import { type ValidateDeckOptions, validateDeck } from '../validate.js';
import { accentCss, type ShapeText, shapeInkCss } from './accent-css.js';
import { type AudienceSlide, audienceSlides } from './audience.js';
import { renderSlideBlocks, type SlideBlock } from './blocks.js';
import { type ChartIssues, omittedLabelFinding } from './charts.js';
import { slideDiagram } from './diagram-slide.js';
import { proseMeasure, useFaces } from './face-widths.js';
import { columnRules, fitBlock, fitFinding, refusal, refusedTypes } from './fit.js';
import { frameArtRule, isFrameBlock, LEAST_DRAWING, type SmallText, slideFrame } from './frames.js';
import { identified } from './layout.js';
import { MOTION_PLAYER, MOTION_PLAYER_CSS } from './motion-player.js';
import {
  frameRules,
  type ObjectContext,
  objectDomId,
  objectMarkup,
  shapeRules,
  tableRules,
  textRules,
} from './objects.js';
import { fitRows } from './rows.js';
import { DECK_RUNTIME, deckRuntime } from './runtime.js';
import { skinDresses } from './skins.js';
import { deckCss } from './styles.js';
import { LABEL_FLOOR } from './type-floor.js';

export interface CompileDeckOptions
  extends ValidateDeckOptions,
    EditableDeckOptions,
    Pick<RenderOptions, 'modelResolver' | 'pointCloudResolver' | 'localAssetCheck'> {
  /** Write the deck although content will be clipped; the findings become warnings. */
  allowOverflow?: boolean;
  /** How the caller spells `allowOverflow`, to suggest it; unset, none is named. */
  overflowOption?: string;
  /** Also return the stylesheet and each slide's markup, for the editor's canvas. */
  parts?: boolean;
}

export interface DeckParts {
  css: string;
  sprite: string;
  /** Markup of each slide in the file, by slide id. */
  sections: Record<string, string>;
}

export interface CompileDeckResult {
  html: string;
  hash: string;
  bytes: number;
  title: string;
  theme: string;
  /** Slides in the output; hidden ones are not counted. */
  slides: number;
  diagnostics: Diagnostic[];
  parts?: DeckParts;
}

/** Findings that mean the audience will not see all of the content. */
const CLIPPED = new Set([
  'deck/text-overflow',
  'deck/table-overflow',
  'deck/block-overflow',
  'deck/chart-overflow',
]);

const icon = (path: string): string =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const button = (
  name: string,
  label: string,
  inner: string,
  toggle = false,
  attributes = '',
): string =>
  `<button type="button" data-ak-do="${name}" aria-label="${label}" title="${label}"${toggle ? ' aria-pressed="false"' : ''}${attributes}>${inner}</button>`;
/** The presenting bar, its words in the deck's language; the keys stay as typed. */
function controls(chrome: Chrome): string {
  /** A control a phone moves into the "More" panel, where it shows its name. */
  const extra = (
    name: string,
    word: ChromeKey,
    key: string,
    inner: string,
    toggle = false,
  ): string =>
    button(name, `${chrome(word)} (${key})`, inner, toggle, ` data-ak-name="${chrome(word)}"`);
  return [
    `<nav class="ak-bar" aria-label="${chrome('Presentation controls')}" hidden>`,
    button('prev', chrome('Previous (Left arrow)'), icon('M15 5l-7 7 7 7')),
    button('jump', chrome('Jump to a slide'), ''),
    button('next', chrome('Next (Right arrow or Space)'), icon('M9 5l7 7-7 7')),
    '<i></i>',
    button(
      'overview',
      chrome('Overview (O)'),
      icon('M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'),
      true,
    ),
    // Ahead of the controls it opens, so Tab goes from it into them.
    button(
      'more',
      chrome('More controls'),
      icon('M5 12h.01M12 12h.01M19 12h.01'),
      false,
      ' aria-expanded="false" aria-controls="ak-more-controls"',
    ),
    '<span class="ak-extra" id="ak-more-controls" role="group" aria-label="' +
      chrome('More controls') +
      '">',
    extra('autoplay', 'Autoplay', 'A', icon('M7 5l12 7-12 7z'), true),
    extra(
      'loop',
      'Loop',
      'L',
      icon('M17 3l3 3-3 3M4 11V9a3 3 0 013-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 01-3 3H4'),
      true,
    ),
    extra('blackout', 'Black screen', 'B', icon('M3 5h18v12H3zM8 21h8M4 6l16 10'), true),
    extra(
      'theme',
      'Light or dark',
      'T',
      icon('M12 3a9 9 0 100 18 9 9 0 000-18zM12 3v18M12 8l6-3M12 13l8-4M12 18l7-4'),
    ),
    extra('fullscreen', 'Fullscreen', 'F', icon('M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'), true),
    extra('help', 'Keyboard shortcuts', '?', '<span aria-hidden="true">?</span>'),
    '</span>',
    '</nav>',
  ].join('');
}

/** Key names as a keyboard prints them, then what they do. */
const SHORTCUTS: readonly (readonly [string, ChromeKey])[] = [
  ['Right, Space, Page Down', 'Next step or slide'],
  ['Left, Shift+Space, Page Up', 'Back'],
  ['Home, End', 'First or last slide'],
  ['A number, then Enter', 'Jump to that slide'],
  ['O', 'Overview'],
  ['B or .', 'Black screen'],
  ['A, L', 'Autoplay, loop'],
  ['F', 'Fullscreen'],
  ['T', 'Light or dark'],
  ['Esc', 'Close'],
];

function overlays(chrome: Chrome): string {
  // Key names that are words are translated; the rest print as the keys do.
  const keys = SHORTCUTS.map(
    ([key, does]) => `<dt>${chrome(key as ChromeKey)}</dt><dd>${chrome(does)}</dd>`,
  ).join('');
  return [
    '<progress class="ak-progress" max="1" value="0" aria-hidden="true" hidden></progress>',
    `<button type="button" class="ak-veil" aria-label="${chrome('Screen is black. Press any key to return')}" hidden></button>`,
    `<div class="ak-panel" data-ak-panel="jump" hidden><div class="ak-card" role="dialog" aria-modal="true" aria-labelledby="ak-jump-title"><h2 id="ak-jump-title">${chrome('Jump to slide')}</h2><form><input type="number" min="1" inputmode="numeric" aria-label="${chrome('Slide number')}"><button type="submit">${chrome('Go')}</button></form></div></div>`,
    `<div class="ak-panel" data-ak-panel="help" hidden><div class="ak-card" role="dialog" aria-modal="true" aria-labelledby="ak-help-title"><h2 id="ak-help-title">${chrome('Keyboard shortcuts')}</h2><dl>${keys}</dl><button type="button" data-ak-do="help">${chrome('Close')}</button></div></div>`,
    `<div class="ak-toast" role="status" hidden><span></span><button type="button">${chrome('Dismiss')}</button></div>`,
    '<div class="ak-sr" data-ak-status role="status" aria-live="polite"></div>',
  ].join('');
}

function plain(value: unknown): string {
  return (inlinePlainText(value as JsonValue) ?? '').replace(/\s+/gu, ' ').trim();
}

/** The words a slide is known by: its title, else its first text. */
function slideName(slide: AudienceSlide): string {
  const texts = slide.objects.filter((o) => o.text !== undefined);
  const named =
    texts.find((o) => o.slot === 'title') ?? texts.find((o) => o.slot === 'quote') ?? texts[0];
  return plain(named?.text?.paragraphs[0]?.text).slice(0, 80);
}

function decor(
  slide: AudienceSlide,
  number: number,
  section: number,
  deckTitle: string,
  ring: boolean,
): string {
  const parts: string[] = [];
  const two = (n: number): string => String(n).padStart(2, '0');
  const bare = ['cover', 'section', 'quote', 'closing', 'blank'].includes(slide.layout);
  if (ring && (slide.layout === 'cover' || slide.layout === 'closing'))
    parts.push('<span class="ak-orb"></span>');
  if (['cover', 'section', 'closing', 'image-story'].includes(slide.layout))
    parts.push('<span class="ak-rule"></span>');
  else if (!bare) parts.push('<span class="ak-rule"></span>');
  if (slide.layout === 'section') parts.push(`<span class="ak-section-no">${two(section)}</span>`);
  if (slide.layout === 'quote') parts.push('<span class="ak-mark">\u201c</span>');
  if (slide.layout === 'comparison') parts.push('<span class="ak-divider"></span>');
  if (!bare && slide.layout !== 'image-story') {
    parts.push(
      `<span class="ak-foot">${escapeText(deckTitle)}</span><span class="ak-page-no">${two(number)}</span>`,
    );
  }
  return `<div class="ak-decor" aria-hidden="true">${parts.join('')}</div>`;
}

/** What `strict` refuses although it may fit: cut with the fonts of common systems. */
const LIKELY_CUT = new Set(['deck/text-likely-cut', 'deck/block-likely-cut']);

/** Drawn text under the slide's label size; `strict` refuses it too. */
const SMALL_TEXT = 'deck/frame-text-small';

function smallFrameText({ text, size, atLeast, needs }: SmallText): string {
  const fix =
    needs.w <= STAGE.width && needs.h <= STAGE.height
      ? `give the object a box of about ${needs.w} by ${needs.h} units, or set text of at least ${atLeast} px in the design`
      : `set text of at least ${atLeast} px in the design; at its present sizes it would need a box of ${needs.w} by ${needs.h} units, larger than the slide`;
  return `the smallest text of the drawing, "${text}", is ${Math.round(size * 10) / 10} units on the slide, under the ${LABEL_FLOOR} that can be read across a room; ${fix}`;
}

/** Cut-off findings before the rest, so that a capped reply still names them. */
export function cutFirst(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const rank = (d: Diagnostic) => {
    const rule = String(d.details?.rule);
    return CLIPPED.has(rule) ? 0 : LIKELY_CUT.has(rule) ? 1 : 2;
  };
  return [...diagnostics].sort((a, b) => rank(a) - rank(b));
}

/** Findings the stage adds to the geometry's own: all with what to do next. */
function advice(resolved: ResolvedDeck): Diagnostic[] {
  const out: Diagnostic[] = resolved.diagnostics.map((d) => {
    const rule = String(d.details?.rule);
    return rule === 'deck/text-overflow' || rule === 'deck/table-overflow'
      ? {
          ...d,
          message: `${d.message}. To split: copy the slide and divide its content between the two`,
        }
      : d;
  });
  return out;
}

/**
 * The timelines and transitions of the slides in the file, or nothing for a deck
 * without motion, which is then written exactly as before.
 */
function deckMotion(deck: DeckDocument, slides: readonly AudienceSlide[], standard = 'ease') {
  const easings = { ...MOTION_EASINGS, standard };
  const cued = new Map<string, number>();
  const moving: Record<string, Timeline & { transition?: SlideTransition }> = {};
  slides.forEach((slide, i) => {
    const authored = deck.slides[slide.source]?.transition;
    const animated = slide.objects.some((o) => (o.source.animation?.length ?? 0) > 0);
    if (!animated && authored === undefined) return;
    const timeline = slideTimeline(slide.objects, easings);
    for (const object of slide.objects) {
      if ((object.source.animation?.length ?? 0) > 0) {
        cued.set(object.id, entranceBuild(timeline, object));
      }
    }
    const transition =
      authored === undefined || i === 0
        ? undefined
        : slideTransition(authored, slides[i - 1]?.objects ?? [], slide.objects, easings);
    if (!animated && transition === undefined) return;
    moving[slide.id] = {
      builds: timeline.builds,
      cues: timeline.cues,
      ...(transition === undefined ? {} : { transition }),
    };
  });
  return Object.keys(moving).length === 0 ? undefined : { slides: moving, cued };
}

/** A block type without a bounded static form is an error on a slide. */
function refuseBlocks(slides: readonly AudienceSlide[], before: readonly Diagnostic[]): void {
  const refused: Diagnostic[] = slides.flatMap((slide) =>
    slide.objects.flatMap((object) =>
      object.source.type === 'block' && !isFrameBlock(object.source.block)
        ? refusedTypes(object.source.block).map((type) => ({
            code: 'SPEC_VALIDATION_ERROR' as const,
            severity: 'error' as const,
            path: `slides[${slide.source}].objects[${object.paint}].block`,
            nodeId: object.id,
            message: refusal(type) ?? type,
            details: { rule: 'deck/block-unsupported', slide: slide.id },
          }))
        : [],
    ),
  );
  const [first] = refused;
  if (first === undefined) return;
  throw new RenderError(first.code, first.message, {
    path: first.path,
    details: { diagnostics: [...before, ...refused] },
  });
}

/** Names a chart had to shorten, and charts with more marks than can be drawn. */
function chartFindings(
  slides: readonly AudienceSlide[],
  issues: ReadonlyMap<string, ChartIssues>,
): Diagnostic[] {
  return slides.flatMap((slide) =>
    slide.objects.flatMap((object) => {
      const found = issues.get(object.id);
      if (found === undefined) return [];
      const at = { path: `slides[${slide.source}].objects[${object.paint}]`, nodeId: object.id };
      const left = omittedLabelFinding(found, { ...at, slide: slide.id });
      const names: Diagnostic[] =
        found.dense || found.truncated
          ? [
              {
                code: 'SPEC_BOUNDS_ERROR',
                severity: found.dense ? 'error' : 'warning',
                ...at,
                message: found.dense
                  ? 'the chart has more categories than can be named at a readable size; split it over two slides or group them'
                  : 'some chart names are shortened on the slide; the full names stay in its data table. Shorten them or enlarge the chart',
                details: {
                  rule: found.dense ? 'deck/chart-overflow' : 'deck/chart-label-truncated',
                  slide: slide.id,
                },
              },
            ]
          : [];
      return left === undefined ? names : [...names, left];
    }),
  );
}

/**
 * `#<slide id>` leads to that slide's section, as it does in PowerPoint. A link
 * to a slide that is not in the file, or to nothing, keeps its words and loses
 * its address, which would otherwise name the hidden slide.
 */
function resolveLinks(
  body: readonly string[],
  slides: readonly AudienceSlide[],
): { body: string[]; findings: Diagnostic[] } {
  const shown = new Set(slides.map((slide) => slide.id));
  /* Anchors a widget or a section defines for itself are followed as written. */
  const anchors = new Set(
    body.flatMap((section) => [...section.matchAll(/\sid="([^"]*)"/gu)].map((m) => m[1] ?? '')),
  );
  const findings: Diagnostic[] = [];
  const kept = body.map((section, i) =>
    section.replace(
      /(<a\b[^>]*?\shref=")#([^"]*)("[^>]*>)([\s\S]*?)<\/a>/gu,
      (all, open: string, target: string, close: string, words: string) => {
        if (shown.has(target)) return `${open}#s-${target}${close}${words}</a>`;
        if (anchors.has(target)) return all;
        findings.push({
          code: 'SPEC_VALIDATION_ERROR',
          severity: 'warning',
          path: `slides[${slides[i]?.source ?? i}]`,
          message:
            'a link points to a slide that is hidden or does not exist; its text is kept without the link',
          details: { rule: 'deck/dead-link', slide: slides[i]?.id ?? '' },
        });
        return words;
      },
    ),
  );
  return { body: kept, findings };
}

/** The deck with its hidden slides shown, as the editor draws it. */
export function everySlide(deck: DeckDocument): DeckDocument {
  return { ...deck, slides: deck.slides.map(({ hidden: _hidden, ...slide }) => slide) };
}

/**
 * The editor draws every slide from the file alone, without the files beside
 * the source. A deck it could not draw that way is refused when it is built,
 * not found out when it is opened.
 */
function assertRebuildable(deck: DeckDocument, files: CompileDeckOptions['hostFiles']): void {
  try {
    compileDeck(everySlide(deck), {
      allowOverflow: true,
      parts: true,
      ...(files === undefined ? {} : hostResolvers(files)),
    });
  } catch (error) {
    if (!isRenderError(error)) throw error;
    throw new RenderError(
      error.code,
      `an editable deck must rebuild every slide from the file alone, and cannot here: ${error.message}`,
      {
        ...(error.path === undefined ? {} : { path: error.path }),
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    );
  }
}

export function compileDeck(input: unknown, options: CompileDeckOptions = {}): CompileDeckResult {
  // Strictness is applied to the finished verdicts below, not to the geometry's.
  const validated = validateDeck(input, { ...options, strict: false });
  const deck = validated.deck;
  if (deck === undefined) {
    const first = validated.diagnostics.find((d) => d.severity === 'error');
    throw new RenderError(
      first?.code ?? 'SPEC_VALIDATION_ERROR',
      first?.message ?? 'invalid deck',
      {
        path: first?.path ?? '$',
        details: { diagnostics: validated.diagnostics },
      },
    );
  }
  if (options.editable === true) assertRebuildable(deck, options.hostFiles);
  const resolved = resolveDeck(deck);
  const theme = resolveDeckTheme(deck, new DiagnosticBag());
  useFaces(
    {
      heading: theme.light['font-heading'] ?? '',
      body: theme.light['font-body'] ?? '',
      mono: theme.light['font-mono'] ?? '',
    },
    theme.light.measure,
    theme.light['font-scale'],
  );
  const slides = audienceSlides(resolved);
  if (slides.length === 0) {
    throw new RenderError('SPEC_VALIDATION_ERROR', 'every slide is hidden; unhide at least one', {
      path: 'slides',
    });
  }

  const widgets: SlideBlock[] = slides.flatMap((slide) =>
    slide.objects.flatMap((object) =>
      object.source.type === 'block' && !isFrameBlock(object.source.block)
        ? [
            {
              id: object.id,
              path: `slides[${slide.source}].objects[${object.paint}]`,
              // Nested blocks are named so that the stage can lay each one out.
              block: identified(object.source.block, objectDomId(object.id)),
            },
          ]
        : [],
    ),
  );
  refuseBlocks(slides, validated.diagnostics);
  // Bytes come from the audience copy only, never from the source deck's assets.
  const shared = audienceDeck(deck);
  // A widget is compiled as part of a finished page: `editable` and the editor
  // bundles must never reach it.
  const { localAssetCheck } = options;
  const { modelResolver, pointCloudResolver } =
    options.hostFiles === undefined ? options : { ...options, ...hostResolvers(options.hostFiles) };
  // Widgets take the brand's colours and faces, as the slides do.
  const themedDeck =
    deck.brand === undefined ? shared : { ...shared, theme: brandTheme(deck) as never };
  const rendered = renderSlideBlocks(themedDeck, widgets, {
    ...(modelResolver === undefined ? {} : { modelResolver }),
    ...(pointCloudResolver === undefined ? {} : { pointCloudResolver }),
    ...(localAssetCheck === undefined ? {} : { localAssetCheck }),
  });
  const chrome = chromeFor(deck.meta.lang);
  const context: ObjectContext = {
    chrome,
    assets: parseEmbeddedAssets(shared.assets).assets,
    widgets: new Map(
      [...rendered.markup].map(([id, html]) => [
        id,
        // A slide shows its disclosures open and has no handler for a copy button.
        slideDiagram(html, chrome)
          .replace(/<details(?![^>]*\sopen)/gu, '<details open')
          // Every button of this class is a Copy button, in whatever language.
          .replace(/<button type="button" class="ak-code-copy"[^>]*>[^<]*<\/button>/gu, ''),
      ]),
    ),
    heading: resolved.theme.heading,
  };

  /* Design frames are drawn from their pinned copies, not by the page compiler. */
  const faces = new Map<string, string>();
  const framed: string[] = [];
  const frameFindings: Diagnostic[] = [];
  slides.forEach((slide, i) => {
    for (const object of slide.objects) {
      if (object.source.type !== 'block' || !isFrameBlock(object.source.block)) continue;
      const ids = `ak-cv-${i + 1}-${object.paint + 1}-`;
      const drawn = slideFrame(object.source.block, shared.assets, object.frame, ids, faces);
      context.widgets = new Map(context.widgets).set(object.id, drawn.markup);
      framed.push(frameArtRule(`#${objectDomId(object.id)}`, drawn, object.frame));
      if (drawn.joinedWidth) {
        frameFindings.push({
          code: 'SPEC_BOUNDS_ERROR',
          severity: 'warning',
          path: `slides[${slide.source}].objects[${object.paint}].block`,
          nodeId: object.id,
          message: drawn.joinedWidth,
          details: { rule: 'joined-width-estimated', slide: slide.id },
        });
      }
      /* A short drawing needs no more than its own height at the box's width. */
      const needed = Math.min(LEAST_DRAWING, object.frame.w / drawn.ratio);
      if (drawn.below === 0 || object.frame.h - drawn.below >= needed - 0.5) {
        if (drawn.small === undefined) continue;
        frameFindings.push({
          code: 'SPEC_BOUNDS_ERROR',
          severity: 'warning',
          path: `slides[${slide.source}].objects[${object.paint}].block`,
          nodeId: object.id,
          message: smallFrameText(drawn.small),
          details: { rule: 'deck/frame-text-small', slide: slide.id },
        });
        continue;
      }
      frameFindings.push({
        code: 'SPEC_BOUNDS_ERROR',
        severity: 'error',
        path: `slides[${slide.source}].objects[${object.paint}].block`,
        nodeId: object.id,
        message: `the caption and links under the drawing need ${drawn.below} of ${Math.round(object.frame.h)} units of height and leave it too little room; enlarge the object, shorten the caption or remove links from the design`,
        details: { rule: 'deck/block-overflow', slide: slide.id },
      });
    }
  });

  const chartIssues = new Map<string, ChartIssues>();
  context.chartIssues = chartIssues;
  const geometry: string[] = [];
  const named = new Map(widgets.map((widget) => [widget.id, widget.block]));
  const overflow: Diagnostic[] = [...frameFindings];
  geometry.push(...framed);
  for (const slide of slides) {
    for (const object of slide.objects) {
      if (object.source.type !== 'block' || isFrameBlock(object.source.block)) continue;
      const markup = context.widgets.get(object.id) ?? '';
      const block = named.get(object.id) ?? object.source.block;
      const fit = fitBlock(block, markup, object.frame);
      const id = `#${objectDomId(object.id)}`;
      geometry.push(`${id} .ak-widget{zoom:${fit.zoom}}`);
      for (const [selector, declaration] of columnRules(block, object.frame.w, fit)) {
        geometry.push(`${id} ${selector}{${declaration}}`);
      }
      const finding = fitFinding(String(object.source.block.type), object.frame, fit);
      if (finding === undefined) continue;
      overflow.push({
        code: 'SPEC_BOUNDS_ERROR',
        severity: finding.severity,
        path: `slides[${slide.source}].objects[${object.paint}].block`,
        nodeId: object.id,
        message: finding.message,
        details: { rule: finding.rule, slide: slide.id },
      });
    }
  }
  const ink: string[] = [];
  const headingFont = fontFromStack(theme.light['font-heading'] ?? '');
  /** Objects whose layout measure replaces the geometry's word on fitting. */
  const judged = new Set<string>();
  /* What the layout draws around text is measured before anything is written. */
  const fitted = slides.map((slide) =>
    slide.objects.map((object) => {
      const fit = fitRows(slide.layout, object, headingFont);
      if (fit.overflow !== undefined) {
        const what = object.table === undefined ? 'text' : 'table';
        overflow.push({
          code: 'SPEC_BOUNDS_ERROR',
          severity: 'error',
          path: `slides[${slide.source}].objects[${object.paint}]`,
          nodeId: object.id,
          message: `the ${what} does not fit the "${slide.layout}" layout at the smallest readable size: it needs ${fit.overflow.needed} of ${Math.round(object.frame.h)} units of height. To split: copy the slide and divide it between the two, or shorten the text${handPlacedNote(object.id, object.source)}`,
          details: { rule: fit.overflow.rule, slide: slide.id },
        });
      }
      if (fit.judged === true) judged.add(object.id);
      if (fit.likely !== undefined) {
        const what = object.table === undefined ? 'text' : 'table';
        overflow.push({
          code: 'SPEC_BOUNDS_ERROR',
          severity: 'warning',
          path: `slides[${slide.source}].objects[${object.paint}]`,
          nodeId: object.id,
          message: `${likelyCutText(what, fit.likely, object.frame.h)}${handPlacedNote(object.id, object.source)}`,
          details: { rule: 'deck/text-likely-cut', slide: slide.id },
        });
      } else if (fit.tight !== undefined) {
        overflow.push({
          code: 'SPEC_BOUNDS_ERROR',
          severity: 'warning',
          path: `slides[${slide.source}].objects[${object.paint}]`,
          nodeId: object.id,
          message: `the text may need ${fit.tight} of ${Math.round(object.frame.h)} units of height at the smallest readable size; look at the slide, and shorten it or split the slide if a line is cut`,
          details: { rule: 'deck/text-tight', slide: slide.id },
        });
      }
      return { ...fit.object, paint: object.paint };
    }),
  );
  const logo = brandLogo(deck);
  if (logo !== undefined) {
    for (const slide of slides) {
      const box = logoBox(slide.layout);
      if (box === undefined) continue;
      // Over every object, as the PowerPoint file stacks it.
      const above = slide.objects.length + 1;
      geometry.push(
        `#s-${slide.id} .ak-brand-logo{z-index:${above};pointer-events:none;position:absolute;left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;object-fit:contain;object-position:${logoAlignsRight(box) ? 'right' : 'left'} center}`,
      );
    }
    // A phone reflows each slide into a column and drops the decoration.
    ink.push('@media screen and (max-width:600px){.ak-brand-logo{display:none}}');
  }
  /* Motion is for the player only: the editor's canvas draws the still slide. */
  const played =
    options.editable === true || options.parts === true
      ? undefined
      : deckMotion(deck, slides, theme.light['motion-easing']);
  if (played !== undefined) context.cued = played.cued;
  let section = 0;
  const shapes: (ShapeText & { path: string; slideId: string; nodeId: string })[] = [];
  const body = slides.map((slide, i) => {
    if (slide.layout === 'section') section += 1;
    const objects = fitted[i] ?? [];
    for (const object of objects) {
      geometry.push(frameRules(object));
      // Print resets a turn that motion changed to the angle of the frame.
      if (played !== undefined && object.frame.rotation !== 0) {
        geometry.push(`#${objectDomId(object.id)}{--ak-turn:${object.frame.rotation}deg}`);
      }
      ink.push(textRules(object), shapeRules(object), tableRules(object));
      const shape = object.source;
      if (shape.type === 'shape') {
        const linear = shape.shape === 'line' || shape.shape === 'arrow';
        shapes.push({
          id: objectDomId(object.id),
          slide: slide.background,
          fill: linear ? 'none' : (shape.fill ?? 'accent'),
          words: object.text !== undefined,
          wanted: object.text?.color ?? 'text',
          chosen: shape.color !== undefined,
          detail:
            (slide.layout === 'process' && object.slot === 'steps') ||
            (slide.layout === 'roadmap' && object.slot === 'phases'),
          path: `slides[${slide.source}].objects[${object.paint}]`,
          slideId: slide.id,
          nodeId: object.id,
        });
      }
    }
    const name = slideName(slide);
    const position = chrome('Slide {number} of {total}', { number: i + 1, total: slides.length });
    const label = `${position}${name === '' ? '' : `: ${name}`}`;
    const steps = played?.slides[slide.id]?.builds ?? slide.stepCount;
    return [
      `<section class="ak-slide ak-l-${slide.layout}" id="s-${slide.id}" data-ak-slide="${slide.id}" data-ak-step="${steps}" aria-roledescription="${chrome('slide')}" aria-label="${escapeAttribute(label)}" data-steps="${steps}">`,
      `<div class="ak-frame ak-bg-${slide.background}"><div class="ak-stage">`,
      decor(
        slide,
        i + 1,
        section,
        deck.meta.title,
        !skinDresses(theme.recipes.skin, slide.background),
      ),
      ...objects.map((object) => objectMarkup(object, context)),
      logo === undefined || logoBox(slide.layout) === undefined
        ? ''
        : `<img class="ak-brand-logo" src="${logo.uri}" alt="">`,
      `</div></div><button type="button" class="ak-pick" aria-label="${escapeAttribute(chrome('Go to {label}', { label }))}"></button></section>`,
    ].join('');
  });

  overflow.push(...chartFindings(slides, chartIssues));
  const shapeInks = shapeInkCss(theme, shapes);
  for (const shape of shapes) {
    if (!shapeInks.faint.has(shape.id)) continue;
    overflow.push({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: shape.path,
      nodeId: shape.nodeId,
      message: `the label of "${shape.nodeId}" is under 4.5:1 against what it sits on; change its color or fill, or remove color`,
      details: { rule: 'ui/text-contrast', slide: shape.slideId },
    });
  }
  const linked = resolveLinks(body, slides);
  overflow.push(...linked.findings);
  const markup = `<h1 class="ak-sr">${escapeText(deck.meta.title)}</h1>${linked.body.join('\n')}`;
  const policy = motionPolicyOf(theme.motionPolicy);
  const sheet = applyMotionPolicy(
    deckCss(
      geometry.join(''),
      ink.filter((rule) => rule !== '').join(''),
      seriesCss(
        theme,
        slides.map((slide) => slide.background),
      ) +
        accentCss(
          theme,
          slides.map((slide) => slide.background),
        ) +
        shapeInks.css +
        `\n.ak-obj-block{--ak-measure:${proseMeasure()}}`,
      framed.length > 0,
      theme.recipes.skin,
    ) + (played === undefined ? '' : `\n${MOTION_PLAYER_CSS}`),
    policy,
  );
  const unguarded = motionDiagnostics(sheet);
  if (unguarded.length > 0) {
    throw new RenderError(
      'INTERNAL_ERROR',
      `deck stylesheet breaks the motion policy: ${unguarded[0]}`,
      { path: '$' },
    );
  }
  const themed = new Set(embeddedFamilies(theme).map((font) => font.family));
  const editor = options.editable === true ? editableParts(deck, options) : undefined;
  const player = localizeChromeRuntime(
    played === undefined
      ? DECK_RUNTIME
      : deckRuntime(
          MOTION_PLAYER.replace(
            '(AK_MOTION)',
            () => `(${serializeJsonForScript(played.slides as unknown as JsonValue)})`,
          ),
        ),
    deck.meta.lang,
  );
  const script = editor?.runtime ?? player;
  const css = [
    embeddedFontCss(theme, markup),
    ...[...faces.keys()]
      .filter((family) => !themed.has(family))
      .sort()
      .map((family) => faces.get(family) as string),
    rendered.css === '' ? theme.css : rendered.css,
    sheet,
    editor?.css ?? '',
  ]
    .filter((part) => part !== '')
    .join('\n');
  const styleNonce = `ak${stableHash(css).slice(0, 16)}`;
  const scriptNonce = `ak${stableHash(script).slice(0, 16)}`;
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "connect-src 'none'",
    css.includes('@font-face') ? 'font-src data:' : "font-src 'none'",
    'img-src data:',
    'media-src data:',
    `style-src 'nonce-${styleNonce}'`,
    `script-src 'nonce-${scriptNonce}'`,
  ].join('; ');
  const motion = rootMotionAttribute(policy);
  const description = deck.meta.description;
  const html = [
    '<!DOCTYPE html>',
    `<html lang="${escapeAttribute(deck.meta.lang ?? 'en')}" data-deck-id="${stableHash(markup).slice(0, 16)}"${motion === undefined ? '' : ` data-motion="${motion}"`}>`,
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="color-scheme" content="light dark" />',
    `<meta name="generator" content="@bestagentkits/render ${escapeAttribute(VERSION)}" />`,
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}" />`,
    `<title>${escapeText(deck.meta.title)}</title>`,
    ...(description === undefined
      ? []
      : [`<meta name="description" content="${escapeAttribute(description)}" />`]),
    `<meta property="og:title" content="${escapeAttribute(deck.meta.title)}" />`,
    `<style nonce="${styleNonce}">${css}</style>`,
    '</head>',
    '<body>',
    `<main class="ak-doc">${markup}</main>`,
    rendered.sprite,
    ...(editor === undefined ? [controls(chrome), overlays(chrome)] : [editor.data]),
    `<script nonce="${scriptNonce}">${script}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');

  const diagnostics = [
    // Validation already lists the layout findings; keep its other ones once.
    ...validated.diagnostics.filter(
      (d) => !resolved.diagnostics.some((r) => r.message === d.message),
    ),
    ...advice(resolved).filter(
      (d) =>
        !judged.has(d.nodeId ?? '') ||
        (d.details?.rule !== 'deck/text-tight' && d.details?.rule !== 'deck/text-likely-cut'),
    ),
    ...overflow,
    ...rendered.diagnostics,
  ].map((d): Diagnostic => {
    const rule = String(d.details?.rule);
    if (options.strict === true && (LIKELY_CUT.has(rule) || rule === SMALL_TEXT))
      return { ...d, severity: 'error' };
    if (!CLIPPED.has(rule)) return d;
    return { ...d, severity: options.allowOverflow === true ? 'warning' : 'error' };
  });
  const clipped = diagnostics.filter(
    (d) => d.severity === 'error' && CLIPPED.has(String(d.details?.rule)),
  );
  const likely = diagnostics.filter(
    (d) => d.severity === 'error' && LIKELY_CUT.has(String(d.details?.rule)),
  );
  if (likely.length > 0 && clipped.length === 0) {
    throw new RenderError(
      'SPEC_BOUNDS_ERROR',
      `${likely.length} object(s) would likely be cut off with the fonts of common systems; fix them or drop --strict`,
      { path: likely[0]?.path ?? '$', details: { diagnostics } },
    );
  }
  const unread = diagnostics.filter(
    (d) => d.severity === 'error' && d.details?.rule === SMALL_TEXT,
  );
  if (unread.length > 0 && clipped.length === 0) {
    throw new RenderError(
      'SPEC_BOUNDS_ERROR',
      `${unread.length} drawing(s) have text too small to read on the slide; fix them or drop --strict`,
      { path: unread[0]?.path ?? '$', details: { diagnostics } },
    );
  }
  if (clipped.length > 0) {
    throw new RenderError(
      'SPEC_BOUNDS_ERROR',
      `${clipped.length} object(s) would be clipped on the slide; fix them${options.overflowOption === undefined ? '' : ` or pass ${options.overflowOption}`}`,
      { path: clipped[0]?.path ?? '$', details: { diagnostics } },
    );
  }

  // The verifier reads an audience file; an editable one carries its source.
  const [broken] =
    editor !== undefined
      ? []
      : verifyDocument({
          html,
          ir: { policy: { network: 'deny' } as IrDocument['policy'] },
          csp,
          styleNonce,
          scriptNonce,
          features: new Set(),
          css,
          js: player,
          deck: true,
        });
  if (broken !== undefined) {
    throw new RenderError(broken.code, `emitted deck failed verification: ${broken.message}`, {
      path: '$',
    });
  }

  return {
    html,
    hash: stableHash(html),
    bytes: new TextEncoder().encode(html).byteLength,
    title: deck.meta.title,
    theme: theme.name,
    slides: slides.length,
    diagnostics,
    ...(options.parts === true
      ? {
          parts: {
            css,
            sprite: rendered.sprite,
            sections: Object.fromEntries(
              slides.map((slide, i) => [slide.id, linked.body[i] as string]),
            ),
          },
        }
      : {}),
  };
}
