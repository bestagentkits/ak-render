/** The classes of edit a grant allows, and which one each change needs. */
import { ASPECT_FIELDS } from '../../design/commands/aspects.js';
import { linkSpans, styleRuns } from '../../design/run-links.js';
import type { TextRun } from '../../design/types.js';
import { canonicalStringify, type JsonValue } from '../../json.js';

export type EditClass = 'content' | 'style' | 'geometry';
export const EDIT_CLASSES: readonly EditClass[] = ['content', 'style', 'geometry'];

export interface Rejection {
  /** Position in the commands, when one command is the reason. */
  op?: number;
  objectId?: string;
  reason:
    | 'outside-grant'
    | 'class'
    | 'shared'
    | 'indirect'
    | 'covers'
    | 'locked'
    | 'not-allowed'
    | 'too-large';
  message: string;
}

/** The class of a field an agent may set, or undefined when it may not. */
export const classOfField = (field: string): EditClass | undefined =>
  EDIT_CLASSES.find((name) => ASPECT_FIELDS[name].includes(field));

/** The classes a change of text runs belongs to: links are content, the rest style. */
export function runClasses(before: unknown, after: unknown): EditClass[] {
  const runs = (value: unknown) => (Array.isArray(value) ? (value as TextRun[]) : []);
  const differs = (part: (list: TextRun[]) => unknown) =>
    canonicalStringify((part(runs(before)) ?? []) as JsonValue) !==
    canonicalStringify((part(runs(after)) ?? []) as JsonValue);
  return [
    ...(differs((list) => linkSpans(list)) ? (['content'] as const) : []),
    ...(differs((list) => styleRuns(list)) ? (['style'] as const) : []),
  ];
}
