/**
 * Deck validation: shape (from `schema.ts`), then identity, references, bounds,
 * assets and widgets, then the layout findings of `resolveDeck`.
 */

import { type Diagnostic, DiagnosticBag } from '../diagnostics.js';
import { isRenderError } from '../errors.js';
import { isPlainObject } from '../json.js';
import { validateUrl } from '../registry/prop-schema.js';
import { checkBounds } from '../spec/bounds.js';
import { assetReferenceId, parseEmbeddedAssets } from '../spec/embedded-assets.js';
import { scanForbiddenKeys } from '../spec/forbidden.js';
import { type ParseOptions, parseSpec } from '../spec/parse.js';
import { validate } from '../spec/validate.js';
import { checkDesign } from './design/design-schema.js';
import { resolveDeck, resolveDeckTheme, slideFrames } from './geometry.js';
import { getLayout, LAYOUT_NAMES } from './layouts.js';
import { checkMotion } from './motion/motion-schema.js';
import { DECK_JSON_SCHEMA, DECK_LIMITS, DECK_OBJECT_SCHEMAS, type Schema } from './schema.js';
import { rotatedBounds, STAGE } from './stage.js';
import { type DeckDocument, type DeckObject, OBJECT_TYPES, type Slide } from './types.js';
import { checkNarration } from './video/narration-schema.js';

export interface ValidateDeckOptions extends ParseOptions {
  /** Treat text and table overflow as errors. */
  strict?: boolean;
}

export interface ValidateDeckResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Present when `ok`. */
  deck?: DeckDocument;
}

/** True when a parsed document declares itself a deck. */
export function isDeckDocument(value: unknown): boolean {
  return isPlainObject(value) && value.kind === 'deck';
}

export function validateDeck(
  input: unknown,
  options: ValidateDeckOptions = {},
): ValidateDeckResult {
  let document: unknown;
  try {
    document = parseSpec(input, options);
  } catch (error) {
    if (!isRenderError(error)) throw error;
    return {
      ok: false,
      diagnostics: [
        { code: error.code, severity: 'error', message: error.message, path: error.path ?? '$' },
      ],
    };
  }
  const bag = new DiagnosticBag();
  checkBounds(document, bag);
  if (!bag.hasErrors) {
    scanForbiddenKeys(document, bag);
    checkShape(document, DECK_JSON_SCHEMA, '', bag);
  }
  if (bag.hasErrors) return { ok: false, diagnostics: bag.list() };

  const deck = document as DeckDocument;
  checkSemantics(deck, bag);
  if (bag.hasErrors) return { ok: false, diagnostics: bag.list() };

  const layoutFindings = resolveDeck(deck).diagnostics.map(
    (d): Diagnostic =>
      options.strict === true && /(?:overflow|likely-cut)$/u.test(String(d.details?.rule))
        ? { ...d, severity: 'error' }
        : d,
  );
  const diagnostics = [...bag.list(), ...layoutFindings];
  const ok = !diagnostics.some((d) => d.severity === 'error');
  return { ok, diagnostics, ...(ok ? { deck } : {}) };
}

function fail(
  bag: DiagnosticBag,
  path: string,
  message: string,
  rule: string,
  details: Record<string, unknown> = {},
  severity: 'error' | 'warning' = 'error',
): void {
  bag.add({
    code: 'SPEC_VALIDATION_ERROR',
    path: path === '' ? '$' : path,
    message,
    severity,
    details: { rule, ...details },
  });
}

const join = (base: string, key: string): string => (base === '' ? key : `${base}.${key}`);

function typeOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  return value === null ? 'null' : typeof value;
}

function deref(schema: Schema): Schema {
  if (schema.$ref === undefined) return schema;
  return DECK_JSON_SCHEMA.$defs?.[schema.$ref.slice('#/$defs/'.length)] as Schema;
}

function kindMatches(value: unknown, type: Schema['type']): boolean {
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return Number.isFinite(value);
  return type === undefined || typeOf(value) === type;
}

