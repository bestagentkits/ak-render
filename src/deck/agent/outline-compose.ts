/**
 * `deck-outline`: a talk outline from a long report, offline and repeatable.
 * Sections come from headings, slide text and notes are excerpts of the report
 * (nothing is written for the author), every slide names the headings it came
 * from, and the slide times add up to the requested duration exactly.
 */

import { type Diagnostic, DiagnosticBag } from '../../diagnostics.js';
import { isRenderError } from '../../errors.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import { materializeIds } from '../../spec/block-identity.js';
import { parseSpec } from '../../spec/parse.js';
import { DECK_LIMITS } from '../schema.js';
import { validateDeck } from '../validate.js';

export const DECK_OUTLINE_INTENT = 'deck-outline';

export const DECK_OUTLINE_FIELDS = [
  'report',
  'durationMinutes',
  'title',
  'reportRef',
  'lang',
  'theme',
];

const LIMIT = {
  reportChars: 1_000_000,
  sections: 80,
  contentSlides: 90,
  secondsPerSlide: 90,
  bullets: 5,
  bulletChars: 90,
  titleChars: 70,
  noteChars: 900,
  agendaItems: 8,
  diagnostics: 10,
} as const;

const WORDS = {
  en: { agenda: 'Agenda', closing: 'Summary', more: 'More' },
  vi: { agenda: 'Nội dung', closing: 'Tổng kết', more: 'Và các phần khác' },
} as const;

interface Section {
  title: string;
  ref: string;
  points: string[];
  words: number;
}

interface Report {
  title: string;
  lang?: string;
  sections: Section[];
}

/** Headings (`level` 1 to 6) and prose or list items (`level` 0), in order. */
interface Line {
  level: number;
  text: string;
  ref?: string;
}

