/**
 * Declarative property schemas.
 *
 * One source of truth serves three consumers: runtime validation (with stable
 * JSON paths), the published JSON Schema, and the compact `catalog()` /
 * `describe()` contracts. Keeping them derived from one definition is what
 * stops the documentation from drifting away from the validator.
 */

import {
  DiagnosticBag,
  type FixHint,
  fixHintsOf,
  keepAuthoredIndexes,
  pathIndex,
  pathKey,
} from '../diagnostics.js';
import { checkIconRequest, parseIconValue } from '../icons/icon-catalog.js';
import { ICON_PACK_IDS, ICON_SIZES } from '../icons/icon-packs.js';
import { INLINE_MARKS, INLINE_SPAN_KEYS, MAX_INLINE_SPANS } from '../inline-text.js';
import { isPlainObject, type JsonValue } from '../json.js';
import { isAssetReference } from '../spec/embedded-assets.js';
import type { MediaCapability } from '../spec/network-policy.js';
import { CONTROL_CHARACTER, DEFAULT_URL_SCHEMES, isRelativeReference } from '../spec/url-policy.js';
import { enumFixHints, renameFixHints, wrapBlockFixHints } from './fix-hints.js';
import { aliasesOf, splitValueNote } from './property-guesses.js';

export type PropSchema =
  | StringPropSchema
  | TextPropSchema
  | NumberPropSchema
  | BooleanPropSchema
  | UrlPropSchema
  | ListPropSchema
  | ObjectPropSchema
  | RecordPropSchema
  | OneOfPropSchema
  | JsonPropSchema
  | BlocksPropSchema
  | IconPropSchema;

interface PropSchemaBase {
  /** Reject the document when the property is absent. */
  required?: boolean;
  description?: string;
}

export interface StringPropSchema extends PropSchemaBase {
  kind: 'string';
  default?: string;
  enum?: readonly string[];
  /**
   * Retired or common names that mean exactly one enum value, such as
   * `twitter` for `x`. A matching value gets a safe fix hint; it still fails.
   */
  aliases?: Readonly<Record<string, string>>;
  maxLength?: number;
  /** Validate as a node-safe identifier (`^[a-z0-9][a-z0-9-]{0,63}$`). */
  id?: boolean;
}

/** Long-form single-line or multi-line text. Escaped at emission. */
export interface TextPropSchema extends PropSchemaBase {
  kind: 'text';
  default?: string;
  maxLength?: number;
  /**
   * Also accept typed inline spans (`[{text, marks?, href?}]`). Prose sets it;
   * verbatim text (code, terminal and log lines) and parsed text do not.
   */
  inline?: boolean;
}

export interface NumberPropSchema extends PropSchemaBase {
  kind: 'number';
  default?: number;
  min?: number;
  max?: number;
  integer?: boolean;
}

export interface BooleanPropSchema extends PropSchemaBase {
  kind: 'boolean';
  default?: boolean;
}

/**
 * A link or asset reference. A relative path stays local; an absolute URL must
 * use an allowlisted scheme. `data:` and `javascript:` are never accepted.
 */
export interface UrlPropSchema extends PropSchemaBase {
  kind: 'url';
  default?: string;
  schemes?: readonly string[];
  /**
   * The value is an asset the page loads, gated by this network capability. The
   * compiler adds an allowed remote origin to the page's policy, wherever the
   * prop sits (list items and nested slots included).
   */
  asset?: MediaCapability;
  /**
   * A blocked remote reference fails validation at its own path instead of
   * leaving the renderer to drop it. For assets with no visible fallback, such
   * as a video poster.
   */
  rejectBlocked?: boolean;
  /**
   * Accept an `asset:<id>` reference to a file in the spec's root `assets`
   * map. Image and media asset props accept one without this flag.
   */
  embedded?: boolean;
}

export interface ListPropSchema extends PropSchemaBase {
  kind: 'list';
  of: PropSchema;
  minItems?: number;
  maxItems?: number;
  /** Every item must differ, e.g. ids that each link somewhere. */
  uniqueItems?: boolean;
}

export interface ObjectPropSchema extends PropSchemaBase {
  kind: 'object';
  fields: Record<string, PropSchema>;
}

/** An open-keyed map, e.g. `state` or key/value lists. */
export interface RecordPropSchema extends PropSchemaBase {
  kind: 'record';
  of: PropSchema;
  maxKeys?: number;
}

