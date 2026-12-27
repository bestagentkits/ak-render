/**
 * Native PowerPoint export of a deck. It consumes the resolved geometry and
 * never lays out on its own. One way: Office edits are not read back.
 */

import { type Diagnostic, DiagnosticBag } from '../../diagnostics.js';
import { inlinePlainText, isInlineSpans } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import { parseEmbeddedAssets } from '../../spec/embedded-assets.js';
import { parseSpec } from '../../spec/parse.js';
import { audienceDeck } from '../audience.js';
import { brandLogo, brandTheme, logoBox } from '../design/brand.js';
import {
  type ResolvedDeck,
  type ResolvedObject,
  type ResolvedSlide,
  resolveDeck,
  resolveDeckTheme,
} from '../geometry.js';
import { withDeckIds } from '../identity.js';
import { type Box, rotatedBounds } from '../stage.js';
import { fontFromStack } from '../text-metrics.js';
import type { DeckDocument, Slide } from '../types.js';
import { validateDeck } from '../validate.js';
import { GROUP, notesSlideXml } from './boilerplate.js';
import { slideColors } from './color.js';
import { decorationXml } from './decoration.js';
import { CLIPPING, type Clipped, clippedDiagnostic, fitSlide } from './fit.js';
import { type Build, degrade, objectXml, relate, type SlideBuild } from './objects.js';
import { buildPackage, type SlidePart } from './package.js';
import { type PptxReport, type ReportNote, type SlideReport, summarize } from './report.js';
import type { Link } from './text.js';
import { HEADER, PML } from './xml.js';

export interface PptxOptions {
  /** Fail on any loss, however small. */
  strict?: boolean;
  /** Carry hidden slides, still hidden. Their content is private by default. */
  includeHidden?: boolean;
  /** Write the author name into the file properties. */
  includeAuthor?: boolean;
  /** Carry speaker notes. They are private and left out by default. */
  notes?: boolean;
  /** Replace or alter what cannot be carried instead of failing. */
  allowFallback?: boolean;
  /** Write although content will be clipped; the losses are reported as major. */
  allowOverflow?: boolean;
  scheme?: 'light' | 'dark';
  /** A theme preset that replaces the deck's own. */
  theme?: string;
}

export interface PptxResult {
  ok: boolean;
  /** Present when `ok`. */
  bytes?: Uint8Array;
  /** Present when the deck is valid. */
  report?: PptxReport;
  diagnostics: Diagnostic[];
}

/** Faces that come with PowerPoint; any other may be substituted. */
const OFFICE_FONTS = new Set([
  'Aptos',
  'Arial',
  'Calibri',
  'Cambria',
  'Consolas',
  'Courier New',
  'Georgia',
  'Segoe UI',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana',
]);

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export const VERIFICATION = 'Not verified in PowerPoint or Keynote.';

/** Office applications refuse or cut longer link targets. */
const MAX_LINK = 2000;

