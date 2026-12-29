/**
 * Theme resolution.
 *
 * A preset is resolved through its `extends` chain into a complete light and
 * dark token set, then emitted as CSS custom properties. This is the only place
 * a theme becomes CSS, and it can only emit declarations built from validated
 * token values — which is what makes "themes are typed data, never CSS" a
 * property of the implementation rather than a promise.
 *
 * Nonces and font policy are deliberately absent: a font stack is names only,
 * and the renderer alone decides whether a named bundled face is inlined.
 */

import { type Diagnostic, DiagnosticBag } from '../diagnostics.js';
import { RenderError } from '../errors.js';
import { suggestNames } from '../icons/icon-catalog.js';
import {
  DEFAULT_ICON_PROFILE,
  ICON_PROFILE_NAMES,
  type IconProfileName,
  isIconProfileName,
} from '../icons/icon-packs.js';
import { DEFAULT_PRESET } from './presets.js';
import { defaultRecipes, type ThemeRecipes, validateThemeRecipes } from './recipes.js';
import { builtinThemeCatalog, catalogPresetNames, type ThemeCatalog } from './theme-catalog.js';
import {
  TOKEN_SPECS,
  type Tokens,
  tokenCssValue,
  tokenVariable,
  validateTokenValue,
} from './tokens.js';

export interface ThemeInput {
  preset?: string;
  extends?: string;
  tokens?: Record<string, unknown>;
  dark?: Record<string, unknown>;
  /** Component recipe per surface; overrides the preset chain's choices. */
  recipes?: Record<string, unknown>;
  /** Icon profile: which pack and weight draw this theme's icons. */
  icons?: string;
}

export interface ResolvedTheme {
  /** Resolved preset name, which may be a user-defined name. */
  name: string;
  /** Root preset of the resolution chain. */
  base: string;
  version: number;
  description: string;
  /** Ordered chain from the root preset to the resolved preset. */
  chain: string[];
  light: Tokens;
  dark: Tokens;
  css: string;
  motionPolicy: string;
  density: string;
  /**
   * Component recipe for every surface: defaults, then the extends chain from
   * its root, then the preset itself, then the input's own `recipes`.
   */
  recipes: ThemeRecipes;
  /** Icon profile every semantic icon resolves through; the block's own pack wins. */
  icons: IconProfileName;
}

function declarations(tokens: Tokens): string {
  return Object.keys(tokens)
    .sort()
    .map((token) => `${tokenVariable(token)}:${tokenCssValue(token, tokens[token] ?? '')}`)
    .join(';');
}

const STILL_ROOTS = ':root,:root[data-theme],:root:not([data-theme="light"])';

function buildThemeCss(light: Tokens, dark: Tokens, motionDisabled: boolean): string {
  const parts = [`:root{${declarations(light)}}`];
  parts.push(
    `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${declarations(dark)}}}`,
  );
  parts.push(`:root[data-theme="dark"]{${declarations(dark)}}`);
  parts.push(`:root[data-theme="light"]{${declarations(light)}}`);
  // The scheme rules above reach specificity (0,2,0), so the zeroed duration
  // repeats their selectors and comes later; a bare `:root` would lose to the
  // dark scheme and leave transitions running.
  const still = `${STILL_ROOTS}{--ak-motion-duration:0ms}`;
  if (motionDisabled) parts.push(still);
  parts.push(`@media (prefers-reduced-motion: reduce){${still}}`);
  return parts.join('\n');
}

function coerceInput(input: unknown): ThemeInput {
  if (input === undefined || input === null) return {};
  if (typeof input === 'string') return { preset: input };
  if (typeof input === 'object' && !Array.isArray(input)) return input as ThemeInput;
  return {};
}

interface ChainResult {
  tokens: Tokens;
  dark: Tokens;
  recipes: Record<string, string>;
  icons?: IconProfileName;
  description: string;
  version: number;
  chain: string[];
}

/**
 * Non-colour overrides authored under `tokens` apply to both schemes: a font,
 * spacing, or motion choice is not a colour-scheme decision, so dark mode must
 * not silently fall back to the parent's value. An explicit dark value wins.
 */
function carryModeIndependent(
  light: Record<string, string>,
  dark: Record<string, string>,
  authoredDark: Record<string, unknown>,
): Record<string, string> {
  const carried: Record<string, string> = { ...dark };
  for (const [token, value] of Object.entries(light)) {
    if (TOKEN_SPECS[token]?.kind !== 'color' && !(token in authoredDark)) carried[token] = value;
  }
  return carried;
}

function closestHint(name: string, catalog: ThemeCatalog): string {
  const [closest] = suggestNames(name.toLowerCase(), catalogPresetNames(catalog), 1);
  return closest === undefined ? '' : `; closest: ${closest} (themes lists the presets)`;
}

