/**
 * The compact, id-level view of a deck that agents read and address: one entry
 * per slide, object and group, and the `/slides/@<id>/objects/@<id>` pointer
 * form used by patches. Tolerates a deck that does not validate.
 */

import { isPlainObject, type JsonValue } from '../json.js';
import { deckIds } from './identity.js';
import type { DeckDocument } from './types.js';

export interface DeckNode {
  block: Record<string, JsonValue> & { id: string; type: string };
  /** The slide, for an object or a group. */
  parent?: string;
  /** The node as written, which is what a read returns. */
  value: Record<string, JsonValue>;
}

export interface DeckOutlineEntry {
  key: string;
  type: string;
  text?: string;
  in?: string;
  layout?: string;
  seconds?: number;
  step?: number;
  locks?: string[];
  hidden?: boolean;
}

const TEXT_CHARS = 60;

type Raw = Record<string, unknown>;

const records = (value: unknown): Raw[] =>
  Array.isArray(value) ? (value.filter(isPlainObject) as Raw[]) : [];

/** Slides with their derived ids, or none when the shape is not a deck's. */
function identified(spec: unknown) {
  if (!isPlainObject(spec)) return [];
  const slides = records(spec.slides);
  const ids = deckIds({
    slides: slides.map((slide) => ({ ...slide, objects: records(slide.objects) })),
  } as unknown as DeckDocument);
  return slides.map((slide, i) => ({
    slide,
    id: ids.slides[i] as string,
    objects: records(slide.objects).map((object, j) => ({
      object,
      id: ids.objects[i]?.[j] as string,
    })),
  }));
}

export function deckNodes(spec: unknown): DeckNode[] {
  const out: DeckNode[] = [];
  const push = (id: string, type: string, raw: Raw, parent?: string) => {
    const value = raw as Record<string, JsonValue>;
    out.push({
      block: { ...value, id, type },
      value,
      ...(parent === undefined ? {} : { parent }),
    });
  };
  for (const { slide, id, objects } of identified(spec)) {
    push(id, 'slide', slide);
    for (const entry of objects) push(entry.id, String(entry.object.type), entry.object, id);
    for (const group of records(slide.groups)) push(String(group.id), 'group', group, id);
  }
  return out;
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const parts = value.map((item) =>
    typeof item === 'string' ? item : isPlainObject(item) ? textOf(item.text) : undefined,
  );
  return parts.every((part) => part !== undefined) ? parts.join(' ') : undefined;
}

const short = (text: string) =>
  text.length > TEXT_CHARS ? `${text.slice(0, TEXT_CHARS - 1)}…` : text;

/** Ids, layout, title, duration and lock flags; never notes, sources or data. */
export function deckOutline(spec: unknown): DeckOutlineEntry[] {
  const out: DeckOutlineEntry[] = [];
  for (const { slide, id, objects } of identified(spec)) {
    const titled =
      objects.find((entry) => entry.object.slot === 'title') ??
      objects.find((entry) => entry.object.type === 'text');
    const title = textOf(titled?.object.text ?? titled?.object.items);
    out.push({
      key: id,
      type: 'slide',
      ...(typeof slide.layout === 'string' ? { layout: slide.layout } : {}),
      ...(title === undefined ? {} : { text: short(title) }),
      ...(typeof slide.duration === 'number' ? { seconds: slide.duration } : {}),
      ...(slide.hidden === true ? { hidden: true } : {}),
    });
    for (const { object, id: key } of objects) {
      const text = textOf(object.text ?? object.items ?? object.title);
      out.push({
        key,
        type: String(object.type),
        in: id,
        ...(text === undefined ? {} : { text: short(text) }),
        ...(typeof object.step === 'number' && object.step > 0 ? { step: object.step } : {}),
        ...(Array.isArray(object.locks) && object.locks.length > 0
          ? { locks: object.locks.map(String) }
          : {}),
        ...(object.hidden === true ? { hidden: true } : {}),
      });
    }
  }
  return out;
}

const LISTS: Record<string, string> = { objects: 'object', groups: 'group' };

export type ResolvedSegments =
  | { segments: string[]; named: string[] }
  | { missing: string; kind: string; known: string[] };

