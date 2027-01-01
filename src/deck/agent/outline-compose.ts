/**
 * `deck-outline`: a talk outline from a long report, offline and repeatable.
 * Sections come from headings, slide text and notes are excerpts of the report
 * (nothing is written for the author), every slide names the headings it came
 * from, and the slide times add up to the requested duration exactly.
 */

import { numberMarks } from '../../data/number-marks.js';
import { type Diagnostic, DiagnosticBag } from '../../diagnostics.js';
import { spansOf } from '../../document/inline-spans.js';
import { isRenderError } from '../../errors.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import { getBlockDefinition } from '../../registry/registry.js';
import { statusWords } from '../../render/annotations.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { signalLines } from '../../render/signals.js';
import { materializeIds } from '../../spec/block-identity.js';
import { LOCALE_PATTERN } from '../../spec/normalize.js';
import { parseSpec } from '../../spec/parse.js';
import { DECK_LIMITS } from '../schema.js';
import { validateDeck } from '../validate.js';
import { firstSentence } from './first-sentence.js';
import { ReportTooCostly } from './report-limits.js';
import {
  firstWords,
  type Label,
  type Part,
  type PartKind,
  type ReportBlocks,
  type Unclosed,
} from './report-parts.js';
import { readReport } from './report-tree.js';

export const DECK_OUTLINE_INTENT = 'deck-outline';

export const DECK_OUTLINE_FIELDS = [
  'report',
  'durationMinutes',
  'title',
  'reportRef',
  'lang',
  'theme',
  'listOmitted',
];

const LIMIT = {
  sections: 80,
  contentSlides: 90,
  secondsPerSlide: 90,
  bullets: 5,
  bulletChars: 90,
  titleChars: 70,
  noteChars: 900,
  agendaItems: 8,
  diagnostics: 10,
  omittedSections: 3,
  omittedParts: 5,
  omittedChars: 24,
  namedParts: 3,
  /** How deep a Page Spec is read for prose. */
  depth: 32,
} as const;

const WORDS = {
  en: {
    agenda: 'Agenda',
    closing: 'Summary',
    more: 'More',
    done: 'Done',
    open: 'To do',
    note: 'Note',
    tip: 'Tip',
    important: 'Important',
    warning: 'Warning',
    caution: 'Caution',
  },
  vi: {
    agenda: 'Nội dung',
    closing: 'Tổng kết',
    more: 'Và các phần khác',
    done: 'Đã xong',
    open: 'Cần làm',
    note: 'Ghi chú',
    tip: 'Mẹo',
    important: 'Quan trọng',
    warning: 'Cảnh báo',
    caution: 'Thận trọng',
  },
} as const;

const wordsFor = (lang: string | undefined) => WORDS[lang?.startsWith('vi') === true ? 'vi' : 'en'];

/** Content of the report a deck does not carry. */
type Dropped = 'tables' | 'code' | 'blocks';

interface Section {
  title: string;
  ref: string;
  points: Point[];
  words: number;
  /** The line its heading is on, to place what was left out. */
  from: number;
  dropped: Partial<Record<Dropped, number>>;
}

interface Report {
  title: string;
  lang?: string;
  sections: Section[];
}

interface Point {
  text: string;
  line: number;
  endLine?: number;
}

/** Headings (`level` 1 to 6), prose or list items (`level` 0) and what was left out, in order. */
interface Line {
  level: number;
  text: string;
  line: number;
  endLine?: number;
  ref?: string;
  dropped?: Dropped;
  label?: Label;
  untitled?: boolean;
}

const dropped = (kind: Dropped): Line => ({ level: 0, text: '', line: 0, dropped: kind });

const countedAs = (kind: Part['kind']): Dropped | undefined => {
  if (kind === 'code') return 'code';
  if (kind === 'table') return 'tables';
  return kind === 'html' ? 'blocks' : undefined;
};