/** The diagnostic for a name no built-in, project or user preset has, or none. */
export function unknownPresetMessage(name: string, catalog: ThemeCatalog): string | undefined {
  if (Object.hasOwn(catalog.entries, name)) return undefined;
  return `unknown theme preset "${name}"${closestHint(name, catalog)}`;
}

function resolveChain(
  name: string,
  catalog: ThemeCatalog,
  bag: DiagnosticBag,
  trail: string[],
): ChainResult | undefined {
  const entry = Object.hasOwn(catalog.entries, name) ? catalog.entries[name] : undefined;
  if (entry === undefined) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: 'theme.preset',
      message: unknownPresetMessage(name, catalog) as string,
      details: { known: catalogPresetNames(catalog) },
    });
    return undefined;
  }

  if (trail.includes(name)) {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: 'theme.extends',
      message: `theme preset cycle: ${[...trail, name].join(' -> ')}`,
      details: { chain: [...trail, name] },
    });
    return undefined;
  }

  let inherited: ChainResult = {
    tokens: {},
    dark: {},
    recipes: {},
    description: '',
    version: 1,
    chain: [],
  };
  if (entry.extends !== undefined) {
    const parent = resolveChain(entry.extends, catalog, bag, [...trail, name]);
    if (parent === undefined) return undefined;
    inherited = parent;
  }

  const applyOverrides = (
    key: 'tokens' | 'dark',
    overrides: Record<string, string>,
  ): Record<string, string> => {
    const merged: Record<string, string> = {};
    for (const [token, value] of Object.entries(overrides)) {
      const problem = validateTokenValue(token, value);
      if (problem !== undefined) {
        bag.add({
          code: 'POLICY_VIOLATION',
          path: `theme.${key}.${token}`,
          message: `theme token "${token}": ${problem.message}`,
          details: {
            token,
            preset: entry.name,
            ...(entry.file === undefined ? {} : { file: entry.file }),
            known: Object.keys(TOKEN_SPECS).sort(),
          },
        });
        continue;
      }
      merged[token] = value;
    }
    return merged;
  };

  const ownLight = applyOverrides('tokens', entry.tokens);
  const ownDark = carryModeIndependent(ownLight, applyOverrides('dark', entry.dark), entry.dark);
  return {
    tokens: { ...inherited.tokens, ...ownLight },
    dark: { ...inherited.dark, ...ownDark },
    // Built-in and file presets are validated when they load; this keeps a
    // hand-built catalog entry to the same closed recipe lists.
    recipes: {
      ...inherited.recipes,
      ...(entry.recipes === undefined
        ? {}
        : validateThemeRecipes(entry.recipes, 'theme.recipes', bag)),
    },
    ...(entry.icons !== undefined
      ? { icons: entry.icons }
      : inherited.icons === undefined
        ? {}
        : { icons: inherited.icons }),
    description: entry.description === '' ? inherited.description : entry.description,
    version: entry.version,
    chain: [...inherited.chain, entry.name],
  };
}

/** Fill any token a preset chain left unset, so a partial preset still renders. */
function completeTokens(
  tokens: Tokens,
  bag: DiagnosticBag,
  presetName: string,
  scheme: string,
): Tokens {
  const fallback = catalogFallbackTokens();
  const completed: Tokens = { ...tokens };
  for (const token of Object.keys(TOKEN_SPECS)) {
    if (completed[token] !== undefined) continue;
    const value = fallback[token];
    if (value === undefined) continue;
    completed[token] = value;
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      severity: 'warning',
      path: `theme.${scheme}.${token}`,
      message: `preset "${presetName}" does not declare "${token}"; the default preset value is used`,
      details: { token, preset: presetName },
    });
  }
  return completed;
}

let fallbackCache: Tokens | undefined;

function catalogFallbackTokens(): Tokens {
  if (fallbackCache === undefined) {
    const defaultEntry = builtinThemeCatalog().entries[DEFAULT_PRESET];
    fallbackCache = { ...(defaultEntry?.tokens ?? {}) };
  }
  return fallbackCache;
}

/**
 * Resolve a theme, reporting problems as diagnostics instead of throwing.
 */