export interface OneOfPropSchema extends PropSchemaBase {
  kind: 'oneOf';
  options: readonly PropSchema[];
}

/**
 * A bounded, structurally-opaque JSON value validated by a capability adapter
 * (for example an `ak:diagram` typed IR payload). It is still size-bounded and
 * still scanned for forbidden keys.
 */
export interface JsonPropSchema extends PropSchemaBase {
  kind: 'json';
  description: string;
  maxBytes?: number;
  /** JSON Schema `$ref` used when projecting this prop into the spec schema. */
  schemaRef?: string;
}

/**
 * A nested list of child blocks. The list never enters `props`: the normalizer
 * builds each entry as an IR node in `IrNode.slots`. Allowed as a top-level
 * block prop or as a field of a `list(obj(...))` prop; registration rejects
 * any deeper position.
 */
export interface BlocksPropSchema extends PropSchemaBase {
  kind: 'blocks';
  /** Default 1. */
  minItems?: number;
  /** Default 40. */
  maxItems?: number;
  /** Child block types the slot accepts; absent or `'*'` accepts any block. */
  accepts?: readonly string[] | '*';
}

/**
 * An icon reference: a meaning (`gauge`), an exact glyph (`tabler:brand-github`),
 * or an object with `name`, optional `pack`, `size` and `label`. Resolved at
 * compile time against the bundled packs; a raw SVG is never accepted.
 */
export interface IconPropSchema extends PropSchemaBase {
  kind: 'icon';
}

export const BLOCKS_PROP_DEFAULTS = { minItems: 1, maxItems: 40 } as const;

export { DEFAULT_URL_SCHEMES };
export const NODE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type PropValues = Record<string, JsonValue>;

export interface PropValidationResult {
  /** Validated values with defaults applied, in schema key order. */
  values: PropValues;
  /** Node-safe author IDs discovered in this subtree, mapped to their paths. */
  authorIds: { id: string; path: string }[];
}

/** Whether a URL prop may name a file embedded in the spec. */
export function acceptsEmbedded(schema: UrlPropSchema): boolean {
  return schema.embedded === true || schema.asset === 'images' || schema.asset === 'media';
}