const tidy = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Cut at a word, counting code points, with an ellipsis. */
function clip(text: string, max: number): string {
  const points = [...text];
  if (points.length <= max) return text;
  const cut = points.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${space > max / 2 ? cut.slice(0, space) : cut}…`;
}

const slugOf = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N} _-]/gu, '')
    .trim()
    .replace(/ /gu, '-');

const wordsIn = (text: string) => text.split(/\s+/u).filter(Boolean).length;

/** The report's blocks as outline lines, with what was left out among them. */
function markdownLines(report: string): Omit<ReportBlocks, 'blocks'> & { lines: Line[] } {
  const { blocks, parts, unclosed, mayBeStruck } = readReport(report);
  const slugs = new Map<string, number>();
  const lines: Line[] = blocks.map((block) => {
    if (block.level === 0) return { ...block };
    const slug = slugOf(block.text);
    const seen = slugs.get(slug) ?? 0;
    slugs.set(slug, seen + 1);
    return { ...block, ref: seen ? `${slug}-${seen}` : slug };
  });
  for (const part of parts) {
    const kind = countedAs(part.kind);
    if (kind !== undefined) lines.push({ level: 0, text: '', line: part.line, dropped: kind });
  }
  lines.sort((a, b) => a.line - b.line);
  return { lines, parts, mayBeStruck, ...(unclosed === undefined ? {} : { unclosed }) };
}

const PROSE_KEYS = ['title', 'text', 'summary', 'body', 'items'];

/** Blocks whose own words, or whose items, carry an author's entry notes. */
const ENTRY_BLOCKS: readonly string[] = ['story', 'card', 'card-grid'];

/**
 * The same lines from a Page Spec: titled sections and headings, then prose.
 * An entry keeps its status by its headline and says why it matters, its limit
 * and its signals, in the deck's language.
 */
function pageLines(spec: Record<string, unknown>, lang: string | undefined): Line[] {
  const chrome = chromeFor(lang);
  const marks = numberMarks(lang);
  const out: Line[] = [];
  // As the page shows it: only code and bold markers are markup there.
  const shown = (value: string) =>
    tidy(
      spansOf(value)
        .map((span) => span.text)
        .join(''),
    );
  const say = (text: string) => {
    if (text !== '') out.push({ level: 0, text, line: 0 });
  };
  const prose = (value: unknown, below: number, depth = 0, entry = false): void => {
    if (depth > LIMIT.depth) return;
    if (typeof value === 'string') say(shown(value));
    else if (Array.isArray(value)) {
      // Typed inline spans are one sentence, not one point each.
      const spans = value.every(
        (span) => isPlainObject(span) && typeof span.text === 'string' && 'marks' in span,
      );
      if (spans) say(tidy(value.map((span) => (span as { text: string }).text).join('')));
      else for (const item of value) prose(item, below, depth + 1, entry);
    } else if (isPlainObject(value)) {
      const first = out.length;
      for (const key of PROSE_KEYS) prose(value[key], below, depth + 1, entry);
      if (entry) noted(value, first);
      // An item's blocks follow its own words; `walk` reads the block's own.
      if (depth > 0) walk(value.blocks, below);
    }
  };
  const noted = (entry: Record<string, unknown>, first: number): void => {
    const statuses = statusWords(entry.status, chrome);
    const head = out[first];
    if (statuses.length > 0 && head !== undefined && typeof entry.title === 'string') {
      head.text = `${head.text} (${statuses.join(', ')})`;
    }
    for (const [label, value] of [
      ['Why it matters', entry.why],
      ['Caveat', entry.caveat],
    ] as const) {
      const before = out.length;
      prose(value, 0);
      const line = out[before];
      if (line !== undefined) line.text = `${chrome(label)}: ${line.text}`;
    }
    for (const line of signalLines(entry.signals, chrome, marks)) say(line);
  };
  const walk = (blocks: unknown, depth: number): void => {
    if (!Array.isArray(blocks) || depth > LIMIT.depth) return;
    for (const block of blocks) {
      if (!isPlainObject(block)) continue;
      const type = String(block.type);
      const titled = type === 'section' || type === 'heading';
      const title = titled ? (block.title ?? block.text) : undefined;
      const before = out.length;
      const lost: Dropped | undefined =
        type === 'code' ? 'code' : type.includes('table') ? 'tables' : undefined;
      if (typeof title === 'string') {
        const level = typeof block.level === 'number' ? block.level : depth;
        out.push({ level, text: shown(title), line: 0, ref: String(block.id) });
        for (const key of ['summary', 'body', 'items']) prose(block[key], depth + 1);
      } else if (lost === undefined) prose(block, depth + 1, 0, ENTRY_BLOCKS.includes(type));
      walk(block.blocks, depth + 1);
      // Then the block lists under its own props, such as `lead` or `aside`.
      for (const [key, schema] of Object.entries(getBlockDefinition(type)?.props ?? {})) {
        if (schema.kind === 'blocks') walk(block[key], depth + 1);
      }
      if (out.length === before) out.push(dropped(lost ?? 'blocks'));
    }
  };
  walk(spec.blocks, 2);
  return out;
}

function toReport(
  lines: Line[],
  fallback: string | undefined,
  lang: string | undefined,
): Report & { titled?: Line } {
  const headings = lines.filter((line) => line.level > 0 && !line.untitled);
  const tops = headings.filter((line) => line.level === 1);
  // A single leading top heading names the document rather than a section.
  const titled = tops.length === 1 && headings[0] === tops[0] ? tops[0] : undefined;
  // Without one, or a title of its own, the first top heading names the deck.
  const name = titled?.text ?? fallback ?? tops[0]?.text ?? 'Untitled';
  const level = headings.reduce((low, h) => (h === titled ? low : Math.min(low, h.level)), 6);
  const sections: Section[] = [];
  let current: Section | undefined;
  const open = (title: string, ref: string, from: number) => {
    current = { title, ref, from, points: [], words: 0, dropped: {} };
    sections.push(current);
    for (const kind of early.splice(0)) count(current, kind);
    untitled = undefined;
    return current;
  };
  // Set after a heading that shows nothing: the line it is on. What follows it
  // is of no section before it, and of none until there is something to say.
  let untitled: number | undefined;
  // Left out outside any section: counted with whichever opens next.
  const early: Dropped[] = [];
  const count = (section: Section, kind: Dropped) => {
    section.dropped[kind] = (section.dropped[kind] ?? 0) + 1;
  };
  for (const line of lines) {
    if (line === titled) continue;
    if (line.dropped !== undefined) {
      if (current === undefined) early.push(line.dropped);
      else count(current, line.dropped);
      continue;
    }
    if (line.untitled) {
      // A deeper one leaves what follows in the section it is part of.
      if (line.level <= level) {
        current = undefined;
        untitled = line.line;
      }
      continue;
    }
    if (line.level === level) {
      open(line.text, line.ref as string, line.line);
      continue;
    }
    const section = current ?? open(name, titled?.ref ?? '', untitled ?? 0);
    const { text, line: at, endLine = at } = line;
    section.points.push({ text, line: at, endLine });
    section.words += wordsIn(line.text);
  }
  const last = sections.at(-1);
  if (last !== undefined) for (const kind of early) count(last, kind);
  return {
    title: name,
    ...(lang === undefined ? {} : { lang }),
    ...(titled === undefined ? {} : { titled }),
    sections,
  };
}

/** Split `total` whole units by weight, each share at least `min`. */
function share(total: number, weights: readonly number[], min: number): number[] {
  const spare = total - min * weights.length;
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const exact = weights.map((weight) => (spare * weight) / sum);
  const out = exact.map((value) => min + Math.floor(value));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact
    .map((value, i) => [value - Math.floor(value), i] as const)
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i] = (out[i] as number) + 1;
    left -= 1;
  }
  return out;
}

const textObject = (id: string, slot: string, text: string) => ({ id, type: 'text', slot, text });

const listObject = (id: string, items: string[]) => ({ id, type: 'text', slot: 'body', items });

/** A readable slide id within the id pattern, free of the ones taken. */
function slideId(taken: Set<string>, seed: string): string {
  const ascii = seed
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/gu, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-/u, '')
    .slice(0, 40)
    .replace(/-$/u, '');
  const base = ascii === '' ? 'slide' : ascii;
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

/** The length of the first `n` points as the notes join them, less one. */
const endOf = (points: readonly Point[], n: number): number =>
  points.slice(0, n).reduce((sum, point) => sum + point.text.length + 1, -1);

function build(
  report: Report,
  seconds: number,
  reportRef: string,
  theme: string | undefined,
): { spec: Record<string, JsonValue>; omitted: Omission[]; cut: Part[] } {
  const words = wordsFor(report.lang);
  const { sections } = report;
  const weights = sections.map((section) => Math.max(section.words, 20));
  const opening = Math.max(1, Math.round(seconds * 0.025));
  const agenda = Math.max(1, Math.round(seconds * 0.035));
  const closing = Math.max(1, Math.round(seconds * 0.05));
  const talk = seconds - opening - agenda - closing;

  // One slide per section at least, more where there is enough to say.
  const fits = sections.map((s) => Math.max(1, Math.ceil(s.points.length / LIMIT.bullets)));
  const wanted = Math.min(
    Math.max(sections.length, Math.round(talk / LIMIT.secondsPerSlide)),
    LIMIT.contentSlides,
    fits.reduce((a, b) => a + b, 0),
    talk,
  );
  const counts = share(wanted, weights, 1).map((n, i) => Math.min(n, fits[i] as number));
  const times = share(talk, weights, Math.max(...counts));

  const taken = new Set(['cover', 'agenda', 'closing']);
  const source = (section: Section) => ({
    ref: [...(section.ref === '' ? reportRef : `${reportRef}#${section.ref}`)]
      .slice(0, DECK_LIMITS.maxSourceRef)
      .join(''),
    label: clip(section.title, DECK_LIMITS.maxLabel),
  });
  const heading = (value: string) => clip(value, LIMIT.titleChars);

  const omitted: Omission[] = [];
  const cut: Part[] = [];
  const content = sections.flatMap((section, i) => {
    const n = counts[i] as number;
    const durations = share(times[i] as number, Array<number>(n).fill(1), 1);
    const per = Math.ceil(section.points.length / n);
    let shown = 0;
    let noted = 0;
    const slides = durations.map((duration, part) => {
      const points = section.points.slice(part * per, (part + 1) * per);
      const id = slideId(taken, section.title);
      const whole = points.map((point) => point.text).join('\n');
      const notes = clip(whole, LIMIT.noteChars);
      shown += Math.min(points.length, LIMIT.bullets);
      // The points the notes hold whole: all of them, or those before the cut.
      const kept = notes === whole ? notes.length : notes.length - 1;
      let end = -1;
      let wholePoints = 0;
      for (const point of points) {
        end += point.text.length + 1;
        if (end <= kept) wholePoints += 1;
      }
      noted += wholePoints;
      const lost = points[wholePoints];
      // One entry for the run the notes do not hold, from the point they end in.
      if (lost !== undefined) {
        const seen = Math.max(0, kept - (endOf(points, wholePoints) + 1));
        cut.push({
          kind: 'text cut from the notes',
          line: lost.line,
          endLine: (points.at(-1) as Point).endLine ?? lost.line,
          words: firstWords(lost.text.slice(seen)),
        });
      }
      const bullets = points
        .slice(0, LIMIT.bullets)
        .map((point) => clip(firstSentence(point.text), LIMIT.bulletChars));
      return {
        id,
        layout: 'title-content',
        section: clip(section.title, DECK_LIMITS.maxLabel),
        duration,
        sources: [source(section)],
        ...(notes === '' ? {} : { notes }),
        objects: [
          textObject(`${id}-title`, 'title', heading(section.title)),
          ...(bullets.length === 0 ? [] : [listObject(`${id}-body`, bullets)]),
        ],
      };
    });
    const offSlides = section.points.length - shown;
    const offNotes = section.points.length - noted;
    if (offSlides > 0 || offNotes > 0 || Object.keys(section.dropped).length > 0) {
      omitted.push({
        section: heading(section.title),
        ...(offSlides > 0 ? { offSlides } : {}),
        ...(offNotes > 0 ? { offNotes } : {}),
        ...section.dropped,
      });
    }
    return slides;
  });

  const names = sections.map((section) => heading(section.title));
  const listed =
    names.length > LIMIT.agendaItems
      ? [...names.slice(0, LIMIT.agendaItems - 1), words.more]
      : names;
  const sources = sections.slice(0, DECK_LIMITS.maxSources).map(source);
  const spec: Record<string, JsonValue> = {
    kind: 'deck',
    version: 1,
    meta: {
      title: clip(report.title, DECK_LIMITS.maxLabel),
      ...(report.lang === undefined ? {} : { lang: report.lang }),
    },
    ...(theme === undefined ? {} : { theme }),
    slides: [
      {
        id: 'cover',
        layout: 'cover',
        duration: opening,
        objects: [textObject('cover-title', 'title', heading(report.title))],
      },
      {
        id: 'agenda',
        layout: 'agenda',
        duration: agenda,
        sources,
        objects: [
          textObject('agenda-title', 'title', words.agenda),
          listObject('agenda-body', listed),
        ],
      },
      ...content,
      {
        id: 'closing',
        layout: 'closing',
        duration: closing,
        sources,
        objects: [
          textObject('closing-title', 'title', words.closing),
          textObject('closing-subtitle', 'subtitle', heading(report.title)),
        ],
      },
    ],
  };
  return { spec, omitted, cut };
}