/**
 * `['slides', '@a', 'objects', '@b', 'text']` with the ids turned into indexes.
 * `named` lists the slide and the object or group reached; `missing` names an
 * id that is not there.
 */
export function resolveDeckSegments(spec: unknown, segments: readonly string[]): ResolvedSegments {
  const out = [...segments];
  const named: string[] = [];
  const [root, slideRef, list, ref] = segments;
  if (root !== 'slides' || slideRef === undefined) return { segments: out, named };
  const slides = identified(spec);
  let index = Number(slideRef);
  if (slideRef.startsWith('@')) {
    index = slides.findIndex((entry) => entry.id === slideRef.slice(1));
    if (index < 0) {
      return { missing: slideRef.slice(1), kind: 'slide', known: slides.map((s) => s.id) };
    }
    out[1] = String(index);
  }
  const slide = slides[index];
  if (slide === undefined) return { segments: out, named };
  named.push(slide.id);
  if (list === undefined || ref === undefined || !Object.hasOwn(LISTS, list)) {
    return { segments: out, named };
  }
  const ids =
    list === 'objects'
      ? slide.objects.map((entry) => entry.id)
      : records(slide.slide.groups).map((group) => String(group.id));
  if (ref.startsWith('@')) {
    const at = ids.indexOf(ref.slice(1));
    if (at < 0) return { missing: ref.slice(1), kind: LISTS[list] as string, known: ids };
    out[3] = String(at);
    named.push(ref.slice(1));
  } else {
    const id = ids[Number(ref)];
    if (id !== undefined) named.push(id);
  }
  return { segments: out, named };
}

/**
 * A deck has no `/blocks`: what to write instead of `['blocks', '@id', 'title']`,
 * naming the slide the id is on. Without such an id, the first object stands as
 * the example.
 */
export function deckPathFor(
  spec: unknown,
  segments: readonly string[],
): { message: string; known: string[] } {
  const slides = identified(spec);
  const known = slides.flatMap((s) => [s.id, ...s.objects.map((o) => o.id)]);
  const [, ref = '', ...rest] = segments;
  const id = ref.startsWith('@') ? ref.slice(1) : undefined;
  let path: string | undefined;
  for (const { id: slide, objects, slide: raw } of slides) {
    if (id === undefined) break;
    const group = records(raw.groups).some((entry) => entry.id === id);
    if (slide === id) path = `/slides/@${slide}`;
    else if (group) path = `/slides/@${slide}/groups/@${id}`;
    else if (objects.some((o) => o.id === id)) path = `/slides/@${slide}/objects/@${id}`;
    if (path !== undefined) break;
  }
  const tail = rest.map((s) => `/${s.replace(/~/gu, '~0').replace(/\//gu, '~1')}`).join('');
  if (path !== undefined) {
    return { message: `a deck has no /blocks; write ${path}${tail} instead`, known };
  }
  const slide = slides.find((s) => s.objects.length > 0) ?? slides[0];
  if (slide === undefined) {
    return {
      message: 'a deck has no /blocks, and this one has no slides yet; add one at /slides/-',
      known,
    };
  }
  const object = slide?.objects[0];
  const example = `/slides/@${slide.id}${object === undefined ? '' : `/objects/@${object.id}`}`;
  return {
    message: `a deck has no /blocks${id === undefined ? '' : ` and no id "${id}"`}; address a slide or object, such as ${example}`,
    known,
  };
}

/**
 * The ids a patch pointer reaches: the innermost slide or object it names, so
 * an edit to one object does not count as touching its whole slide.
 */
export function deckTargets(spec: unknown, pointer: string): string[] {
  const segments = pointer
    .split('/')
    .slice(1)
    .map((segment) => segment.replace(/~1/gu, '/').replace(/~0/gu, '~'));
  if (segments.length === 0 || (segments.length === 1 && segments[0] === 'slides')) {
    return deckNodes(spec).map((node) => node.block.id);
  }
  const resolved = resolveDeckSegments(spec, segments);
  if ('missing' in resolved) return [resolved.missing];
  const last = resolved.named.at(-1);
  return last === undefined ? [] : [last];
}