export function resolveTheme(
  input: unknown,
  bag: DiagnosticBag,
  catalog: ThemeCatalog = builtinThemeCatalog(),
): ResolvedTheme | undefined {
  const themeInput = coerceInput(input);
  // `extends` names the preset to inherit from; `preset` names the result. An
  // inline theme therefore labels itself and inherits a catalog preset, while a
  // bare name (or a discovered preset file used without `extends`) resolves
  // directly through the catalog.
  const lookup = themeInput.extends ?? themeInput.preset ?? DEFAULT_PRESET;
  const root = resolveChain(lookup, catalog, bag, []);
  if (root === undefined) return undefined;
  const resolvedName = themeInput.preset ?? lookup;

  // `loadTheme` takes `unknown`, so a library caller can pass any shape here.
  const overridesAt = (key: 'tokens' | 'dark'): Record<string, unknown> => {
    const value: unknown = themeInput[key];
    if (value === undefined) return {};
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
    bag.add({
      code: 'POLICY_VIOLATION',
      path: `theme.${key}`,
      message: `theme ${key} must be an object of token values`,
    });
    return {};
  };
  const lightOverrides = overridesAt('tokens');
  const darkOverrides = overridesAt('dark');
  const applyInput = (
    key: 'tokens' | 'dark',
    base: Tokens,
    overrides: Record<string, unknown>,
  ): Tokens => {
    const merged: Tokens = { ...base };
    for (const [token, value] of Object.entries(overrides)) {
      if (!Object.hasOwn(TOKEN_SPECS, token)) {
        bag.add({
          code: 'POLICY_VIOLATION',
          path: `theme.${key}.${token}`,
          message: `theme token "${token}": unknown token`,
          details: { token, known: Object.keys(TOKEN_SPECS).sort() },
        });
        continue;
      }
      const problem = validateTokenValue(token, value);
      if (problem !== undefined) {
        bag.add({
          code: 'POLICY_VIOLATION',
          path: `theme.${key}.${token}`,
          message: `theme token "${token}": ${problem.message}`,
          details: { token },
        });
        continue;
      }
      merged[token] = String(value);
    }
    return merged;
  };

  const authoredLight = applyInput('tokens', {}, lightOverrides);
  const light = completeTokens({ ...root.tokens, ...authoredLight }, bag, resolvedName, 'tokens');
  const dark = completeTokens(
    carryModeIndependent(
      authoredLight,
      applyInput('dark', root.dark, darkOverrides),
      darkOverrides,
    ),
    bag,
    resolvedName,
    'dark',
  );
  const motionPolicy = light['motion-policy'] ?? 'full';
  // The spec envelope validates recipes already; a library caller passing
  // `loadTheme(unknown)` gets the same diagnostics here.
  const authoredRecipes =
    themeInput.recipes === undefined
      ? {}
      : validateThemeRecipes(themeInput.recipes, 'theme.recipes', bag);
  const recipes: ThemeRecipes = { ...defaultRecipes(), ...root.recipes, ...authoredRecipes };
  // Precedence: the spec's own `icons`, then the preset chain, then the default.
  let icons: IconProfileName = root.icons ?? DEFAULT_ICON_PROFILE;
  if (themeInput.icons !== undefined) {
    if (isIconProfileName(themeInput.icons)) icons = themeInput.icons;
    else {
      bag.add({
        code: 'SPEC_VALIDATION_ERROR',
        path: 'theme.icons',
        message: `"${String(themeInput.icons)}" is not an icon profile`,
        details: { allowed: [...ICON_PROFILE_NAMES] },
      });
    }
  }

  return {
    name: resolvedName,
    base: root.chain[0] ?? lookup,
    version: root.version,
    description: root.description,
    chain: root.chain,
    light,
    dark,
    css: buildThemeCss(light, dark, motionPolicy === 'none'),
    motionPolicy,
    density: light.density ?? 'comfortable',
    recipes,
    icons,
  };
}

export interface LoadThemeOptions {
  catalog?: ThemeCatalog;
}

/**
 * Load and validate a theme preset.
 *
 * Accepts a preset name (`'blueprint'`), an object with `preset`, `extends`,
 * `tokens`, `dark`, and `recipes`, or a spec-shaped theme block. Throws a `RenderError`
 * carrying every token problem when the input is invalid.
 */
export function loadTheme(input?: unknown, options: LoadThemeOptions = {}): ResolvedTheme {
  const bag = new DiagnosticBag();
  const resolved = resolveTheme(input, bag, options.catalog ?? builtinThemeCatalog());
  const errors = bag.errors();
  const first = errors[0];
  if (resolved === undefined || first !== undefined) {
    if (first === undefined) {
      throw new RenderError('INTERNAL_ERROR', 'theme resolution failed without a diagnostic');
    }
    throw new RenderError(first.code, first.message, {
      path: first.path,
      details: { ...(first.details ?? {}), diagnostics: errors },
    });
  }
  return resolved;
}

/** Diagnostics produced while resolving a theme, including completion warnings. */
export function themeDiagnostics(input: unknown, catalog: ThemeCatalog): Diagnostic[] {
  const bag = new DiagnosticBag();
  resolveTheme(input, bag, catalog);
  return bag.list();
}

export function themePresetNames(catalog: ThemeCatalog = builtinThemeCatalog()): string[] {
  return catalogPresetNames(catalog);
}
