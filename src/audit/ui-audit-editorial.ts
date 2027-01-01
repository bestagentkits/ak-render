/**
 * The structural rules of the editorial rubric: what the compiled markup and
 * the resolved IR say about a page's editorial hierarchy, before any browser
 * measures it. Like the quick preset that runs them, they import nothing
 * Node-only, so the remote Worker applies them too.
 *
 * Stories are read from the markup (so a compiled page given as HTML is judged
 * the same way); where a block sits (its layout region, or behind a control)
 * comes from the IR and is judged only when the audit compiled the spec.
 */

import type { IrDocument, IrNode } from '../ir.js';
import { type UiFinding, uiFinding } from './ui-audit-report.js';

/** Characters a headline of each prominence carries before it reads as a paragraph. */
export const HEADLINE_LIMITS: Readonly<Record<string, number>> = {
  lead: 110,
  feature: 90,
  brief: 72,
};

/** The page h1 (a masthead name or page title) reads as a sentence past this. */
export const H1_LIMIT = 60;

/** A run of this many stories with one prominence and treatment reads as a grid. */
export const UNIFORM_RUN = 4;

/** Secondary words over lead words above which the secondary column outweighs the lead. */
export const SECONDARY_RATIO = 1.5;

/** Below this many secondary words the ratio is not judged. */
export const SECONDARY_MIN_WORDS = 120;

/** Share of story words behind closed controls that buries the page's content. */
export const HIDDEN_SHARE = 0.5;

/** Blocks that show only their first item until a reader acts. */
const COLLAPSING = new Set(['accordion', 'tabs', 'carousel']);

interface Located {
  nodeId?: string;
  path: string;
  blockType?: string;
}

/** Where a markup position is: the innermost block that opened before it. */
export type MarkupLocator = (index: number) => Located;

interface Story {
  /** Markup position just inside the story's opening tag. */
  index: number;
  nodeId?: string;
  prominence: string;
  title: string;
  attributed: boolean;
  linked: boolean;
  image: boolean;
  words: number;
}

function plainText(html: string): string {
  return html
    .replace(/<[^<>]*>/gu, ' ')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&amp;/gu, '&')
    .replace(/\s+/gu, ' ')
    .trim();
}

function wordCount(text: string): number {
  return text === '' ? 0 : text.split(' ').length;
}