type Omission = { section: string; offSlides?: number; offNotes?: number } & Partial<
  Record<Dropped, number>
>;

const WHAT: Record<string, string> = {
  offSlides: 'points not on a slide',
  offNotes: 'points cut from the notes',
  tables: 'tables',
  code: 'code blocks',
  blocks: 'other blocks',
};

const counted = (counts: Record<string, number>): string =>
  Object.entries(counts)
    .map(([name, n]) => `${n} ${WHAT[name]}`)
    .join(', ');

/**
 * Counts and a few located parts, so the reply stays small however long the
 * report is; `listOmitted` asks for every part and section.
 */
function omissionWarning(
  omitted: readonly Omission[],
  parts: readonly Part[],
  full: boolean,
): Diagnostic {
  const kinds: Partial<Record<PartKind, number>> = {};
  for (const { kind } of parts) kinds[kind] = (kinds[kind] ?? 0) + 1;
  const points: Record<string, number> = {};
  for (const { section: _, ...counts } of omitted) {
    for (const [name, n] of Object.entries(counts)) points[name] = (points[name] ?? 0) + n;
  }
  const sections = full
    ? omitted
    : omitted
        .slice(0, LIMIT.omittedSections)
        .map((entry) => ({ ...entry, section: clip(entry.section, LIMIT.omittedChars) }));
  const listed = full
    ? parts
    : parts.slice(0, LIMIT.omittedParts).map((part) => ({
        ...part,
        ...(part.words === undefined
          ? {}
          : { words: [...part.words].slice(0, LIMIT.omittedChars).join('') }),
      }));
  const more = omitted.length - sections.length;
  const moreParts = parts.length - listed.length;
  const located = (full ? parts : parts.slice(0, LIMIT.namedParts))
    .map(({ kind, line }) => `${kind} at line ${line}`)
    .join(', ');
  const named = omitted
    .slice(0, LIMIT.omittedSections)
    .map(({ section }) => `"${clip(section, LIMIT.omittedChars)}"`)
    .join(', ');
  const message = [
    omitted.length > 0
      ? `${counted(points)} (sections affected: ${omitted.length}, among them ${named})`
      : '',
    parts.length > 0 ? `parts left out: ${parts.length}, among them ${located}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  const hint =
    more > 0 || moreParts > 0 ? '. To list them all, add listOmitted: true to content' : '';
  return {
    code: 'SPEC_VALIDATION_ERROR',
    severity: 'warning',
    path: 'content.report',
    message: `not carried into the deck: ${message}${hint}`,
    details: {
      rule: 'deck/omitted',
      counts: kinds,
      sections,
      ...(more > 0 ? { more } : {}),
      parts: listed,
      ...(moreParts > 0 ? { moreParts } : {}),
    },
  };
}

/** A font that lacks a character lacks it on every slide: said once. */
function oneGlyphWarning(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const glyphs = diagnostics.filter((d) => d.details?.rule === 'deck/missing-glyph');
  if (glyphs.length < 2) return [...diagnostics];
  const characters = [
    ...new Set(glyphs.flatMap((d) => (d.details?.characters ?? []) as string[])),
  ].slice(0, 12);
  return [
    ...diagnostics.filter((d) => !glyphs.includes(d)),
    {
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: 'slides',
      message: `the theme font has no glyph for ${characters.join(' ')} on ${glyphs.length} slides; another font will draw them and widths are estimated`,
      details: { rule: 'deck/missing-glyph', slides: glyphs.length, characters },
    },
  ];
}

function unclosedWarning({ kind, line, swallowed, element, lines }: Unclosed): Diagnostic {
  if (kind === 'front matter') {
    return {
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: 'content.report',
      message: `the front matter opened at line ${line} is never closed; its fields were left out`,
      details: { rule: 'deck/unclosed', kind, line },
    };
  }
  const what = kind === 'comment' ? 'an HTML comment' : `a ${kind}`;
  const headings = swallowed.map((heading) => `"${heading}"`).join(', ');
  return {
    code: 'SPEC_VALIDATION_ERROR',
    severity: 'warning',
    path: 'content.report',
    // A comment hides its headings from readers too, so they are not named.
    message: `${what} opened at line ${line} is never closed; everything after it was left out${
      kind === 'code fence' && headings !== '' ? `, including the headings ${headings}` : ''
    }${
      element === undefined
        ? ''
        : `: ${lines} more line(s). If <${element}> is meant as text, put it in backticks: \`<${element}>\``
    }`,
    details: {
      rule: 'deck/unclosed',
      kind,
      line,
      ...(kind === 'code fence' ? { headings: swallowed } : {}),
    },
  };
}

/** One warning for every range a struck element left open may strike. */
function struckWarning(ranges: ReportBlocks['mayBeStruck']): Diagnostic {
  const spans = [
    ...new Set(
      ranges.map(({ line, endLine }) =>
        endLine > line ? `lines ${line}-${endLine}` : `line ${line}`,
      ),
    ),
  ];
  const more = spans.length > 5 ? ` and ${spans.length - 5} more places` : '';
  return {
    code: 'SPEC_VALIDATION_ERROR',
    severity: 'warning',
    path: 'content.report',
    message: `text at ${spans.slice(0, 5).join(', ')}${more} may be struck: a <del>, <s> or <strike> there is not closed in its own paragraph or HTML block, so the text was carried. Close it where it opens, or delete the old text; a tag that is only mentioned is written as &lt;del&gt;`,
    details: { rule: 'deck/maybe-struck', ranges: ranges.slice(0, 50) },
  };
}

/** A refused `content`, with where to read what it takes. */
export function outlineRefusal(path: string, message: string): DeckOutlineResult {
  const bag = new DiagnosticBag();
  bag.add({
    code: 'SPEC_VALIDATION_ERROR',
    path,
    message: `${message} (fields: \`ak-render describe deck-outline\`, or MCP describe with intent deck-outline)`,
  });
  return { ok: false, diagnostics: bag.list() };
}