/** The URL policy of every link and asset reference in a spec or a deck. */
export function validateUrl(
  schema: UrlPropSchema,
  value: string,
  path: string,
  bag: DiagnosticBag,
): boolean {
  // URL parsers strip leading and trailing C0 controls and drop tabs and
  // newlines inside, so "\u0001javascript:" reads as a relative path here
  // yet as a script link to a tool that follows browser parsing. A valid
  // link needs no raw control character anywhere.
  const control = CONTROL_CHARACTER.exec(value);
  if (control !== null) {
    const codePoint = `U+${(control[0].codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path,
      message: `URL contains the control character ${codePoint} at position ${control.index}; remove it, or percent-encode it if the target really needs it`,
      details: { codePoint, index: control.index },
    });
    return false;
  }
  if (isRelativeReference(value)) return true;
  // An embedded file is checked against the root `assets` map once every
  // block is built (`resolveEmbeddedAssets`), where the map is known.
  if (isAssetReference(value) && acceptsEmbedded(schema)) return true;
  const schemes = schema.schemes ?? DEFAULT_URL_SCHEMES;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path,
      message: `"${value}" is neither a relative reference nor an absolute URL`,
    });
    return false;
  }
  const scheme = parsed.protocol.replace(':', '').toLowerCase();
  if (!schemes.includes(scheme)) {
    bag.add({
      code: 'POLICY_VIOLATION',
      path,
      message: `URL scheme "${scheme}" is not allowed here (allowed: ${schemes.join(', ')})`,
      details: { scheme, allowed: [...schemes] },
    });
    return false;
  }
  return true;
}

/**
 * A typed span list for a prose prop. Every span is checked so one pass
 * reports every problem at its own path; the value is kept only when all of
 * them pass. The text of all spans together shares the prop's length limit.
 */
function validateInlineSpans(
  schema: TextPropSchema,
  value: unknown[],
  path: string,
  bag: DiagnosticBag,
): JsonValue | undefined {
  if (value.length === 0) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path,
      message: 'span list is empty; use a string or at least one {text} span',
    });
    return undefined;
  }
  if (value.length > MAX_INLINE_SPANS) {
    bag.add({
      code: 'SPEC_BOUNDS_ERROR',
      path,
      message: `text has ${value.length} spans, limit is ${MAX_INLINE_SPANS}`,
    });
    return undefined;
  }
  let ok = true;
  let length = 0;
  const spans: JsonValue[] = [];
  value.forEach((span, index) => {
    const spanPath = pathIndex(path, index);
    if (!isPlainObject(span)) {
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: spanPath,
        message: 'expected a span object {text, marks?, href?}',
      });
      ok = false;
      return;
    }
    for (const key of Object.keys(span)) {
      if ((INLINE_SPAN_KEYS as readonly string[]).includes(key)) continue;
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: pathKey(spanPath, key),
        message: `unknown span property "${key}"`,
        details: { allowed: [...INLINE_SPAN_KEYS] },
        fixes: renameFixHints(key, INLINE_SPAN_KEYS, Object.keys(span)),
      });
      ok = false;
    }
    const out: Record<string, JsonValue> = {};
    if (typeof span.text !== 'string' || span.text === '') {
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: pathKey(spanPath, 'text'),
        message:
          span.text === undefined ? 'required value is missing' : 'expected non-empty span text',
      });
      ok = false;
    } else {
      length += span.text.length;
      out.text = span.text;
    }
    if (span.marks !== undefined) {
      const marksPath = pathKey(spanPath, 'marks');
      if (!Array.isArray(span.marks)) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path: marksPath,
          message: `expected a list of marks: ${INLINE_MARKS.join(', ')}`,
          fixes:
            typeof span.marks === 'string'
              ? [{ rule: 'list/wrap-scalar', classification: 'safe', replaceWith: [span.marks] }]
              : [],
        });
        ok = false;
      } else {
        const seen = new Set<string>();
        span.marks.forEach((mark, markIndex) => {
          const markPath = pathIndex(marksPath, markIndex);
          if (typeof mark !== 'string' || !(INLINE_MARKS as readonly string[]).includes(mark)) {
            bag.add({
              code: 'SPEC_VALIDATION_ERROR',
              path: markPath,
              message: `${JSON.stringify(mark)} is not one of: ${INLINE_MARKS.join(', ')}`,
              details: { allowed: [...INLINE_MARKS] },
              fixes: typeof mark === 'string' ? enumFixHints(mark, INLINE_MARKS, 'mark') : [],
            });
            ok = false;
          } else if (seen.has(mark)) {
            bag.add({
              code: 'SPEC_VALIDATION_ERROR',
              path: markPath,
              message: `repeats mark "${mark}"; each mark must be unique`,
            });
            ok = false;
          }
          if (typeof mark === 'string') seen.add(mark);
        });
        out.marks = span.marks as JsonValue;
      }
    }
    if (span.href !== undefined) {
      const hrefPath = pathKey(spanPath, 'href');
      if (typeof span.href !== 'string' || span.href === '') {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path: hrefPath,
          message: 'expected a URL or relative path',
        });
        ok = false;
      } else if (!validateUrl(SPAN_LINK, span.href, hrefPath, bag)) {
        ok = false;
      } else {
        out.href = span.href;
      }
    }
    spans.push(out);
  });
  const maxLength = schema.maxLength ?? 50_000;
  if (length > maxLength) {
    bag.add({
      code: 'SPEC_BOUNDS_ERROR',
      path,
      message: `text is ${length} characters, limit is ${maxLength}`,
    });
    return undefined;
  }
  return ok ? spans : undefined;
}

/** A span link follows the same scheme allowlist as every other link prop. */
const SPAN_LINK: UrlPropSchema = { kind: 'url' };

function defaultFor(schema: PropSchema): JsonValue | undefined {
  switch (schema.kind) {
    case 'string':
    case 'text':
    case 'url':
      return schema.default;
    case 'number':
      return schema.default;
    case 'boolean':
      return schema.default;
    case 'list':
      return schema.required === true ? undefined : [];
    case 'record':
      return schema.required === true ? undefined : {};
    default:
      return undefined;
  }
}

type JsonShape = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'null';

function valueShape(value: unknown): JsonShape | undefined {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (isPlainObject(value)) return 'object';
  const type = typeof value;
  return type === 'string' || type === 'number' || type === 'boolean' ? type : undefined;
}

/** The JSON shapes a schema accepts; undefined means any shape. */
function schemaShapes(schema: PropSchema): readonly JsonShape[] | undefined {
  switch (schema.kind) {
    case 'string':
    case 'url':
      return ['string'];
    case 'text':
      return schema.inline === true ? ['string', 'array'] : ['string'];
    case 'number':
      return ['number'];
    case 'boolean':
      return ['boolean'];
    case 'list':
    case 'blocks':
      return ['array'];
    case 'object':
    case 'record':
      return ['object'];
    case 'oneOf': {
      const shapes: JsonShape[] = [];
      for (const option of schema.options) {
        const nested = schemaShapes(option);
        if (nested === undefined) return undefined;
        shapes.push(...nested);
      }
      return shapes;
    }
    case 'json':
      return undefined;
    case 'icon':
      return ['string', 'object'];
  }
}

/**
 * The one option a value that matched none was meant for: the only option of
 * its JSON shape, or, among object options, the only one whose required
 * `type` enum names the value's `type`. Undefined when that is ambiguous.
 */
function intendedOption(options: readonly PropSchema[], value: unknown): PropSchema | undefined {
  const shape = valueShape(value);
  if (shape === undefined) return undefined;
  const byShape = options.filter((option) => schemaShapes(option)?.includes(shape) ?? false);
  if (byShape.length === 1) return byShape[0];
  if (shape !== 'object' || !isPlainObject(value) || typeof value.type !== 'string') {
    return undefined;
  }
  const discriminator = value.type;
  const byType = byShape.filter((option) => {
    if (option.kind !== 'object') return false;
    const field = option.fields.type;
    return (
      field?.kind === 'string' &&
      field.required === true &&
      field.enum?.includes(discriminator) === true
    );
  });
  return byType.length === 1 ? byType[0] : undefined;
}

/**
 * A single value where a list is required keeps its meaning as a one-item
 * list, provided the list takes one item and the value is a valid item. The
 * value itself is never altered, split or guessed at.
 */
function wrapInListHints(schema: ListPropSchema, value: unknown, path: string): FixHint[] {
  if (value === undefined || value === null) return [];
  if ((schema.minItems ?? 0) > 1 || (schema.maxItems ?? 1) < 1) return [];
  const probe = new DiagnosticBag();
  validateProp(schema.of, value, pathIndex(path, 0), probe);
  if (probe.hasErrors) return [];
  return [
    {
      rule: 'list/wrap-scalar',
      classification: wrapKeepsMeaning(schema, value, path) ? 'safe' : 'ambiguous',
      replaceWith: [value as JsonValue],
    },
  ];
}

/** Text that reads as several items: `a, b`, `a; b`, `a | b` or one per line. */
const ITEM_SEPARATOR = /[,;|\n\r]/u;

/**
 * A one-item list keeps the author's meaning only when nothing suggests more
 * items. A list nested in a list (table rows) reads as one row or as several
 * one-cell rows, and separated text reads as several items: both are the
 * author's call.
 */
function wrapKeepsMeaning(schema: ListPropSchema, value: unknown, path: string): boolean {
  if (schema.of.kind === 'list' || schema.of.kind === 'blocks') return false;
  if (path.endsWith(']')) return false;
  return typeof value !== 'string' || !ITEM_SEPARATOR.test(value);
}

/** A number where text is expected keeps its meaning when quoted. */
function numberAsTextHints(value: unknown): FixHint[] {
  if (typeof value !== 'number' || !Number.isFinite(value)) return [];
  return [{ rule: 'string/from-number', classification: 'safe', replaceWith: String(value) }];
}

/** The message tail that shows the quoted form of a number. */
function quoteNote(value: unknown): string {
  return typeof value === 'number' && Number.isFinite(value) ? `; quote it: "${value}"` : '';
}

/** Names a lone string can stand for when it is the one required field. */
const NAMING_FIELDS: readonly string[] = ['text', 'title', 'label'];

/**
 * A string written where an item object is expected, such as `- Ship it` in a
 * list. It is safe to read as `{text}` when no other field is required, or as
 * the required title or label of an item that also has a `text`. Any other
 * single required field is a guess left to the author.
 */
function objectFromText(
  fields: Record<string, PropSchema>,
  value: string,
  path: string,
): { field: string; hints: FixHint[] } | undefined {
  const isText = (name: string) => fields[name]?.kind === 'string' || fields[name]?.kind === 'text';
  const required = Object.keys(fields).filter((name) => fields[name]?.required === true);
  const textOnly = isText('text') && required.every((name) => name === 'text');
  const field = textOnly ? 'text' : required.length === 1 ? required[0] : undefined;
  if (field === undefined || !isText(field)) return undefined;
  const probe = new DiagnosticBag();
  validateProp(fields[field] as PropSchema, value, pathKey(path, field), probe);
  if (probe.hasErrors) return undefined;
  const safe = textOnly || (NAMING_FIELDS.includes(field) && isText('text'));
  return {
    field,
    hints: [
      {
        rule: 'object/from-text',
        classification: safe ? 'safe' : 'ambiguous',
        replaceWith: { [field]: value },
      },
    ],
  };
}

/** The known fields an unknown key may stand for, given what the object holds. */
function aliasTargets(
  fields: Record<string, PropSchema>,
  record: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
): string[] {
  return aliasesOf(key).filter((target) => {
    const schema = Object.hasOwn(fields, target) ? fields[target] : undefined;
    if (schema === undefined || Object.hasOwn(record, target)) return false;
    const probe = new DiagnosticBag();
    validateProp(schema, record[key], pathKey(path, target), probe);
    // A number where text is wanted does not rule the name out: once renamed it
    // has its own safe fix, which quotes it.
    return probe
      .errors()
      .every((error) => fixHintsOf(error).some((fix) => fix.rule === 'string/from-number'));
  });
}

/**
 * Whether a list or map could move to a near-spelled field. A guess that the
 * field refuses outright (`sources` to a `source` string) only costs another
 * round. Errors deeper inside the value have their own fixes and do not count.
 */
function takesShape(
  fields: Record<string, PropSchema>,
  target: string,
  value: unknown,
  path: string,
): boolean {
  const schema = Object.hasOwn(fields, target) ? fields[target] : undefined;
  if (schema === undefined || value === null || typeof value !== 'object') return true;
  const at = pathKey(path, target);
  const probe = new DiagnosticBag();
  validateProp(schema, value, at, probe);
  return probe.errors().every((error) => error.path !== at || fixHintsOf(error).length > 0);
}

/** The one target an alias stands for: the only required one, else the only one. */
function soleTarget(fields: Record<string, PropSchema>, targets: string[]): string | undefined {
  const required = targets.filter((target) => fields[target]?.required === true);
  if (required.length === 1) return required[0];
  return targets.length === 1 ? targets[0] : undefined;
}

/**
 * What to say and offer for a key the object does not have. A known alias with
 * one possible target is a safe rename, unless a second unknown key stands for
 * the same field; a near spelling is only ever a guess.
 */
function unknownKeyAdvice(
  fields: Record<string, PropSchema>,
  record: Readonly<Record<string, unknown>>,
  key: string,
  path: string,
): { note: string; fixes: FixHint[] } {
  const split = splitValueNote(key, record, (value) => JSON.stringify(value.slice(0, 120)));
  if (split !== undefined) return { note: split, fixes: [] };
  const targets = aliasTargets(fields, record, key, path);
  if (targets.length === 0) {
    const near = renameFixHints(key, Object.keys(fields), Object.keys(record));
    const fixes = near.filter(
      (fix) => !('renameTo' in fix) || takesShape(fields, fix.renameTo, record[key], path),
    );
    const closest = fixes.flatMap((fix) => ('renameTo' in fix ? [fix.renameTo] : []));
    if (closest.length > 0) return { note: `; closest: ${closest.join(', ')}`, fixes };
    const refused = near.flatMap((fix) => ('renameTo' in fix ? [fix.renameTo] : []))[0];
    const shape = Array.isArray(record[key]) ? 'list' : 'map';
    return { note: refused === undefined ? '' : `; "${refused}" does not take a ${shape}`, fixes };
  }
  const only = soleTarget(fields, targets);
  const contested = Object.keys(record).some(
    (other) =>
      other !== key &&
      !Object.hasOwn(fields, other) &&
      only !== undefined &&
      aliasesOf(other).includes(only),
  );
  if (only !== undefined && !contested) {
    return {
      note: `; use "${only}"`,
      fixes: [{ rule: 'property/alias', classification: 'safe', renameTo: only }],
    };
  }
  return {
    note: `; closest: ${targets.join(', ')}`,
    fixes: targets.map((target) => ({
      rule: 'property/rename',
      classification: 'ambiguous',
      renameTo: target,
    })),
  };
}

/**
 * Validate one property value against its schema, appending diagnostics and
 * returning the normalized value (or `undefined` when absent/optional).
 */
export function validateProp(
  schema: PropSchema,
  value: unknown,
  path: string,
  bag: DiagnosticBag,
): JsonValue | undefined {
  if (value === undefined) {
    if (schema.required === true) {
      bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'required value is missing' });
    }
    return defaultFor(schema);
  }

  switch (schema.kind) {
    case 'string': {
      if (typeof value !== 'string') {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `expected a string${quoteNote(value)}`,
          // An enum or id takes particular words, which a quoted number is not.
          fixes: schema.enum === undefined && schema.id !== true ? numberAsTextHints(value) : [],
        });
        return undefined;
      }
      const maxLength = schema.maxLength ?? 2_000;
      if (value.length > maxLength) {
        bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path,
          message: `string is ${value.length} characters, limit is ${maxLength}`,
        });
        return undefined;
      }
      if (schema.id === true && !NODE_ID_PATTERN.test(value)) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `"${value}" is not a valid id (lowercase letters, digits and dashes, 64 max)`,
        });
        return undefined;
      }
      if (schema.enum !== undefined && !schema.enum.includes(value)) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `"${value}" is not one of: ${schema.enum.join(', ')}`,
          details: { allowed: [...schema.enum] },
          fixes: enumFixHints(value, schema.enum, 'enum', schema.aliases),
        });
        return undefined;
      }
      if (value.includes('\u0000')) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: 'string contains a NUL character',
        });
        return undefined;
      }
      return value;
    }
    case 'text': {
      if (schema.inline === true && Array.isArray(value)) {
        return validateInlineSpans(schema, value, path, bag);
      }
      if (typeof value !== 'string') {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `${
            schema.inline === true
              ? 'expected text: a string, or a list of spans {text, marks?, href?}'
              : 'expected multiline text'
          }${quoteNote(value)}`,
          fixes: numberAsTextHints(value),
        });
        return undefined;
      }
      const maxLength = schema.maxLength ?? 50_000;
      if (value.length > maxLength) {
        bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path,
          message: `text is ${value.length} characters, limit is ${maxLength}`,
        });
        return undefined;
      }
      return value;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'expected a finite number' });
        return undefined;
      }
      if (schema.integer === true && !Number.isInteger(value)) {
        bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'expected an integer' });
        return undefined;
      }
      if (schema.min !== undefined && value < schema.min) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `${value} is below the minimum ${schema.min}`,
        });
        return undefined;
      }
      if (schema.max !== undefined && value > schema.max) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `${value} is above the maximum ${schema.max}`,
        });
        return undefined;
      }
      return value;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'expected a boolean' });
        return undefined;
      }
      return value;
    }
    case 'icon': {
      const parsed = parseIconValue(value);
      if (!parsed.ok) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: parsed.message,
          ...(parsed.details === undefined ? {} : { details: parsed.details }),
        });
        return undefined;
      }
      const problem = checkIconRequest(parsed.request);
      if (problem !== undefined) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: problem.message,
          ...(problem.details === undefined ? {} : { details: problem.details }),
        });
        return undefined;
      }
      return value as JsonValue;
    }
    case 'url': {
      if (typeof value !== 'string') {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: 'expected a URL or relative path',
        });
        return undefined;
      }
      return validateUrl(schema, value, path, bag) ? value : undefined;
    }
    case 'list': {
      if (!Array.isArray(value)) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: 'expected a list',
          fixes: wrapInListHints(schema, value, path),
        });
        return undefined;
      }
      if (schema.minItems !== undefined && value.length < schema.minItems) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `list has ${value.length} items, minimum is ${schema.minItems}`,
        });
        return undefined;
      }
      if (schema.maxItems !== undefined && value.length > schema.maxItems) {
        bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path,
          message: `list has ${value.length} items, limit is ${schema.maxItems}`,
        });
        return undefined;
      }
      if (schema.uniqueItems === true) {
        const seen = new Set<string>();
        let repeated = false;
        value.forEach((item, index) => {
          const key = JSON.stringify(item);
          if (seen.has(key)) {
            repeated = true;
            bag.add({
              code: 'SPEC_VALIDATION_ERROR',
              path: pathIndex(path, index),
              message: `repeats ${key}; each item must be unique`,
            });
          }
          seen.add(key);
        });
        if (repeated) return undefined;
      }
      const result: JsonValue[] = [];
      const kept: number[] = [];
      let absent = 0;
      for (let index = 0; index < value.length; index += 1) {
        if (value[index] === undefined) absent += 1;
        const item = validateProp(schema.of, value[index], pathIndex(path, index), bag);
        if (item === undefined) continue;
        result.push(item);
        kept.push(index);
      }
      keepAuthoredIndexes(result, kept, value, absent);
      return result;
    }
    case 'object': {
      if (!isPlainObject(value)) {
        const item =
          typeof value === 'string' ? objectFromText(schema.fields, value, path) : undefined;
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: `expected an object${item === undefined ? '' : `; write { ${item.field}: … }`}`,
          fixes: item?.hints ?? [],
        });
        return undefined;
      }
      const result: PropValues = {};
      for (const [key, field] of Object.entries(schema.fields)) {
        const fieldValue = validateProp(field, value[key], pathKey(path, key), bag);
        if (fieldValue !== undefined) result[key] = fieldValue;
      }
      for (const key of Object.keys(value)) {
        if (!(key in schema.fields)) {
          const advice = unknownKeyAdvice(schema.fields, value, key, path);
          bag.add({
            code: 'SPEC_VALIDATION_ERROR',
            path: pathKey(path, key),
            message: `unknown property "${key}"${advice.note}`,
            details: { allowed: Object.keys(schema.fields) },
            fixes: advice.fixes,
          });
        }
      }
      return result as JsonValue;
    }
    case 'record': {
      if (!isPlainObject(value)) {
        bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'expected an object' });
        return undefined;
      }
      const keys = Object.keys(value);
      const maxKeys = schema.maxKeys ?? 200;
      if (keys.length > maxKeys) {
        bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path,
          message: `object has ${keys.length} keys, limit is ${maxKeys}`,
        });
        return undefined;
      }
      const result: PropValues = {};
      for (const key of keys) {
        if (key.length > 128) {
          bag.add({
            code: 'SPEC_BOUNDS_ERROR',
            path: pathKey(path, key),
            message: 'key is longer than 128 characters',
          });
          continue;
        }
        const item = validateProp(schema.of, value[key], pathKey(path, key), bag);
        if (item !== undefined) result[key] = item;
      }
      return result as JsonValue;
    }
    case 'oneOf': {
      // Each option is attempted with its own diagnostics: a failed attempt must
      // not poison the next candidate.
      for (const option of schema.options) {
        const attempt = new DiagnosticBag();
        const candidate = validateProp(option, value, path, attempt);
        if (!attempt.hasErrors) return candidate;
      }
      // No option fits. When the value's shape, or an object's `type`, singles
      // out the option the author meant, report that option's own diagnostics.
      const intended = intendedOption(schema.options, value);
      if (intended !== undefined) return validateProp(intended, value, path, bag);
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path,
        message: `value does not match any allowed shape (${schema.options.length} options)`,
      });
      return undefined;
    }
    case 'blocks': {
      // Only the list shape is checked here; each entry is validated as a
      // block when the normalizer builds the slot.
      if (!Array.isArray(value)) {
        bag.add({
          code: 'SPEC_VALIDATION_ERROR',
          path,
          message: 'expected a list of blocks',
          fixes: wrapBlockFixHints(
            value,
            schema.minItems ?? BLOCKS_PROP_DEFAULTS.minItems,
            schema.maxItems ?? BLOCKS_PROP_DEFAULTS.maxItems,
          ),
        });
        return undefined;
      }
      const minItems = schema.minItems ?? BLOCKS_PROP_DEFAULTS.minItems;
      const maxItems = schema.maxItems ?? BLOCKS_PROP_DEFAULTS.maxItems;
      if (value.length < minItems || value.length > maxItems) {
        bag.add({
          code: value.length > maxItems ? 'SPEC_BOUNDS_ERROR' : 'SPEC_VALIDATION_ERROR',
          path,
          message: `slot accepts ${minItems}-${maxItems} blocks, received ${value.length}`,
        });
      }
      return undefined;
    }
    case 'json': {
      let serialized: string;
      try {
        serialized = JSON.stringify(value) ?? '';
      } catch {
        bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'value is not JSON-serializable' });
        return undefined;
      }
      const maxBytes = schema.maxBytes ?? 200_000;
      if (serialized.length > maxBytes) {
        bag.add({
          code: 'SPEC_BOUNDS_ERROR',
          path,
          message: `payload is ${serialized.length} bytes, limit is ${maxBytes}`,
        });
        return undefined;
      }
      return value as JsonValue;
    }
  }
}

/**
 * Validate a props object against a block's property schema. Unknown keys are
 * errors: a silently ignored prop is a silent authoring mistake.
 */
export function validateProps(
  fields: Record<string, PropSchema>,
  value: unknown,
  path: string,
  bag: DiagnosticBag,
): PropValues {
  if (!isPlainObject(value)) {
    bag.add({ code: 'SPEC_VALIDATION_ERROR', path, message: 'expected a block object' });
    return {};
  }
  const result: PropValues = {};
  for (const [key, field] of Object.entries(fields)) {
    const validated = validateProp(field, value[key], pathKey(path, key), bag);
    if (validated !== undefined) result[key] = validated;
  }
  for (const key of Object.keys(value)) {
    if (!(key in fields)) {
      const advice = unknownKeyAdvice(fields, value, key, path);
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: pathKey(path, key),
        message: `unknown property "${key}" for this block${advice.note}`,
        details: { allowed: Object.keys(fields) },
        fixes: advice.fixes,
      });
    }
  }
  return result;
}

/** Project a prop schema into JSON Schema for the published spec contract. */
export function propSchemaToJsonSchema(schema: PropSchema): Record<string, unknown> {
  switch (schema.kind) {
    case 'string': {
      const out: Record<string, unknown> = { type: 'string' };
      if (schema.maxLength !== undefined) out.maxLength = schema.maxLength;
      else out.maxLength = 2_000;
      if (schema.enum !== undefined) out.enum = [...schema.enum];
      if (schema.id === true) out.pattern = NODE_ID_PATTERN.source;
      return out;
    }
    case 'text': {
      const out: Record<string, unknown> =
        schema.inline === true
          ? // `maxLength` binds the string form and `items` the span form.
            {
              type: ['string', 'array'],
              maxLength: schema.maxLength ?? 50_000,
              minItems: 1,
              maxItems: MAX_INLINE_SPANS,
              items: { $ref: '#/$defs/inlineSpan' },
            }
          : { type: 'string', maxLength: schema.maxLength ?? 50_000 };
      // Text kinds document how they render (inline code or verbatim).
      if (schema.description !== undefined) out.description = schema.description;
      return out;
    }
    case 'number': {
      const out: Record<string, unknown> = { type: schema.integer === true ? 'integer' : 'number' };
      if (schema.min !== undefined) out.minimum = schema.min;
      if (schema.max !== undefined) out.maximum = schema.max;
      if (schema.description !== undefined) out.description = schema.description;
      return out;
    }
    case 'boolean':
      return { type: 'boolean' };
    case 'url':
      return {
        type: 'string',
        description: 'Relative path (local asset) or an absolute URL with an allowlisted scheme.',
      };
    case 'list': {
      const out: Record<string, unknown> = {
        type: 'array',
        items: propSchemaToJsonSchema(schema.of),
      };
      if (schema.minItems !== undefined) out.minItems = schema.minItems;
      if (schema.maxItems !== undefined) out.maxItems = schema.maxItems;
      if (schema.uniqueItems === true) out.uniqueItems = true;
      return out;
    }
    case 'object': {
      const properties: Record<string, unknown> = {};
      const required: string[] = [];
      for (const [key, field] of Object.entries(schema.fields)) {
        properties[key] = propSchemaToJsonSchema(field);
        if (field.required === true) required.push(key);
      }
      const out: Record<string, unknown> = {
        type: 'object',
        properties,
        additionalProperties: false,
      };
      if (required.length > 0) out.required = required;
      return out;
    }
    case 'record':
      return { type: 'object', additionalProperties: propSchemaToJsonSchema(schema.of) };
    case 'oneOf':
      return { oneOf: schema.options.map((option) => propSchemaToJsonSchema(option)) };
    case 'icon':
      return {
        oneOf: [
          {
            type: 'string',
            maxLength: 129,
            pattern: '^[a-z0-9][a-z0-9-]{0,63}(:[a-z0-9][a-z0-9-]{0,63})?$',
            description:
              'A meaning such as "gauge", or an exact glyph such as "tabler:brand-github". Find names with the search-icons tool.',
          },
          {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              name: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' },
              pack: { enum: [...ICON_PACK_IDS] },
              size: { enum: [...ICON_SIZES] },
              label: { type: 'string', minLength: 1, maxLength: 120 },
            },
          },
        ],
      };
    case 'blocks':
      return {
        type: 'array',
        minItems: schema.minItems ?? BLOCKS_PROP_DEFAULTS.minItems,
        maxItems: schema.maxItems ?? BLOCKS_PROP_DEFAULTS.maxItems,
        items: { $ref: '#/$defs/block' },
      };
    case 'json': {
      const out: Record<string, unknown> = { description: schema.description };
      if (schema.schemaRef !== undefined) out.$ref = schema.schemaRef;
      return out;
    }
  }
}
