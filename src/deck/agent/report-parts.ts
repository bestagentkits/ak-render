/** What reading a report yields, and what it says was left out. Lines count from 1. */

export type PartKind =
  | 'front matter'
  | 'comment'
  | 'script'
  | 'style'
  | 'hidden content'
  | 'code'
  | 'table'
  | 'image'
  | 'footnote'
  | 'link definition'
  | 'html'
  | 'title'
  | 'text cut from the notes';

/** Something of the report the deck does not carry. */
export interface Part {
  kind: PartKind;
  line: number;
  endLine?: number;
  /** Its first words; never given for what the report hides. */
  words?: string;
}

export interface Unclosed {
  kind: 'comment' | 'code fence' | 'hidden element' | 'front matter';
  line: number;
  /** Headings inside an unclosed code fence, which never reached the deck. */
  swallowed: string[];
}

export interface TextBlock {
  /** 1 to 6 for a heading, 0 for prose and list items. */
  level: number;
  text: string;
  line: number;
  /** The last line of a passage that runs over several. */
  endLine?: number;
}

export interface ReportBlocks {
  blocks: TextBlock[];
  parts: Part[];
  unclosed?: Unclosed;
}

export function firstWords(text: string): string {
  const words = text.slice(0, 400).split(/\s+/u).filter(Boolean).slice(0, 8).join(' ');
  return [...words].slice(0, 60).join('');
}