/** The only link targets written to the file; anything else stays plain text. */
export function externalTarget(href: string): string | undefined {
  if (!/^(?:https?:|mailto:)/iu.test(href) || !URL.canParse(href)) return undefined;
  // Parsing leaves spaces and the like in mail addresses; a target is a URI.
  const target = new URL(href).href.replace(
    /%(?![0-9a-f]{2})|[^\w\-.~:/?#[\]@!$&'()*+,;=%]/giu,
    (character) => encodeURIComponent(character),
  );
  return target.length > MAX_LINK ? undefined : target;
}

/**
 * Screen readers follow the shape tree, which is also the paint order. Use the
 * reading order when that changes no overlap, else keep the paint order.
 */
function treeOrder(slide: ResolvedSlide): { objects: ResolvedObject[]; kept: boolean } {
  const visible = slide.objects.filter((o) => !o.hidden);
  const at = (o: ResolvedObject) => slide.readingOrder.indexOf(o.id);
  const reading = [...visible].sort((a, b) => at(a) - at(b));
  const safe = visible.every((below, i) =>
    visible
      .slice(i + 1)
      .every(
        (above) =>
          reading.indexOf(below) < reading.indexOf(above) ||
          !overlaps(rotatedBounds(below.frame), rotatedBounds(above.frame)),
      ),
  );
  return safe ? { objects: reading, kept: true } : { objects: visible, kept: false };
}

/** Link targets of an object's rich text. */
function hrefs(object: ResolvedObject): string[] {
  return (object.text?.paragraphs ?? []).flatMap((p) =>
    isInlineSpans(p.text) ? p.text.flatMap((s) => (s.href === undefined ? [] : [s.href])) : [],
  );
}

function linker(
  slide: SlideBuild,
  slideIds: readonly string[],
): (href: string) => Link | undefined {
  return (href) => {
    if (href.startsWith('#')) {
      const at = slideIds.indexOf(href.slice(1));
      if (at < 0) return undefined;
      return { rId: relate(slide, 'slide', `slide${at + 1}.xml`), jump: true };
    }
    const target = externalTarget(href);
    if (target === undefined) return undefined;
    return { rId: relate(slide, 'hyperlink', target, true), jump: false };
  };
}

/** What of the authored deck goes into the file. */
interface Selection {
  /** The audience copy; the only source of content and assets. */
  audience: DeckDocument;
  /** The authored slides that are exported, in order. */
  slides: Slide[];
  /** The authored position of each exported slide. */
  authored: number[];
  omittedSlides: number;
  /** Authored diagnostic paths and ids that must not be named in the output. */
  private: { paths: string[]; ids: Set<string> };
}

/**
 * Everything written comes from the audience copy, so private content and the
 * assets only it uses cannot reach any part. Notes and hidden slides are added
 * back only when asked for.
 */
function select(deck: DeckDocument, includeHidden: boolean): Selection {
  const full = withDeckIds(deck);
  const omitted = { paths: [] as string[], ids: new Set<string>() };
  let omittedSlides = 0;
  full.slides.forEach((slide, i) => {
    const gone = !includeHidden && slide.hidden === true;
    if (gone) {
      omittedSlides += 1;
      omitted.paths.push(`slides[${i}]`);
      omitted.ids.add(slide.id as string);
    }
    (slide.objects ?? []).forEach((object, j) => {
      if (!gone && object.hidden !== true) return;
      omitted.paths.push(`slides[${i}].objects[${j}]`);
      omitted.ids.add(object.id as string);
    });
  });
  const slides = full.slides.filter((s) => includeHidden || s.hidden !== true);
  const authored = slides.map((s) => full.slides.indexOf(s));
  const shown = slides.map(({ hidden: _hidden, ...slide }) => slide);
  const audience = audienceDeck({ ...full, slides: shown });
  for (const id of Object.keys(full.assets ?? {})) {
    if (Object.hasOwn(audience.assets ?? {}, id)) continue;
    omitted.paths.push(`assets.${id}`);
    omitted.ids.add(id);
  }
  return { audience, slides, authored, omittedSlides, private: omitted };
}

/** Findings about omitted content would name it, so they are left out. */
function publicDiagnostics(found: Diagnostic[], selection: Selection): Diagnostic[] {
  const { paths, ids } = selection.private;
  const within = (path: string) =>
    paths.some((p) => path === p || path.startsWith(`${p}.`) || path.startsWith(`${p}[`));
  return found.filter(
    (d) =>
      !within(d.path ?? '') &&
      ![...ids].some(
        (id) => d.message.includes(`"${id}"`) || Object.values(d.details ?? {}).includes(id),
      ),
  );
}

function deckNotes(
  /** Per exported slide, the decoration that was not drawn. */
  undrawn: readonly (readonly string[])[],
  resolved: ResolvedDeck,
  selection: Selection,
  mono: string,
  usesMono: boolean,
  includeNotes: boolean,
  includeAuthor: boolean,
  chartNotices: readonly string[],
): ReportNote[] {
  const notes: ReportNote[] = [];
  const note = (code: string, message: string, loss: ReportNote['loss'] = 'none') =>
    notes.push({ code, message, loss });
  const { heading, body } = resolved.theme;
  const families = new Set([heading.family, body.family, ...(usesMono ? [mono] : [])]);
  for (const family of families) {
    if (OFFICE_FONTS.has(family)) continue;
    note(
      'font-substitution',
      `"${family}" is not embedded; a computer without it substitutes another face and line breaks may differ. Install it before presenting.`,
    );
  }
  const { slides, omittedSlides } = selection;
  const missing = new Map<string, number[]>();
  undrawn.forEach((kinds, i) => {
    for (const kind of kinds) missing.set(kind, [...(missing.get(kind) ?? []), i + 1]);
  });
  if (missing.size > 0) {
    const list = [...missing].map(([kind, at]) => `${kind} (slide ${at.join(', ')})`);
    note(
      'layout-decoration',
      `theme decoration of the web deck with no native form here was left out: ${list.join('; ')}`,
    );
  }
  for (const message of chartNotices) note('chart-labels-omitted', message);
  // The deck was resolved from the audience copy; name slides as authored.
  const authoredPath = (path = '') =>
    path.replace(/^slides\[(\d+)\]/u, (found, at) =>
      selection.authored[Number(at)] === undefined
        ? found
        : `slides[${selection.authored[Number(at)]}]`,
    );
  for (const d of resolved.diagnostics) {
    const rule = String(d.details?.rule);
    if (rule === 'deck/missing-glyph')
      note('missing-glyph', `${authoredPath(d.path)}: ${d.message}`, 'minor');
    if (rule === 'deck/font-not-measured')
      note('font-not-measured', `${authoredPath(d.path)}: ${d.message}`);
  }
  const withNotes = slides.filter((s) => s.notes !== undefined).length;
  if (withNotes > 0) {
    note(
      includeNotes ? 'notes-included' : 'notes-stripped',
      includeNotes
        ? `speaker notes of ${withNotes} slide(s) are in the file`
        : `speaker notes of ${withNotes} slide(s) were left out`,
    );
  }
  const hidden = slides.flatMap((s, i) => (s.hidden === true ? [i + 1] : []));
  if (hidden.length > 0) {
    note(
      'hidden-slides-included',
      `slide(s) ${hidden.join(', ')} are hidden in the show but their content is in the file`,
    );
  }
  if (omittedSlides > 0) {
    note('hidden-slides-omitted', `${omittedSlides} hidden slide(s) were left out`);
  }
  const omitted = slides.flatMap((s) => (s.objects ?? []).filter((o) => o.hidden === true)).length;
  if (omitted > 0) note('hidden-objects-omitted', `${omitted} hidden object(s) were left out`);
  if (selection.audience.meta.author !== undefined && !includeAuthor) {
    note('author-omitted', 'the author name was left out of the file properties');
  }
  const moved = slides.flatMap((s) =>
    s.transition === undefined || s.transition.kind === 'none'
      ? []
      : [`"${s.id}" (${s.transition.kind})`],
  );
  if (moved.length > 0)
    note('transitions', `slide transitions are not exported: ${moved.join(', ')}`);
  if (slides.some((s) => s.duration !== undefined)) {
    note('timing-dropped', 'speaking-time targets have no PowerPoint form', 'minor');
  }
  return notes;
}

function buildSlide(
  build: Build,
  slide: ResolvedSlide,
  authored: Slide,
  index: number,
  slideIds: readonly string[],
  base: Omit<SlideBuild['context'], 'link'>,
  includeNotes: boolean,
  /** Where the slide is in the authored deck. */
  position: number,
  page: { number: number; section: number; title: string },
  clipped: readonly Clipped[],
): {
  /** Content the audience would not see in full, by where it is authored. */
  clipped: { found: Clipped; path: string; slideId: string }[];
  part: SlidePart;
  report: SlideReport;
  undrawn: readonly string[];
  notices: string[];
  /** Where an object is in the authored deck. */
  where: (id: string) => string;
  /** Objects that appear one step at a time in the web deck. */
  stepped: string[];
  /** Labels left in the author's colour although they read poorly. */
  faint: Diagnostic[];
} {
  const colors = slideColors(slide.background, build.palette);
  const local: Build = { ...build, palette: colors.palette, under: colors.under };
  const context = { ...base, palette: colors.palette, link: () => undefined };
  const state: SlideBuild = { rels: [], nvId: 1, context };
  state.context.link = linker(state, slideIds);
  const order = treeOrder(slide);
  const title = order.objects.find(
    (o) => o.slot === 'title' && o.type === 'text' && o.source.type === 'text' && !o.source.items,
  );
  const decoration = decorationXml({
    slide,
    layout: authored.layout,
    number: page.number,
    // PowerPoint's own page number counts hidden slides too.
    live: page.number === index + 1,
    section: page.section,
    title: page.title,
    body: build.resolved.theme.body,
    lang: base.lang,
    palette: colors.palette,
    nextId: () => {
      state.nvId += 1;
      return state.nvId;
    },
  });
  state.looks = decoration.looks;
  state.carded = decoration.carded;
  state.paired =
    order.objects.filter(
      ({ source }) =>
        source.type === 'chart' && (source.chart === 'pie' || source.chart === 'doughnut'),
    ).length > 1;
  const outcomes = order.objects.map((object) => {
    const outcome = objectXml(local, state, object, object === title);
    if (object.step > 0) {
      degrade(outcome.report, 'none', `reveal step ${object.step} dropped; shown at once`);
    }
    const tracks = object.source.animation ?? [];
    if (tracks.length > 0) {
      degrade(
        outcome.report,
        'none',
        `animation not exported (${tracks.map((t) => `${t.kind} ${t.path !== undefined ? 'path' : t.keyframes !== undefined ? 'keyframes' : (t.preset ?? 'default')}`).join(', ')}); shown at its frame`,
      );
    }
    if (hrefs(object).some((href) => state.context.link(href) === undefined)) {
      degrade(
        outcome.report,
        'minor',
        'a link cannot be written (relative, unsafe, too long or to an omitted slide); its text is kept',
      );
    }
    for (const found of clipped.filter((c) => c.objectId === object.id)) {
      degrade(outcome.report, 'major', `clipped: ${found.message}`);
    }
    return outcome;
  });
  if (!order.kept && outcomes[0] !== undefined) {
    degrade(outcomes[0].report, 'none', 'overlaps keep paint order as this slide reading order');
  }
  const background =
    colors.fill === undefined ? '' : `<p:bg><p:bgPr>${colors.fill}<a:effectLst/></p:bgPr></p:bg>`;
  const hidden = authored.hidden === true;
  const where = (id: string): string => {
    const own = (authored.objects ?? []).findIndex((o) => o.id === id);
    const at = own < 0 ? slide.objects.findIndex((o) => o.id === id) : own;
    return `slides[${position}].objects[${at}]`;
  };
  const show = hidden ? ' show="0"' : '';
  const tree = decoration.xml + outcomes.map((o) => o.xml).join('');
  const notes = includeNotes ? authored.notes : undefined;
  return {
    clipped: clipped.map((found) => ({ found, path: where(found.objectId), slideId: slide.id })),
    part: {
      xml: `${HEADER}<p:sld ${PML}${show}><p:cSld>${background}<p:spTree>${GROUP}${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
      rels: state.rels,
      layout: title === undefined ? 2 : 1,
      ...(notes === undefined ? {} : { notesXml: notesSlideXml(notes, base.lang) }),
    },
    report: {
      slide: index + 1,
      id: slide.id,
      hidden,
      objects: outcomes.map((o) => o.report),
    },
    undrawn: decoration.undrawn,
    where,
    stepped: order.objects.filter((o) => o.step > 0).map((o) => `"${o.id}"`),
    faint: outcomes.flatMap((outcome, i): Diagnostic[] => {
      if (outcome.faint === undefined) return [];
      const id = (order.objects[i] as ResolvedObject).id;
      return [
        {
          code: 'SPEC_VALIDATION_ERROR',
          severity: 'warning',
          path: where(id),
          nodeId: id,
          message: `the label of "${id}" is ${outcome.faint.toFixed(2)}:1 against what it sits on, under 4.5:1; change its color or fill, or remove color`,
          details: { rule: 'ui/text-contrast', slide: slide.id },
        },
      ];
    }),
    notices: outcomes.flatMap((o) =>
      o.notice === undefined ? [] : [`slide ${index + 1} [${o.report.id}]: ${o.notice}`],
    ),
  };
}

/** One error for each thing that stopped the export, so a refusal is never mute. */
function refusals(
  slides: readonly ReturnType<typeof buildSlide>[],
  notes: readonly ReportNote[],
  strict: boolean,
): Diagnostic[] {
  const error = (path: string, message: string, nodeId?: string): Diagnostic => ({
    code: 'SPEC_VALIDATION_ERROR',
    severity: 'error',
    path,
    ...(nodeId === undefined ? {} : { nodeId }),
    message,
    details: { rule: 'export/loss' },
  });
  const objects = slides.flatMap((s) =>
    s.report.objects
      .filter(
        (o) => (o.loss === 'critical' && o.fallback === undefined) || (strict && o.loss !== 'none'),
      )
      .map((o) => error(s.where(o.id), `"${o.id}" would lose content: ${o.reason}`, o.id)),
  );
  const file = strict ? notes.filter((n) => n.loss !== 'none') : [];
  return [...objects, ...file.map((n) => error('slides', `${n.code}: ${n.message}`))];
}

/** A page given where a deck belongs deserves to be told so. */
function pageSpec(input: unknown): Diagnostic[] | undefined {
  let parsed: unknown;
  try {
    parsed = parseSpec(input);
  } catch {
    return undefined; // Unreadable text: validation already says why.
  }
  const page = parsed as { kind?: unknown; blocks?: unknown } | null;
  if (page === null || typeof page !== 'object') return undefined;
  if (page.kind !== undefined || page.blocks === undefined) return undefined;
  return [
    {
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'error',
      message:
        'this is a Page Spec (a page), and PowerPoint export needs a deck (kind: deck); export a page with --format png or pdf',
      path: 'kind',
    },
  ];
}

const LOCALES: Readonly<Record<string, string>> = { en: 'en-US', vi: 'vi-VN' };

const OFFICE_PICTURES = new Set(['image/png', 'image/jpeg', 'image/gif']);

/** The brand logo as one more picture on top of a slide, drawn whole. */
function logoObject(asset: string, box: Box): ResolvedObject {
  return {
    id: 'ak-brand-logo',
    type: 'image',
    frame: { ...box, rotation: 0 },
    step: 0,
    hidden: false,
    locks: [],
    source: { type: 'image', src: `asset:${asset}`, alt: 'Logo', fit: 'contain' },
  };
}

/** Export a deck (an object, or JSON or YAML text) to `.pptx` bytes and a report. */
export function exportDeckPptx(input: unknown, options: PptxOptions = {}): PptxResult {
  let document = input;
  if (options.theme !== undefined) {
    const first = validateDeck(input);
    if (!first.ok) return { ok: false, diagnostics: first.diagnostics };
    document = { ...(parseSpec(input) as object), theme: options.theme };
  }
  const validation = validateDeck(document);
  if (!validation.ok) {
    return { ok: false, diagnostics: pageSpec(document) ?? validation.diagnostics };
  }
  const deck = validation.deck as DeckDocument;
  const selection = select(deck, options.includeHidden === true);
  const { audience } = selection;
  const logo = brandLogo(deck);
  // The audience copy keeps the brand private; what it looks like travels on.
  const styled =
    deck.brand === undefined ? audience : { ...audience, theme: brandTheme(deck) as never };
  const assets =
    logo === undefined
      ? audience.assets
      : { ...audience.assets, [logo.id]: deck.assets?.[logo.id] };
  const resolved = resolveDeck(styled);
  const theme = resolveDeckTheme(styled, new DiagnosticBag());
  const scheme = options.scheme ?? 'light';
  const palette = resolved.theme[scheme];
  const mono = fontFromStack(theme[scheme]['font-mono'] ?? 'Consolas').family;
  const lang = deck.meta.lang ?? 'en';
  const locale = LOCALES[lang] ?? lang;
  const build: Build = {
    resolved,
    palette,
    assets: parseEmbeddedAssets(assets).assets,
    media: new Map(),
    charts: [],
    radius: Number.parseFloat(theme[scheme]['radius-medium'] ?? '') || 0,
    allowFallback: options.allowFallback === true,
    frameAssets: audience.assets,
  };
  const base = {
    palette,
    lang: locale,
    headingFamily: resolved.theme.heading.family,
    monoFamily: mono,
  };
  const slideIds = resolved.slides.map((s) => s.id);
  const title = inlinePlainText(deck.meta.title as JsonValue) ?? '';
  // Numbers count the slides the show presents, as the web deck does; a hidden
  // slide shows the number the next shown one takes.
  let shownSlides = 0;
  let shownSections = 0;
  const slides = resolved.slides.map((slide, i) => {
    const authored = selection.slides[i] as Slide;
    const opens = authored.layout === 'section' ? 1 : 0;
    const page = { number: shownSlides + 1, section: shownSections + opens, title };
    if (authored.hidden !== true) {
      shownSlides += 1;
      shownSections += opens;
    }
    const sized = fitSlide(slide, authored.layout, resolved, resolved.theme.heading);
    const position = selection.authored[i] as number;
    const noted = options.notes === true;
    const box = logo === undefined ? undefined : logoBox(authored.layout);
    const shownSlide =
      logo === undefined || box === undefined || !OFFICE_PICTURES.has(logo.type)
        ? sized.slide
        : { ...sized.slide, objects: [...sized.slide.objects, logoObject(logo.id, box)] };
    const built = buildSlide(
      build,
      shownSlide,
      authored,
      i,
      slideIds,
      base,
      noted,
      position,
      page,
      sized.clipped,
    );
    const unsure = sized.tight.map((c) =>
      clippedDiagnostic(c, `slides[${position}]`, slide.id, true),
    );
    // Probably lost, so strict mode refuses it; the file is still right without.
    for (const found of sized.likely) {
      const report = built.report.objects.find((o) => o.id === found.objectId);
      if (report !== undefined) degrade(report, 'major', `likely cut: ${found.message}`);
      unsure.push(clippedDiagnostic(found, `slides[${position}]`, slide.id, true));
    }
    return { ...built, unsure, judged: sized.judged };
  });
  const reports = slides.map((s) => s.report);
  const usesMono = resolved.slides.some((s) =>
    s.objects.some((o) =>
      o.text?.paragraphs.some(
        (p) => isInlineSpans(p.text) && p.text.some((span) => span.marks?.includes('code')),
      ),
    ),
  );
  const summary = summarize(reports);
  const strict = options.strict === true;
  const unhandled = reports.some((s) =>
    s.objects.some((o) => o.loss === 'critical' && o.fallback === undefined),
  );
  const includeAuthor = options.includeAuthor === true;
  const notes = deckNotes(
    slides.map((s) => s.undrawn),
    resolved,
    selection,
    mono,
    usesMono,
    options.notes === true,
    includeAuthor,
    slides.flatMap((s) => s.notices),
  );
  if (logo !== undefined && !OFFICE_PICTURES.has(logo.type)) {
    notes.push({
      code: 'brand-logo',
      message: `the ${logo.type} logo is not drawn in PowerPoint; give the brand kit a PNG or JPEG logo`,
      loss: 'minor',
    });
  }
  const stepped = slides.flatMap((s) => s.stepped);
  if (stepped.length > 0) {
    notes.push({
      code: 'reveal-steps',
      message: `reveal steps are not exported; these appear with their slide: ${stepped.join(', ')}`,
      loss: 'none',
    });
  }
  const dropped =
    summary.minor + summary.major + summary.critical > 0 || notes.some((n) => n.loss !== 'none');
  const allowOverflow = options.allowOverflow === true;
  const clipped = slides.flatMap((s) =>
    s.clipped.map((c) => clippedDiagnostic(c.found, c.path, c.slideId, allowOverflow)),
  );
  const ok = !unhandled && !(clipped.length > 0 && !allowOverflow) && !(strict && dropped);
  const report: PptxReport = {
    format: 'pptx',
    verification: VERIFICATION,
    strict,
    ok,
    summary,
    deck: notes,
    slides: reports,
  };
  const diagnostics = [
    ...publicDiagnostics(validation.diagnostics, selection).filter((d) => {
      const rule = String(d.details?.rule);
      // Said again per slide, after the layout's own measure.
      if (rule === 'deck/text-likely-cut') return false;
      if (rule === 'deck/text-tight' && slides.some((s) => s.judged.has(d.nodeId ?? ''))) {
        return false;
      }
      return !CLIPPING.has(rule);
    }),
    ...clipped,
    ...slides.flatMap((s) => s.faint),
    ...slides.flatMap((s) => s.unsure),
  ];
  if (!ok) return { ok, report, diagnostics: [...diagnostics, ...refusals(slides, notes, strict)] };
  const bytes = buildPackage({
    slides: slides.map((s) => s.part),
    media: [...build.media.values()],
    charts: build.charts,
    palette,
    headingFont: resolved.theme.heading.family,
    bodyFont: resolved.theme.body.family,
    title,
    // The web page publishes it too, so it is part of the audience copy.
    ...(deck.meta.description === undefined ? {} : { description: deck.meta.description }),
    ...(includeAuthor && deck.meta.author !== undefined ? { author: deck.meta.author } : {}),
    lang: locale,
  });
  return { ok, bytes, report, diagnostics };
}