/** The subset of JSON Schema that `schema.ts` uses, with authoring messages. */
function checkShape(value: unknown, raw: Schema, path: string, bag: DiagnosticBag): void {
  const schema = deref(raw);
  if (schema.oneOf !== undefined && schema.type === undefined) {
    // The only union: a slide object, discriminated by `type`.
    const type = isPlainObject(value) ? value.type : undefined;
    const known = OBJECT_TYPES.find((entry) => entry === type);
    if (known === undefined) {
      fail(
        bag,
        join(path, 'type'),
        `expected an object type: ${OBJECT_TYPES.join(', ')}`,
        'deck/unknown-type',
        {
          allowed: OBJECT_TYPES,
        },
      );
      return;
    }
    checkShape(value, DECK_OBJECT_SCHEMAS[known], path, bag);
    return;
  }
  if (schema.anyOf !== undefined) {
    const branch = schema.anyOf.map(deref).find((s) => kindMatches(value, s.type));
    if (branch === undefined) {
      const expected = schema.anyOf.map((s) => deref(s).type ?? 'object').join(' or ');
      fail(bag, path, `expected ${expected}`, 'deck/type');
      return;
    }
    checkShape(value, branch, path, bag);
    return;
  }
  if (schema.const !== undefined) {
    if (value !== schema.const)
      fail(bag, path, `expected ${JSON.stringify(schema.const)}`, 'deck/const');
    return;
  }
  if (!kindMatches(value, schema.type)) {
    fail(bag, path, `expected ${schema.type}, got ${typeOf(value)}`, 'deck/type');
    return;
  }
  if (schema.enum !== undefined && !schema.enum.includes(value as string)) {
    fail(bag, path, `expected one of: ${schema.enum.join(', ')}`, 'deck/enum', {
      allowed: schema.enum,
    });
    return;
  }
  if (typeof value === 'string') {
    // JSON Schema counts code points, which are never more than `length`.
    if (value.length < (schema.minLength ?? 0)) fail(bag, path, 'must not be empty', 'deck/length');
    if (
      schema.maxLength !== undefined &&
      value.length > schema.maxLength &&
      [...value].length > schema.maxLength
    ) {
      fail(bag, path, `longer than ${schema.maxLength} characters`, 'deck/length');
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, 'u').test(value)) {
      fail(bag, path, `must match ${schema.pattern}`, 'deck/pattern');
    }
  } else if (typeof value === 'number') {
    const { minimum = -Infinity, maximum = Infinity } = schema;
    if (value < minimum || value > maximum) {
      fail(bag, path, `must be between ${minimum} and ${maximum}`, 'deck/range');
    }
  } else if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0))
      fail(bag, path, `needs at least ${schema.minItems} item`, 'deck/count');
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      fail(bag, path, `has ${value.length} items, limit is ${schema.maxItems}`, 'deck/count');
      return;
    }
    if (schema.uniqueItems === true && new Set(value).size !== value.length) {
      fail(bag, path, 'items must be unique', 'deck/duplicate');
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => {
        checkShape(item, schema.items as Schema, `${path}[${i}]`, bag);
      });
    }
  } else if (isPlainObject(value)) {
    for (const key of schema.required ?? []) {
      if (value[key] === undefined) fail(bag, join(path, key), 'is required', 'deck/required');
    }
    if (schema.properties === undefined) return;
    for (const [key, child] of Object.entries(value)) {
      // An own property only: `toString` and friends are not fields.
      const property = Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined;
      if (property !== undefined) checkShape(child, property, join(path, key), bag);
      else if (schema.additionalProperties === false) {
        fail(bag, join(path, key), `unknown field "${key.slice(0, 40)}"`, 'deck/unknown-field', {
          allowed: Object.keys(schema.properties),
        });
      }
    }
  }
}

function checkSemantics(deck: DeckDocument, bag: DiagnosticBag): void {
  resolveDeckTheme(deck, bag);
  const assets = parseEmbeddedAssets(deck.assets);
  for (const d of assets.diagnostics) {
    bag.add({
      code: d.code,
      path: d.path.replace(/^\$\./u, ''),
      message: d.message,
      severity: d.severity,
    });
  }
  const seen = new Map<string, string>();
  const claim = (id: string | undefined, path: string): void => {
    if (id === undefined) return;
    const first = seen.get(id);
    if (first !== undefined) {
      fail(bag, path, `id "${id}" is already used at ${first}`, 'deck/duplicate-id', { id });
    } else seen.set(id, path);
  };
  deck.slides.forEach((slide, i) => {
    const path = `slides[${i}]`;
    claim(slide.id, `${path}.id`);
    (slide.objects ?? []).forEach((object, j) => {
      claim(object.id, `${path}.objects[${j}].id`);
    });
    (slide.groups ?? []).forEach((group, k) => {
      claim(group.id, `${path}.groups[${k}].id`);
    });
    checkGroupsAndSources(slide, path, bag);
    checkSlide(slide, path, assets.assets, deck, bag);
  });
  const report = (path: string, message: string, rule: string, severity?: 'warning'): void => {
    fail(bag, path, message, rule, {}, severity);
  };
  checkMotion(deck, report);
  checkNarration(deck, assets.assets, report);
  checkDesign(deck, assets.assets, report);
}