/** Lowercased letters and digits only, for comparing headlines. */
function normalized(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"<>]*)"`, 'u').exec(tag)?.[1];
}

/**
 * At most this many stories are read. A front page holds tens; the cap keeps a
 * pathological page from making the scan, and the report, grow without bound.
 */
export const MAX_STORIES = 2000;

/** At most this many characters of a story's body are read. */
export const MAX_STORY_BODY = 65_536;

/** ASCII-only lowercase, so every index still lines up with the original. */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]+/gu, (run) => run.toLowerCase());
}

/**
 * The end of the opening tag that starts at `at`: the index just past its `>`,
 * or -1 when a `<` (or the end) comes first. It reads no further than the next
 * `<`, so scanning every tag of a page reads each character once.
 */
function tagEnd(text: string, at: number): number {
  for (let index = at + 1; index < text.length; index += 1) {
    const char = text.charCodeAt(index);
    if (char === 62 /* > */) return index + 1;
    if (char === 60 /* < */) return -1;
  }
  return -1;
}

/** True when `name` at `at` is a whole tag name, as `\b` would judge it. */
function wholeName(text: string, at: number, name: string): boolean {
  return !/\w/u.test(text[at + name.length] ?? '');
}

/**
 * Where the next `needle` at or after `from` is, remembering the last answer:
 * callers ask with increasing `from`, so the whole page is searched once.
 */
function forwardFinder(text: string, needle: string): (from: number) => number {
  let found = -2;
  return (from) => {
    if (found === -1) return -1;
    if (found < from) found = text.indexOf(needle, from);
    return found;
  };
}

/** A story headline opens as `<h2>`, or as `<h3>` inside a titled section. */
const STORY_TITLE = /<h([23]) class="ak-story-title"/gu;

/** The story title: the text of the first complete story headline. */
function storyTitle(body: string): string {
  for (const match of body.matchAll(STORY_TITLE)) {
    const end = tagEnd(body, match.index);
    if (end === -1) continue;
    const close = body.indexOf(`</h${match[1]}>`, end);
    return close === -1 ? '' : body.slice(end, close);
  }
  return '';
}

/**
 * Every story the markup holds, in reading order, up to `MAX_STORIES`. Stories
 * never nest: a story ends at its `</article>` or where the next `<article`
 * opens, whichever comes first, as an unclosed element does in a browser. One
 * forward scan, so unclosed markup costs no more than closed markup.
 */
function readStories(markup: string): Story[] {
  const stories: Story[] = [];
  const nextClose = forwardFinder(markup, '</article>');
  let at = markup.indexOf('<article');
  while (at !== -1 && stories.length < MAX_STORIES) {
    const next = markup.indexOf('<article', at + 1);
    const end = wholeName(markup, at, '<article') ? tagEnd(markup, at) : -1;
    const tag = end === -1 ? '' : markup.slice(at, end);
    if (end !== -1 && /\sclass="[^"]*\bak-story\b/u.test(tag)) {
      const close = nextClose(end);
      const stop = Math.min(
        close === -1 ? markup.length : close,
        next === -1 ? markup.length : next,
        end + MAX_STORY_BODY,
      );
      const body = markup.slice(end, stop);
      const nodeId = attribute(tag, 'data-ak-id');
      stories.push({
        // Past the opening tag, so the story's own data-ak-id locates it.
        index: end,
        ...(nodeId === undefined ? {} : { nodeId }),
        prominence: attribute(tag, 'data-prominence') ?? 'feature',
        title: plainText(storyTitle(body)),
        attributed: body.includes('class="ak-story-meta"'),
        linked: /<h[23] class="ak-story-title"[^<>]*><a\s/u.test(body),
        image: body.includes('class="ak-story-photo"'),
        words: wordCount(plainText(body)),
      });
    }
    at = next;
  }
  return stories;
}

/**
 * Every complete h1, in order. A forward scan: once no `</h1>` follows, no
 * later h1 can close either, so the scan stops there.
 */
function readH1s(markup: string): { index: number; text: string }[] {
  const lower = asciiLower(markup);
  const h1s: { index: number; text: string }[] = [];
  let at = lower.indexOf('<h1');
  while (at !== -1) {
    const end = wholeName(lower, at, '<h1') ? tagEnd(lower, at) : -1;
    if (end === -1) {
      at = lower.indexOf('<h1', at + 1);
      continue;
    }
    const close = lower.indexOf('</h1>', end);
    if (close === -1) break;
    h1s.push({ index: at, text: plainText(markup.slice(end, close)) });
    at = lower.indexOf('<h1', close + 5);
  }
  return h1s;
}

/** IR facts about where a block sits; empty without IR. */
interface Placement {
  /** The editorial-layout that holds the block, and its region. */
  region?: { layout: IrNode; slot: string };
  /** The control the block is hidden behind until a reader acts. */
  collapsedBy?: IrNode;
}

function placements(ir: IrDocument | undefined): (id: string | undefined) => Placement {
  const nodes = new Map((ir?.nodes ?? []).map((node) => [node.id, node]));
  const slotOf = (parent: IrNode, childId: string): string | undefined =>
    Object.entries(parent.slots ?? {}).find(([, ids]) => ids.includes(childId))?.[0];
  return (id) => {
    const placement: Placement = {};
    let child = id === undefined ? undefined : nodes.get(id);
    for (
      let parent = nodes.get(child?.parentId ?? '');
      child !== undefined && parent !== undefined;
    ) {
      const slot = slotOf(parent, child.id);
      if (
        placement.region === undefined &&
        parent.type === 'editorial-layout' &&
        slot !== undefined
      ) {
        placement.region = { layout: parent, slot };
      }
      const item = /^items\[(\d+)\]/u.exec(slot ?? '')?.[1];
      if (COLLAPSING.has(parent.type) && item !== undefined && item !== '0') {
        placement.collapsedBy = parent;
      }
      child = parent;
      parent = nodes.get(parent.parentId ?? '');
    }
    return placement;
  };
}

function h1Findings(markup: string, stories: readonly Story[], locate: MarkupLocator): UiFinding[] {
  const h1s = readH1s(markup);
  if (h1s.length !== 1) {
    return [
      uiFinding('editorial/duplicate-h1', {
        message:
          h1s.length === 0
            ? 'the page has no h1, so it has no title a reader or a screen reader can find'
            : `the page has ${h1s.length} h1 headings; a page has one title`,
        ...(h1s[1] === undefined ? { path: locate(0).path } : locate(h1s[1].index)),
        evidence: `h1=${h1s.length}`,
      }),
    ];
  }
  const [h1] = h1s;
  if (h1 === undefined) return [];
  const findings: UiFinding[] = [];
  const twin = stories.find(
    (story) => story.title !== '' && normalized(story.title) === normalized(h1.text),
  );
  if (twin !== undefined) {
    findings.push(
      uiFinding('editorial/duplicate-h1', {
        severity: 'warning',
        message: `the page h1 repeats the headline "${twin.title.slice(0, 60)}", so the title says nothing the story does not`,
        ...locate(twin.index),
        evidence: `h1="${h1.text.slice(0, 80)}" story=${twin.nodeId ?? 'html'}`,
      }),
    );
  }
  const length = [...h1.text].length;
  if (length > H1_LIMIT) {
    findings.push(
      uiFinding('editorial/long-headline', {
        message: `the page h1 is ${length} characters, longer than ${H1_LIMIT}`,
        ...locate(h1.index),
        evidence: `h1 length=${length} limit=${H1_LIMIT}`,
      }),
    );
  }
  return findings;
}

function leadFindings(stories: readonly Story[], locate: MarkupLocator): UiFinding[] {
  if (stories.length < 2) return [];
  const leads = stories.filter((story) => story.prominence === 'lead');
  const first = stories[0];
  if (leads.length === 0 && first !== undefined) {
    return [
      uiFinding('editorial/lead-prominence', {
        message: `${stories.length} stories and none is the lead, so the page has no front-page story`,
        ...locate(first.index),
        evidence: `stories=${stories.length} leads=0`,
      }),
    ];
  }
  if (leads.length > 1) {
    const second = leads[1] as Story;
    return [
      uiFinding('editorial/lead-prominence', {
        message: `${leads.length} stories are marked lead; they compete for the top of the page`,
        ...locate(second.index),
        evidence: `stories=${stories.length} leads=${leads.length}`,
      }),
    ];
  }
  const lead = leads[0];
  const position = lead === undefined ? 0 : stories.indexOf(lead);
  if (lead !== undefined && position > 0) {
    return [
      uiFinding('editorial/lead-prominence', {
        message: `the lead story is story ${position + 1} in reading order; ${position} story(ies) come before it`,
        ...locate(lead.index),
        evidence: `lead position=${position + 1} stories=${stories.length}`,
      }),
    ];
  }
  return [];
}

function headlineFindings(stories: readonly Story[], locate: MarkupLocator): UiFinding[] {
  return stories.flatMap((story) => {
    const limit = HEADLINE_LIMITS[story.prominence] ?? HEADLINE_LIMITS.feature ?? 90;
    const length = [...story.title].length;
    if (length <= limit) return [];
    return [
      uiFinding('editorial/long-headline', {
        message: `a ${story.prominence} headline of ${length} characters, longer than ${limit}`,
        ...locate(story.index),
        evidence: `prominence=${story.prominence} length=${length} limit=${limit}`,
      }),
    ];
  });
}

function uniformFindings(stories: readonly Story[], locate: MarkupLocator): UiFinding[] {
  const findings: UiFinding[] = [];
  let start = 0;
  for (let at = 1; at <= stories.length; at += 1) {
    const head = stories[start];
    const next = stories[at];
    const same =
      head !== undefined &&
      next !== undefined &&
      next.prominence === head.prominence &&
      next.image === head.image;
    if (same) continue;
    const run = at - start;
    if (head !== undefined && run >= UNIFORM_RUN) {
      findings.push(
        uiFinding('editorial/uniform-weight', {
          message: `${run} ${head.prominence} stories in a row, ${head.image ? 'each with' : 'none with'} a photo: every one carries the same weight`,
          ...locate(head.index),
          evidence: `run=${run} prominence=${head.prominence} photo=${head.image} threshold=${UNIFORM_RUN}`,
        }),
      );
    }
    start = at;
  }
  return findings;
}

function attributionFindings(stories: readonly Story[], locate: MarkupLocator): UiFinding[] {
  return stories
    .filter((story) => story.linked && !story.attributed)
    .map((story) =>
      uiFinding('editorial/reference-visibility', {
        message:
          'the story is attributed only by its headline link; no source or byline is shown, and print loses the link',
        ...locate(story.index),
        evidence: `link=true source=false`,
      }),
    );
}

function placementFindings(
  stories: readonly Story[],
  ir: IrDocument,
  locate: MarkupLocator,
): UiFinding[] {
  const place = placements(ir);
  const findings: UiFinding[] = [];

  // Lead against secondary, per editorial-layout.
  const regions = new Map<IrNode, Record<string, number>>();
  for (const story of stories) {
    const region = place(story.nodeId).region;
    if (region === undefined) continue;
    const words = regions.get(region.layout) ?? {};
    words[region.slot] = (words[region.slot] ?? 0) + story.words;
    regions.set(region.layout, words);
  }
  for (const [layout, words] of regions) {
    // With a rail the secondary blocks run under the lead, in one column.
    if ((layout.slots?.rail ?? []).length > 0) continue;
    const lead = words.lead ?? 0;
    const secondary = words.secondary ?? 0;
    if (secondary < SECONDARY_MIN_WORDS || secondary <= lead * SECONDARY_RATIO) continue;
    findings.push(
      uiFinding('editorial/secondary-density', {
        message: `the secondary column holds ${secondary} words of stories against ${lead} in the lead`,
        nodeId: layout.id,
        path: layout.path,
        blockType: layout.type,
        evidence: `lead words=${lead} secondary words=${secondary} ratio limit=${SECONDARY_RATIO}`,
      }),
    );
  }

  // Content behind a control.
  const total = stories.reduce((sum, story) => sum + story.words, 0);
  let hidden = 0;
  let firstHidden: Story | undefined;
  for (const story of stories) {
    const by = place(story.nodeId).collapsedBy;
    if (by === undefined) continue;
    hidden += story.words;
    firstHidden ??= story;
    if (story.prominence === 'lead') {
      findings.push(
        uiFinding('editorial/hidden-primary', {
          message: `the lead story is inside a later ${by.type} item, hidden until a reader opens it`,
          ...locate(story.index),
          evidence: `prominence=lead container=${by.type} container-path=${by.path}`,
        }),
      );
    }
  }
  const leadHidden = findings.some((finding) => finding.rule === 'editorial/hidden-primary');
  if (
    !leadHidden &&
    firstHidden !== undefined &&
    stories.length >= 3 &&
    hidden >= total * HIDDEN_SHARE
  ) {
    findings.push(
      uiFinding('editorial/hidden-primary', {
        message: `${Math.round((hidden / total) * 100)}% of the story text is behind closed accordion sections, later tabs or slides`,
        ...locate(firstHidden.index),
        evidence: `hidden words=${hidden} total words=${total} share limit=${HIDDEN_SHARE}`,
      }),
    );
  }

  // References behind a control.
  for (const node of ir.nodes) {
    if (node.type !== 'references') continue;
    const by = place(node.id).collapsedBy;
    if (by === undefined) continue;
    findings.push(
      uiFinding('editorial/reference-visibility', {
        severity: 'warning',
        message: `the references list is inside a later ${by.type} item, hidden until a reader opens it`,
        nodeId: node.id,
        path: node.path,
        blockType: node.type,
        evidence: `container=${by.type} container-path=${by.path}`,
      }),
    );
  }
  return findings;
}

/**
 * The editorial rubric's structural findings for compiled markup (scripts and
 * styles already emptied), with block placement judged when the IR is known.
 */
export function editorialStructuralFindings(
  markup: string,
  ir: IrDocument | undefined,
  locate: MarkupLocator,
): UiFinding[] {
  const stories = readStories(markup);
  return [
    ...h1Findings(markup, stories, locate),
    ...leadFindings(stories, locate),
    ...headlineFindings(stories, locate),
    ...uniformFindings(stories, locate),
    ...attributionFindings(stories, locate),
    ...(ir === undefined ? [] : placementFindings(stories, ir, locate)),
  ];
}
