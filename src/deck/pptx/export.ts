/**
 * Native PowerPoint export of a deck. It consumes the resolved geometry and
 * never lays out on its own. One way: Office edits are not read back.
 */

import { type Diagnostic, DiagnosticBag } from '../../diagnostics.js';
import { inlinePlainText, isInlineSpans } from '../../inline-text.js';
import type { JsonValue } from '../../json.js';
import { parseEmbeddedAssets } from '../../spec/embedded-assets.js';
import { parseSpec } from '../../spec/parse.js';
import {
  type ResolvedDeck,
  type ResolvedObject,
  type ResolvedSlide,
  resolveDeck,
  resolveDeckTheme,
} from '../geometry.js';
import { type Box, rotatedBounds } from '../stage.js';
import { fontFromStack } from '../text-metrics.js';
import type { DeckDocument } from '../types.js';
import { validateDeck } from '../validate.js';
import { GROUP, notesSlideXml } from './boilerplate.js';
import { slideColors } from './color.js';
import { type Build, degrade, objectXml, relate, type SlideBuild } from './objects.js';
import { buildPackage, type SlidePart } from './package.js';
import { type PptxReport, type ReportNote, type SlideReport, summarize } from './report.js';
import type { Link } from './text.js';
import { HEADER, PML } from './xml.js';

export interface PptxOptions {
  /** Fail on any loss, however small. */
  strict?: boolean;
  /** Carry speaker notes. They are private and left out by default. */
  notes?: boolean;
  /** Replace or alter what cannot be carried instead of failing. */
  allowFallback?: boolean;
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
    if (!/^(?:https?:|mailto:)/iu.test(href) || !URL.canParse(href)) return undefined;
    return { rId: relate(slide, 'hyperlink', new URL(href).href, true), jump: false };
  };
}

function deckNotes(
  resolved: ResolvedDeck,
  mono: string,
  usesMono: boolean,
  includeNotes: boolean,
): ReportNote[] {
  const notes: ReportNote[] = [];
  const { heading, body } = resolved.theme;
  const families = new Set([heading.family, body.family, ...(usesMono ? [mono] : [])]);
  for (const family of families) {
    if (OFFICE_FONTS.has(family)) continue;
    notes.push({
      code: 'font-substitution',
      message: `"${family}" is not embedded; a computer without it substitutes another face and line breaks may differ. Install it before presenting.`,
    });
  }
  notes.push({
    code: 'layout-decoration',
    message:
      'decoration drawn by the web deck (gradients, accent rules, page numbers, footers, step markers, kicker capitals) is not part of the deck objects and is not exported',
  });
  for (const d of resolved.diagnostics) {
    const rule = String(d.details?.rule);
    if (rule === 'deck/missing-glyph' || rule === 'deck/font-not-measured') {
      notes.push({ code: rule.slice('deck/'.length), message: `${d.path}: ${d.message}` });
    }
  }
  const withNotes = resolved.slides.filter((s) => s.notes !== undefined).length;
  if (withNotes > 0) {
    notes.push({
      code: includeNotes ? 'notes-included' : 'notes-stripped',
      message: includeNotes
        ? `speaker notes of ${withNotes} slide(s) are in the file`
        : `speaker notes of ${withNotes} slide(s) were left out`,
    });
  }
  const hidden = resolved.slides.flatMap((s, i) => (s.hidden ? [i + 1] : []));
  if (hidden.length > 0) {
    notes.push({
      code: 'hidden-slides',
      message: `slide(s) ${hidden.join(', ')} are hidden in the show but their content is in the file`,
    });
  }
  const omitted = resolved.slides.flatMap((s) =>
    s.objects.filter((o) => o.hidden).map((o) => o.id),
  );
  if (omitted.length > 0) {
    notes.push({
      code: 'hidden-objects-omitted',
      message: `hidden object(s) were left out: ${omitted.join(', ')}`,
    });
  }
  if (resolved.slides.some((s) => s.duration !== undefined)) {
    notes.push({
      code: 'timing-dropped',
      message: 'speaking-time targets have no PowerPoint form',
    });
  }
  return notes;
}

