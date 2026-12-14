/**
 * Diagnostics for a spec whose outer shape is wrong: a root field the schema
 * does not have, `meta` or `theme` written as a string, a page field outside
 * `meta`, or a block that names its type under another key.
 *
 * Each message names the supported shape in one line, so an agent can repair
 * the spec from the diagnostic alone, without another catalog call.
 */

import type { DiagnosticBag, DiagnosticInput, FixHint } from '../diagnostics.js';
import { suggestNames } from '../icons/icon-catalog.js';
import { renameFixHints } from '../registry/fix-hints.js';
import { presetNames } from '../theme/presets.js';

/** Root fields of a Page Spec, in schema order. */
export const ROOT_FIELDS: readonly string[] = [
  'version',
  'meta',
  'theme',
  'policy',
  'state',
  'datasets',
  'blocks',
];

/** Fields of `meta`. */
export const META_FIELDS: readonly string[] = ['title', 'description', 'locale', 'slug'];

/** Keys an author uses for a block's type when `type` is missing. */
const TYPE_ALIASES: readonly string[] = [
  'name',
  'kind',
  'block',
  'component',
  'blockType',
  'widget',
];

/** A JSON Schema editor hint; carries no meaning, so it is not reported. */
const IGNORED_ROOT_FIELDS: readonly string[] = ['$schema'];

const nearest = (value: string, candidates: readonly string[]): string | undefined =>
  suggestNames(value.toLowerCase(), candidates, 1)[0];

/**
 * Warn about each root field the schema does not have. The compiler ignores
 * them, so a misplaced `title` or a `metadata` block would otherwise vanish
 * without a word. A warning, not an error: such specs compiled before.
 */
export function reportUnknownRootFields(
  document: Record<string, unknown>,
  bag: DiagnosticBag,
): void {
  const present = Object.keys(document);
  for (const key of present) {
    if (ROOT_FIELDS.includes(key) || IGNORED_ROOT_FIELDS.includes(key)) continue;
    const path = `$.${/^[A-Za-z_$][\w$]*$/u.test(key) ? key : `[${JSON.stringify(key)}]`}`;
    if (META_FIELDS.includes(key)) {
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        severity: 'warning',
        path,
        message: `"${key}" belongs in meta: meta: { ${key}: … }; ignored here`,
        details: { allowed: [...ROOT_FIELDS] },
      });
      continue;
    }
    const closest = nearest(
      key,
      ROOT_FIELDS.filter((field) => !present.includes(field)),
    );
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path,
      message: `unknown root field "${key}"${closest === undefined ? '' : `; closest: ${closest}`} (root fields: ${ROOT_FIELDS.join(', ')}); ignored`,
      details: { allowed: [...ROOT_FIELDS] },
      fixes: renameFixHints(key, ROOT_FIELDS, present),
    });
  }
}

/** The diagnostic for a `meta` that is missing or not an object. */
export function metaShapeDiagnostic(document: Record<string, unknown>): DiagnosticInput {
  const value = document.meta;
  const base = {
    code: 'SPEC_VALIDATION_ERROR' as const,
    path: '$.meta',
    details: { allowed: [...META_FIELDS] },
  };
  if (typeof value === 'string' && value.trim() !== '') {
    return {
      ...base,
      message: `expected a meta object: meta: { title: ${JSON.stringify(value)} }`,
      fixes: [{ rule: 'meta/wrap-title', classification: 'safe', replaceWith: { title: value } }],
    };
  }
  if (value !== undefined) {
    return { ...base, message: 'expected a meta object: meta: { title: "…" }' };
  }
  const present = Object.keys(document);
  const misplaced = present.filter((key) => META_FIELDS.includes(key));
  const renamed = present.find(
    (key) => !ROOT_FIELDS.includes(key) && nearest(key, ['meta']) === 'meta',
  );
  const hint =
    renamed !== undefined
      ? `; rename "${renamed}" to "meta"`
      : misplaced.length > 0
        ? `; move ${misplaced.map((key) => `"${key}"`).join(', ')} into it`
        : '';
  return { ...base, message: `"meta" is required: meta: { title: "…" }${hint}` };
}

/** The message tail for an unknown meta field: the near field, then the list. */
export function metaFieldHint(key: string, present: readonly string[]): string {
  const closest = nearest(
    key,
    META_FIELDS.filter((field) => !present.includes(field)),
  );
  return `${closest === undefined ? '' : `; closest: ${closest}`} (meta fields: ${META_FIELDS.join(', ')}; other text goes in a block)`;
}

/** The diagnostic for a `theme` that is not an object. */
export function themeShapeDiagnostic(value: unknown): DiagnosticInput {
  const base = { code: 'SPEC_VALIDATION_ERROR' as const, path: '$.theme' };
  if (typeof value !== 'string') {
    return { ...base, message: 'expected a theme object: theme: { preset: "editorial" }' };
  }
  const presets = presetNames();
  const known = presets.includes(value);
  const closest = known ? value : nearest(value, presets);
  return {
    ...base,
    message: `expected a theme object: theme: { preset: ${JSON.stringify(closest ?? value)} }${known ? '' : ' (themes lists the presets)'}`,
    ...(closest === undefined
      ? {}
      : {
          fixes: [
            {
              rule: 'theme/wrap-preset',
              classification: known ? 'safe' : 'ambiguous',
              replaceWith: { preset: closest },
            },
          ],
        }),
  };
}

/**
 * The diagnostic for a block without a string `type`. A block that names its
 * type under another key (`name: hero`) is reported at that key with a rename
 * to `type`, safe when the value is a known block type.
 */
export function missingTypeDiagnostic(
  entry: Record<string, unknown>,
  path: string,
  isBlockType: (type: string) => boolean,
  closestTypes: (type: string) => string[],
): DiagnosticInput {
  const alias = TYPE_ALIASES.find(
    (key) => typeof entry[key] === 'string' && entry.type === undefined,
  );
  if (alias === undefined) {
    return {
      code: 'SPEC_VALIDATION_ERROR',
      path: `${path}.type`,
      message: 'each block requires a "type" (catalog or search-catalog lists every type)',
    };
  }
  const value = entry[alias] as string;
  const known = isBlockType(value);
  const closest = known ? [] : closestTypes(value);
  const fixes: FixHint[] = [
    { rule: 'block/type-key', classification: known ? 'safe' : 'ambiguous', renameTo: 'type' },
  ];
  return {
    code: 'SPEC_VALIDATION_ERROR',
    path: `${path}.${alias}`,
    message: known
      ? `use "type", not "${alias}": type: ${JSON.stringify(value)}`
      : `use "type", not "${alias}"; "${value}" is not a block type${closest.length === 0 ? '' : `; closest: ${closest.join(', ')}`}`,
    details: { expected: 'type', ...(closest.length === 0 ? {} : { closest }) },
    fixes,
  };
}
