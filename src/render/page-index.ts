/**
 * The page index: the sections and entries a reader can be sent to, read from
 * the IR in one pass. The outline and the in-page links both take their names
 * from it, so they cannot disagree about what an id points at.
 */

import { inlinePlainText } from '../inline-text.js';
import type { IrDocument, IrNode } from '../ir.js';
import { type EntryStatus, entryStatuses } from './annotations.js';
import { sectionAnchor } from './block-helpers.js';
import { entrySignals, type Signal } from './signals.js';

/** A titled, always-visible section that is a direct child of the page root. */
export interface PageSection {
  id: string;
  /** Position among the indexed sections, from 1. */
  ordinal: number;
  title: string;
  /** Element id of the section. */
  anchor: string;
  /** Entries anywhere inside the section. */
  entryCount: number;
}

/** A story, or a card with a title. */
export interface PageEntry {
  id: string;
  type: 'story' | 'card';
  /** Element id of the entry's headline. */
  anchor: string;
  headline: string;
  /** Ordinal of the indexed section that holds the entry, when one does. */
  sectionOrdinal?: number;
  /** The statuses the author stated. */
  status: EntryStatus[];
  /** The signals a story states, in the order written. */
  signals: Signal[];
  /** Words in the entry's own text and notes, its blocks left out. */
  wordCount: number;
}

export interface PageIndex {
  sections: PageSection[];
  entries: PageEntry[];
}

/** The props an entry's words are counted from. */
const ENTRY_TEXT = ['title', 'summary', 'body', 'text', 'why', 'caveat'] as const;

/** Element id of an entry's headline. */
const entryAnchor = (id: string): string => `${id}-title`;

function words(node: IrNode): number {
  return ENTRY_TEXT.reduce(
    (sum, key) => sum + (inlinePlainText(node.props[key])?.match(/\S+/gu)?.length ?? 0),
    0,
  );
}

function indexedTitle(node: IrNode): string | undefined {
  // A section behind visibleWhen can be hidden, so a link to it could go nowhere.
  if (node.type !== 'section' || node.when !== undefined) return undefined;
  const title = node.props.title;
  return typeof title === 'string' && title.trim() !== '' ? title : undefined;
}

export function pageIndex(ir: IrDocument): PageIndex {
  const sections: PageSection[] = [];
  const entries: PageEntry[] = [];
  // Node id to the section holding it. The IR is depth-first, so a parent is read first.
  const within = new Map<string, PageSection>();
  for (const node of ir.nodes) {
    let section = node.parentId === null ? undefined : within.get(node.parentId);
    const title = node.parentId === ir.rootId ? indexedTitle(node) : undefined;
    if (title !== undefined) {
      section = {
        id: node.id,
        ordinal: sections.length + 1,
        title,
        anchor: sectionAnchor(node.id),
        entryCount: 0,
      };
      sections.push(section);
    }
    if (section !== undefined) within.set(node.id, section);
    if (node.type !== 'story' && node.type !== 'card') continue;
    const headline = inlinePlainText(node.props.title) ?? '';
    if (headline === '') continue;
    entries.push({
      id: node.id,
      type: node.type,
      anchor: entryAnchor(node.id),
      headline,
      ...(section === undefined ? {} : { sectionOrdinal: section.ordinal }),
      status: entryStatuses(node.props.status),
      signals: entrySignals(node.props.signals),
      wordCount: words(node),
    });
    if (section !== undefined) section.entryCount += 1;
  }
  return { sections, entries };
}