function buildSlide(
  build: Build,
  slide: ResolvedSlide,
  index: number,
  slideIds: readonly string[],
  base: Omit<SlideBuild['context'], 'link'>,
  includeNotes: boolean,
): { part: SlidePart; report: SlideReport } {
  const colors = slideColors(slide.background, build.palette);
  const local: Build = { ...build, palette: colors.palette };
  const context = { ...base, palette: colors.palette, link: () => undefined };
  const state: SlideBuild = { rels: [], nvId: 1, context };
  state.context.link = linker(state, slideIds);
  const order = treeOrder(slide);
  const title = order.objects.find(
    (o) => o.slot === 'title' && o.type === 'text' && o.source.type === 'text' && !o.source.items,
  );
  const outcomes = order.objects.map((object) => {
    const outcome = objectXml(local, state, object, object === title);
    if (object.step > 0) {
      degrade(outcome.report, 'minor', `reveal step ${object.step} dropped; shown at once`);
    }
    if (hrefs(object).some((href) => state.context.link(href) === undefined)) {
      degrade(outcome.report, 'minor', 'a relative link cannot be opened; its text is kept');
    }
    if (object.text?.overflow || object.table?.overflow) {
      degrade(outcome.report, 'minor', 'text does not fit its frame at the smallest size');
    }
    return outcome;
  });
  if (!order.kept && outcomes[0] !== undefined) {
    degrade(outcomes[0].report, 'minor', 'overlaps keep paint order as this slide reading order');
  }
  const background =
    colors.fill === undefined ? '' : `<p:bg><p:bgPr>${colors.fill}<a:effectLst/></p:bgPr></p:bg>`;
  const show = slide.hidden ? ' show="0"' : '';
  const tree = outcomes.map((o) => o.xml).join('');
  const notes = includeNotes ? slide.notes : undefined;
  return {
    part: {
      xml: `${HEADER}<p:sld ${PML}${show}><p:cSld>${background}<p:spTree>${GROUP}${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
      rels: state.rels,
      layout: title === undefined ? 2 : 1,
      ...(notes === undefined ? {} : { notesXml: notesSlideXml(notes, base.lang) }),
    },
    report: {
      slide: index + 1,
      id: slide.id,
      hidden: slide.hidden,
      objects: outcomes.map((o) => o.report),
    },
  };
}

const LOCALES: Readonly<Record<string, string>> = { en: 'en-US', vi: 'vi-VN' };

/** Export a deck (an object, or JSON or YAML text) to `.pptx` bytes and a report. */
export function exportDeckPptx(input: unknown, options: PptxOptions = {}): PptxResult {
  let document = input;
  if (options.theme !== undefined) {
    const first = validateDeck(input);
    if (!first.ok) return { ok: false, diagnostics: first.diagnostics };
    document = { ...(parseSpec(input) as object), theme: options.theme };
  }
  const validation = validateDeck(document);
  if (!validation.ok) return { ok: false, diagnostics: validation.diagnostics };
  const deck = validation.deck as DeckDocument;
  const resolved = resolveDeck(deck);
  const theme = resolveDeckTheme(deck, new DiagnosticBag());
  const scheme = options.scheme ?? 'light';
  const palette = resolved.theme[scheme];
  const mono = fontFromStack(theme[scheme]['font-mono'] ?? 'Consolas').family;
  const lang = deck.meta.lang ?? 'en';
  const locale = LOCALES[lang] ?? lang;
  const build: Build = {
    resolved,
    palette,
    assets: parseEmbeddedAssets(deck.assets).assets,
    media: new Map(),
    charts: [],
    allowFallback: options.allowFallback === true,
  };
  const base = {
    palette,
    lang: locale,
    headingFamily: resolved.theme.heading.family,
    monoFamily: mono,
  };
  const slideIds = resolved.slides.map((s) => s.id);
  const slides = resolved.slides.map((slide, i) =>
    buildSlide(build, slide, i, slideIds, base, options.notes === true),
  );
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
  const ok = !unhandled && !(strict && summary.minor + summary.critical > 0);
  const report: PptxReport = {
    format: 'pptx',
    strict,
    ok,
    summary,
    deck: deckNotes(resolved, mono, usesMono, options.notes === true),
    slides: reports,
  };
  if (!ok) return { ok, report, diagnostics: validation.diagnostics };
  const bytes = buildPackage({
    slides: slides.map((s) => s.part),
    media: [...build.media.values()],
    charts: build.charts,
    palette,
    headingFont: resolved.theme.heading.family,
    bodyFont: resolved.theme.body.family,
    title: inlinePlainText(deck.meta.title as JsonValue) ?? '',
    ...(deck.meta.author === undefined ? {} : { author: deck.meta.author }),
    lang: locale,
  });
  return { ok, bytes, report, diagnostics: validation.diagnostics };
}