const plain = (text: string): string =>
  text
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<[^<>]*>/gu, '')
    .replace(/[*_`~]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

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
    .replace(/[^\p{L}\p{M}\p{N} -]/gu, '')
    .trim()
    .replace(/ /gu, '-');

const wordsIn = (text: string) => text.split(/\s+/u).filter(Boolean).length;

const HEADING = /^(#{1,6})[ \t]+(\S.*)$/u;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+(\S.*)$/u;
const FENCE = /^[ \t]*(```|~~~)/u;
const BREAK = /^[ \t]*(?:\||---|===)/u;

function markdownLines(source: string): Line[] {
  const out: Line[] = [];
  const slugs = new Map<string, number>();
  let paragraph: string[] = [];
  let fenced = false;
  const flush = () => {
    const text = plain(paragraph.join(' '));
    if (text !== '') out.push({ level: 0, text });
    paragraph = [];
  };
  for (const raw of source.split(/\r?\n/u)) {
    if (FENCE.test(raw)) {
      flush();
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const heading = HEADING.exec(raw);
    const item = LIST_ITEM.exec(raw);
    if (heading !== null) {
      flush();
      const text = plain((heading[2] as string).replace(/[ \t]#+[ \t]*$/u, ''));
      const slug = slugOf(text);
      const seen = slugs.get(slug) ?? 0;
      slugs.set(slug, seen + 1);
      out.push({
        level: (heading[1] as string).length,
        text,
        ref: seen ? `${slug}-${seen}` : slug,
      });
    } else if (item !== null) {
      flush();
      paragraph = [item[1] as string];
    } else if (raw.trim() === '' || BREAK.test(raw)) flush();
    else paragraph.push(raw.replace(/^[ \t]*>[ \t]?/u, ''));
  }
  flush();
  return out;
}

const PROSE_KEYS = ['title', 'text', 'summary', 'body', 'items'];

/** The same lines from a Page Spec: titled sections and headings, then prose. */
function pageLines(spec: Record<string, unknown>): Line[] {
  const out: Line[] = [];
  const say = (value: string) => {
    const text = plain(value);
    if (text !== '') out.push({ level: 0, text });
  };
  const prose = (value: unknown): void => {
    if (typeof value === 'string') say(value);
    else if (Array.isArray(value)) {
      // Typed inline spans are one sentence, not one point each.
      const spans = value.every(
        (span) => isPlainObject(span) && typeof span.text === 'string' && 'marks' in span,
      );
      if (spans) say(value.map((span) => (span as { text: string }).text).join(''));
      else for (const item of value) prose(item);
    } else if (isPlainObject(value)) {
      for (const key of PROSE_KEYS) prose(value[key]);
    }
  };
  const walk = (blocks: unknown, depth: number): void => {
    if (!Array.isArray(blocks)) return;
    for (const block of blocks) {
      if (!isPlainObject(block)) continue;
      const titled = block.type === 'section' || block.type === 'heading';
      const title = titled ? (block.title ?? block.text) : undefined;
      if (typeof title === 'string') {
        const level = typeof block.level === 'number' ? block.level : depth;
        out.push({ level, text: plain(title), ref: String(block.id) });
        for (const key of ['summary', 'body', 'items']) prose(block[key]);
      } else prose(block);
      walk(block.blocks, depth + 1);
    }
  };
  walk(spec.blocks, 2);
  return out;
}

function toReport(lines: Line[], fallback: string, lang: string | undefined): Report {
  const headings = lines.filter((line) => line.level > 0);
  const tops = headings.filter((line) => line.level === 1);
  // A single leading top heading names the document rather than a section.
  const titled = tops.length === 1 && headings[0] === tops[0] ? tops[0] : undefined;
  const level = Math.min(6, ...headings.filter((h) => h !== titled).map((h) => h.level));
  const sections: Section[] = [];
  let current: Section | undefined;
  const open = (title: string, ref: string) => {
    current = { title, ref, points: [], words: 0 };
    sections.push(current);
    return current;
  };
  for (const line of lines) {
    if (line === titled) continue;
    if (line.level === level) {
      open(line.text, line.ref as string);
      continue;
    }
    const section = current ?? open(titled?.text ?? fallback, titled?.ref ?? '');
    section.points.push(line.text);
    section.words += wordsIn(line.text);
  }
  return {
    title: titled?.text ?? fallback,
    ...(lang === undefined ? {} : { lang }),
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

/** The first sentence of a passage, for a bullet. */
const sentence = (text: string) => /^.*?[.!?…](?=\s|$)/u.exec(text)?.[0] ?? text;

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

function build(
  report: Report,
  seconds: number,
  reportRef: string,
  theme: string | undefined,
): Record<string, JsonValue> {
  const words = WORDS[report.lang?.startsWith('vi') === true ? 'vi' : 'en'];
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
    ref: section.ref === '' ? reportRef : `${reportRef}#${section.ref}`,
    label: clip(section.title, DECK_LIMITS.maxLabel),
  });
  const heading = (value: string) => clip(value, LIMIT.titleChars);

  const content = sections.flatMap((section, i) => {
    const n = counts[i] as number;
    const durations = share(times[i] as number, Array<number>(n).fill(1), 1);
    const per = Math.ceil(section.points.length / n);
    return durations.map((duration, part) => {
      const points = section.points.slice(part * per, (part + 1) * per);
      const id = slideId(taken, section.title);
      const notes = clip(points.join('\n'), LIMIT.noteChars);
      const bullets = points
        .slice(0, LIMIT.bullets)
        .map((point) => clip(sentence(point), LIMIT.bulletChars));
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
  });

  const names = sections.map((section) => heading(section.title));
  const listed =
    names.length > LIMIT.agendaItems
      ? [...names.slice(0, LIMIT.agendaItems - 1), words.more]
      : names;
  const sources = sections.slice(0, DECK_LIMITS.maxSources).map(source);
  return {
    kind: 'deck',
    version: 1,
    meta: { title: report.title, ...(report.lang === undefined ? {} : { lang: report.lang }) },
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
  const bag = new DiagnosticBag();
  const refuse = (path: string, message: string): DeckOutlineResult => {
    bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message });
    return { ok: false, diagnostics: bag.list() };
  };
  if (!isPlainObject(input)) return refuse('content', 'must be an object');
  const unknown = Object.keys(input).find((key) => !DECK_OUTLINE_FIELDS.includes(key));
  if (unknown !== undefined) return refuse('content', `unknown field "${unknown.slice(0, 40)}"`);
  const { report, durationMinutes = 20, title, reportRef = 'report', lang, theme } = input;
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
  else if (typeof report !== 'string' || report.length > LIMIT.reportChars) {
    return refuse('content.report', `needs Markdown of at most ${LIMIT.reportChars} characters`);
  } else if (/^\s*(\{|version\s*:)/u.test(report)) {
    try {
      const value = parseSpec(report);
      if (isPlainObject(value) && Array.isArray(value.blocks)) page = value;
    } catch (error) {
      if (!isRenderError(error)) throw error;
      return refuse('content.report', error.message);
    }
  }
  let lines: Line[];
  let fallback = 'Untitled';
  let language = lang as string | undefined;
  if (page !== undefined) {
    const identified = materializeIds(page);
    if (!identified.ok) return refuse('content.report', 'is not a readable Page Spec');
    const spec = identified.spec as Record<string, unknown>;
    const meta = isPlainObject(spec.meta) ? spec.meta : {};
    if (typeof meta.title === 'string') fallback = meta.title;
    if (language === undefined && typeof meta.lang === 'string') language = meta.lang;
    lines = pageLines(spec);
  } else lines = markdownLines(report as string);

  const named = title as string | undefined;
  const parsed = toReport(lines, named ?? fallback, language);
  if (named !== undefined) parsed.title = named;
  if (parsed.sections.length === 0) return refuse('content.report', 'holds no readable text');
  const seconds = Math.round(durationMinutes * 60);
  if (parsed.sections.length > LIMIT.sections || parsed.sections.length * 2 > seconds) {
    return refuse(
      'content.report',
      `has ${parsed.sections.length} sections, too many for one talk; outline one part at a time`,
    );
  }
  const spec = build(parsed, seconds, reportRef as string, theme as string | undefined);
  const validated = validateDeck(spec);
  return {
    ok: validated.ok,
    diagnostics: validated.diagnostics.slice(0, LIMIT.diagnostics),
    spec,
  };
}