function checkGroupsAndSources(slide: Slide, path: string, bag: DiagnosticBag): void {
  const ids = new Set((slide.objects ?? []).map((o) => o.id).filter(Boolean));
  const grouped = new Set<string>();
  (slide.groups ?? []).forEach((group, k) => {
    group.members.forEach((member, m) => {
      const at = `${path}.groups[${k}].members[${m}]`;
      if (!ids.has(member)) {
        fail(
          bag,
          at,
          `"${member}" names no object with that id on this slide`,
          'deck/dangling-reference',
          { known: [...ids] },
        );
      } else if (grouped.has(member)) {
        fail(bag, at, `"${member}" is already in a group`, 'deck/group-overlap');
      }
      grouped.add(member);
    });
  });
  (slide.sources ?? []).forEach((source, k) => {
    if (!isRelativeSource(source.ref)) {
      // The value is not echoed: it can name a private file.
      fail(
        bag,
        `${path}.sources[${k}].ref`,
        'must be a relative path inside the project, optionally with #anchor',
        'deck/source-reference',
      );
    }
  });
}

/** No scheme, drive letter, root, parent step or control character. */
function isRelativeSource(ref: string): boolean {
  const [file = ''] = ref.split('#');
  return (
    !/^[\\/~]|^[a-z][a-z0-9+.-]*:/iu.test(file) &&
    !/(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(file) &&
    !/\p{Cc}/u.test(ref)
  );
}

function checkSlide(
  slide: Slide,
  path: string,
  assets: ReturnType<typeof parseEmbeddedAssets>['assets'],
  deck: DeckDocument,
  bag: DiagnosticBag,
): void {
  const layout = getLayout(slide.layout, deck.layouts);
  if (layout === undefined) {
    const allowed = [...LAYOUT_NAMES, ...(deck.layouts ?? []).map((entry) => entry.name)];
    fail(bag, `${path}.layout`, `expected one of ${allowed.join(', ')}`, 'deck/enum', { allowed });
    return;
  }
  const objects = slide.objects ?? [];
  const placed = slideFrames(layout, objects);
  objects.forEach((object, j) => {
    const at = `${path}.objects[${j}]`;
    const { slot, frame } = placed[j] as (typeof placed)[number];
    if (object.slot !== undefined) {
      const named = layout.slots.find((s) => s.name === object.slot);
      if (named === undefined) {
        fail(
          bag,
          `${at}.slot`,
          `layout "${layout.name}" has no slot "${object.slot}"`,
          'deck/unknown-slot',
          {
            allowed: layout.slots.map((s) => s.name),
          },
        );
        return;
      }
      if (!named.accepts.includes(object.type)) {
        fail(
          bag,
          `${at}.slot`,
          `slot "${object.slot}" does not take a ${object.type}`,
          'deck/slot-type',
          {
            allowed: named.accepts,
          },
        );
      }
    }
    if (frame === undefined) {
      fail(
        bag,
        `${at}.frame`,
        slot === undefined
          ? `layout "${layout.name}" has no slot for a ${object.type}; give frame x, y, w and h`
          : 'give frame x, y, w and h',
        'deck/no-position',
      );
      return;
    }
    // A size the author wrote is theirs; a slot's share must stay readable.
    const min = DECK_LIMITS.minSlotSide;
    const sliver =
      (object.frame?.w === undefined && frame.w < min) ||
      (object.frame?.h === undefined && frame.h < min);
    if (sliver || frame.w < 1 || frame.h < 1) {
      fail(
        bag,
        at,
        slot === undefined
          ? 'the frame has no size'
          : `slot "${slot.name}" is too full to give this object ${min} units each way; use fewer objects or give it a frame`,
        'deck/slot-full',
        { frame },
      );
      return;
    }
    if (frame.x + frame.w > STAGE.width || frame.y + frame.h > STAGE.height) {
      fail(
        bag,
        `${at}.frame`,
        `reaches outside the ${STAGE.width} x ${STAGE.height} stage`,
        'deck/bounds',
        {
          frame,
        },
      );
    } else {
      const box = rotatedBounds(frame);
      if (box.x < 0 || box.y < 0 || box.x + box.w > STAGE.width || box.y + box.h > STAGE.height) {
        fail(
          bag,
          `${at}.frame.rotation`,
          'the rotated box leaves the stage and is clipped',
          'deck/bounds',
          { box },
          'warning',
        );
      }
    }
    checkObject(object, at, assets, deck, bag);
  });
  const ids = new Set(objects.map((o) => o.id).filter(Boolean));
  (slide.readingOrder ?? []).forEach((id, k) => {
    if (!ids.has(id)) {
      fail(
        bag,
        `${path}.readingOrder[${k}]`,
        `"${id}" names no object with that id on this slide`,
        'deck/dangling-reference',
        {
          known: [...ids],
        },
      );
    }
  });
}

/** Span links in text, list items and shape labels follow the Page Spec URL policy. */
function checkLinks(object: DeckObject, path: string, bag: DiagnosticBag): void {
  const check = (value: unknown, at: string): void => {
    if (!Array.isArray(value)) return;
    value.forEach((span: { href?: string }, i) => {
      const { href } = span;
      if (href === undefined) return;
      // Adapters get the string as written, so nothing around or inside it may
      // be dropped by the reader's URL parser.
      if (href !== href.trim() || /\p{Cc}/u.test(href)) {
        fail(
          bag,
          `${at}[${i}].href`,
          'a link takes no surrounding whitespace or control characters',
          'deck/link',
        );
      } else validateUrl({ kind: 'url' }, href, `${at}[${i}].href`, bag);
    });
  };
  if (object.type !== 'text' && object.type !== 'shape') return;
  check(object.text, `${path}.text`);
  if (object.type !== 'text') return;
  (object.items ?? []).forEach((item, i) => {
    const at = `${path}.items[${i}]`;
    if (Array.isArray(item) || typeof item === 'string') check(item, at);
    else check(item.text, `${at}.text`);
  });
}

function checkObject(
  object: DeckObject,
  path: string,
  assets: ReturnType<typeof parseEmbeddedAssets>['assets'],
  deck: DeckDocument,
  bag: DiagnosticBag,
): void {
  checkLinks(object, path, bag);
  if (object.type === 'text' && (object.text === undefined) === (object.items === undefined)) {
    fail(bag, path, 'give exactly one of text or items', 'deck/text-content');
  }
  if (object.type === 'image') {
    if (object.src === undefined) {
      fail(
        bag,
        `${path}.src`,
        'no picture; a placeholder is shown',
        'deck/missing-media',
        {},
        'warning',
      );
    } else {
      const id = assetReferenceId(object.src);
      if (id === undefined) {
        fail(
          bag,
          `${path}.src`,
          'must be asset:<id>; decks carry their pictures in "assets"',
          'deck/remote-media',
        );
      } else if (assets.get(id)?.kind !== 'image') {
        fail(bag, `${path}.src`, `no image asset "${id}" in assets`, 'deck/dangling-reference', {
          known: [...assets.keys()],
        });
      }
    }
    if (object.alt === undefined) {
      fail(
        bag,
        `${path}.alt`,
        'add alt text for screen readers',
        'deck/missing-alt',
        {},
        'warning',
      );
    }
  }
  if (object.type === 'table') {
    object.rows.forEach((row, r) => {
      if (row.length !== object.columns.length) {
        fail(
          bag,
          `${path}.rows[${r}]`,
          `has ${row.length} cells, the table has ${object.columns.length} columns`,
          'deck/table-shape',
        );
      }
    });
  }
  if (object.type === 'chart') {
    object.series.forEach((series, s) => {
      if (series.values.length !== object.categories.length) {
        fail(
          bag,
          `${path}.series[${s}].values`,
          `has ${series.values.length} values for ${object.categories.length} categories`,
          'deck/chart-shape',
        );
      }
    });
    if ((object.chart === 'pie' || object.chart === 'doughnut') && object.series.length > 1) {
      fail(bag, `${path}.series`, `a ${object.chart} chart takes one series`, 'deck/chart-shape');
    }
    if (object.chart === 'pie' || object.chart === 'doughnut') {
      object.series.forEach((series, s) => {
        const negative = series.values.some((v) => v < 0);
        if (negative || series.values.every((v) => v === 0)) {
          fail(
            bag,
            `${path}.series[${s}].values`,
            `a ${object.chart} chart shows parts of a positive total, and ${negative ? 'a value here is negative' : 'every value here is zero'}; use "chart": "bar" or "column"`,
            'deck/chart-values',
          );
        }
      });
    }
  }
  if (object.type === 'block') checkBlock(object.block, `${path}.block`, deck, bag);
}

/** A widget is validated by the Page Spec itself, as a one-block page. */
function checkBlock(
  block: Record<string, unknown>,
  path: string,
  deck: DeckDocument,
  bag: DiagnosticBag,
): void {
  let checked = block;
  if (block.type === 'canvas-frame' && Array.isArray(block.widgets) && block.widgets.length > 0) {
    fail(
      bag,
      `${path}.widgets`,
      'widgets maps a layer to a block of a page, and a deck has none; remove widgets, and the layer reads as the block id its design names',
      'deck/block-widgets',
    );
    const { widgets: _widgets, ...rest } = block;
    checked = rest;
  }
  const result = validate({
    version: 1,
    meta: { title: deck.meta.title },
    ...(deck.assets === undefined ? {} : { assets: deck.assets }),
    blocks: [checked],
  });
  for (const d of result.diagnostics) {
    // Findings about the wrapper page are not about the author's block.
    if (!d.path.includes('blocks[0]')) continue;
    bag.add({
      code: d.code,
      severity: d.severity,
      message: d.message,
      path: d.path.replace(/^(\$\.)?blocks\[0\]/u, path),
      ...(d.details === undefined ? {} : { details: d.details }),
    });
  }
}