export interface DeckOutlineResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** The composed deck, present when the input was usable. */
  spec?: Record<string, JsonValue>;
}

/** A URL, an absolute path or a path that climbs out of the project. */
const OUTSIDE = /^[a-z][a-z0-9+.-]*:|^[/\\]|(^|[/\\])\.\.([/\\]|$)/iu;

export function composeDeckOutline(input: unknown): DeckOutlineResult {
  try {
    return compose(input);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return outlineRefusal('content', 'is nested too deeply or is too large to read');
  }
}

/** The key every Page Spec has, at the start of a line or in braces. */
const SPEC_BODY = /(?:^|[{,])[ \t]*["']?blocks["']?[ \t]*(?::|\[|$)/mu;

function compose(input: unknown): DeckOutlineResult {
  const refuse = outlineRefusal;
  if (!isPlainObject(input)) return refuse('content', 'must be an object');
  if (input.reportFile !== undefined) {
    return refuse(
      'content.reportFile',
      'pass the report text as content.report; only ak-render compose reads a report file',
    );
  }
  const unknown = Object.keys(input).find((key) => !DECK_OUTLINE_FIELDS.includes(key));
  if (unknown !== undefined) return refuse('content', `unknown field "${unknown.slice(0, 40)}"`);
  const { report, durationMinutes = 20, title, reportRef = 'report', lang, theme } = input;
  const { listOmitted = false } = input;
  if (typeof listOmitted !== 'boolean') {
    return refuse('content.listOmitted', 'must be true or false');
  }
  if (typeof durationMinutes !== 'number' || !(durationMinutes >= 1 && durationMinutes <= 180)) {
    return refuse('content.durationMinutes', 'must be from 1 to 180');
  }
  for (const [name, value] of Object.entries({ title, reportRef, lang, theme })) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 200)) {
      return refuse(`content.${name}`, 'must be text of at most 200 characters');
    }
  }
  if (OUTSIDE.test(reportRef as string)) {
    return refuse('content.reportRef', 'must be a relative path inside the project');
  }

  let page: Record<string, unknown> | undefined;
  if (isPlainObject(report)) page = report;
  else if (typeof report !== 'string') {
    return refuse('content.report', 'needs Markdown text or a Page Spec');
  } else if (/^\s*(\{|version\s*:)/u.test(report)) {
    try {
      const value = parseSpec(report);
      if (isPlainObject(value) && Array.isArray(value.blocks)) page = value;
    } catch (error) {
      if (!isRenderError(error)) throw error;
      // A report may start as a spec does: only one with `blocks` is one.
      if (SPEC_BODY.test(report)) return refuse('content.report', error.message);
    }
  }
  let unclosed: Unclosed | undefined;
  let mayBeStruck: ReportBlocks['mayBeStruck'] = [];
  let parts: Part[] = [];
  let lines: Line[];
  let fallback: string | undefined;
  let language = lang as string | undefined;
  if (page !== undefined) {
    const identified = materializeIds(page);
    if (!identified.ok) return refuse('content.report', 'is not a readable Page Spec');
    const spec = identified.spec as Record<string, unknown>;
    const meta = isPlainObject(spec.meta) ? spec.meta : {};
    if (typeof meta.title === 'string') fallback = meta.title;
    // A Page Spec states `locale`; `lang` is still read from one that says that.
    // A tag the deck would refuse is the page's problem, not a reason to lose the outline.
    const stated = meta.locale ?? meta.lang;
    if (language === undefined && typeof stated === 'string' && LOCALE_PATTERN.test(stated))
      language = stated;
    lines = pageLines(spec, language);
  } else {
    try {
      ({ lines, parts, unclosed, mayBeStruck = [] } = markdownLines(report as string));
    } catch (error) {
      if (!(error instanceof ReportTooCostly)) throw error;
      return refuse('content.report', error.message);
    }
  }
  // Task boxes and alert tags are said in the deck's language.
  lines = lines.map((line) =>
    line.label === undefined
      ? line
      : { ...line, text: `${wordsFor(language)[line.label]}: ${line.text}` },
  );

  const named = title as string | undefined;
  const parsed = toReport(lines, named ?? fallback, language);
  if (named !== undefined) {
    parsed.title = named;
    const heading = parsed.titled;
    if (heading !== undefined && heading.text !== named) {
      parts.push({ kind: 'title', line: heading.line, words: firstWords(heading.text) });
    }
  }
  if (parsed.sections.length === 0) return refuse('content.report', 'holds no readable text');
  const seconds = Math.round(durationMinutes * 60);
  if (parsed.sections.length > LIMIT.sections || parsed.sections.length * 2 > seconds) {
    return refuse(
      'content.report',
      `has ${parsed.sections.length} sections, too many for one talk; outline one part at a time`,
    );
  }
  const { spec, omitted, cut } = build(
    parsed,
    seconds,
    reportRef as string,
    theme as string | undefined,
  );
  const validated = validateDeck(spec);
  const all = [...parts, ...cut].sort((a, b) => a.line - b.line);
  const warnings =
    omitted.length === 0 && all.length === 0 ? [] : [omissionWarning(omitted, all, listOmitted)];
  if (mayBeStruck.length > 0) warnings.unshift(struckWarning(mayBeStruck));
  if (unclosed !== undefined) warnings.unshift(unclosedWarning(unclosed));
  return {
    ok: validated.ok,
    diagnostics: [...warnings, ...oneGlyphWarning(validated.diagnostics)].slice(
      0,
      LIMIT.diagnostics,
    ),
    spec,
  };
}
