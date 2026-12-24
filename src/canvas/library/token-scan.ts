/**
 * Reading the token definitions of a local codebase. Only data files are read:
 * design token JSON, theme presets and CSS custom properties. A JavaScript or
 * TypeScript configuration is reported and never opened, imported or run.
 * Everything stays inside the named folder.
 */
import {
  closeSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  type Stats,
  statSync,
} from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parseDocument } from 'yaml';
import { inside } from '../../assets/model-assets.js';
import { dependencyGraph, findCycles } from '../../design/dependencies.js';
import { scanJson } from '../../design/parse.js';
import type { DesignDocument, TokenType } from '../../design/types.js';
import { isNodeId } from '../../design/validate.js';
import { isPlainObject } from '../../json.js';
import { parseCssDeclarations } from '../../render/motion.js';
import { TOKEN_SPECS, validateTokenValue } from '../../theme/tokens.js';
import { literal } from './token-literals.js';

export const TOKEN_SET_KIND = 'ak-token-set';

export const TOKEN_SCAN_LIMITS = {
  depth: 16,
  entries: 20_000,
  files: 500,
  fileBytes: 1024 * 1024,
  presetBytes: 64 * 1024,
  tokens: 5_000,
  notes: 500,
  /** Values and references read from all files together. */
  declarations: 100_000,
  /** Data files opened to see whether they are theme presets. */
  candidates: 2_000,
} as const;

type Value = string | number | { token: string };

export interface ScannedToken {
  type: TokenType;
  value: Value;
  modes?: Record<string, Value>;
  /** Path inside the scanned folder, with `/` between folders. */
  source: string;
}

export interface ScanNote {
  path: string;
  name?: string;
  reason: string;
}

export interface TokenSetFile {
  kind: typeof TOKEN_SET_KIND;
  version: 1;
  tokens: Record<string, ScannedToken>;
  /** Files this build will not read, such as JavaScript configuration. */
  unsupported: ScanNote[];
  /** Values written in another form than a design holds, and how they were read. */
  converted: ScanNote[];
  /** Files, entries and values left out, and why. */
  skipped: ScanNote[];
}

const IGNORED = new Set([
  '.git',
  '.next',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'target',
  'vendor',
]);
const CODE_FILE = /\.[cm]?[jt]sx?$/i;
const CONFIG_NAME = /tailwind|theme|token|style-dictionary|design-system/i;
const PRESET_FILE = /\.(json|ya?ml)$/i;
const PRESET_NAME = /theme|preset/i;
const ROOT_SELECTORS = new Set([':root', 'html', ':host', '@theme']);
/** A theme block with none or any of its options. */
const THEME_BLOCK = /^@theme(?: (?:inline|static|reference|default))*$/;
/** A selector that reaches the whole page, whether or not its values are read. */
const LOOKS_GLOBAL =
  /(?:^|[\s,(>+~])(?::root|:host|html|body)(?![\w-])|(?:^|,)\s*(?:\*|::backdrop|\.dark(?![\w-])|\.light(?![\w-])|\[data-(?:theme|mode|color-scheme))|^@theme/i;
const DARK_SELECTORS = new Set(
  ['', ':root', 'html'].flatMap((root) => [
    `${root}.dark`,
    ...['theme', 'mode', 'color-scheme'].flatMap((key) =>
      ['"dark"', "'dark'", 'dark'].map((value) => `${root}[data-${key}=${value}]`),
    ),
  ]),
);

/** What one line of a file says about a name, before names are settled. */
type Said =
  | { kind: 'value'; type: TokenType; value: string | number; converted?: string }
  | { kind: 'alias'; target: string }
  | { kind: 'unread'; reason: string };

type Item = Said & { name: string; dark: boolean; source: string };

interface Found {
  items: Item[];
  unsupported: ScanNote[];
  skipped: ScanNote[];
}

const note = (list: ScanNote[], entry: ScanNote) => {
  if (list.length < TOKEN_SCAN_LIMITS.notes) list.push(entry);
};

/** A token id from a path or property name; undefined when none can be made. */
function tokenName(raw: string): string | undefined {
  const name = raw
    .replace(/^--/, '')
    .replace(/[^A-Za-z0-9_.:-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '');
  return isNodeId(name) ? name : undefined;
}

function add(found: Found, item: Item): void {
  if (found.items.length < TOKEN_SCAN_LIMITS.declarations) found.items.push(item);
  else if (found.items.length === TOKEN_SCAN_LIMITS.declarations) {
    // One more, so that the limit is told once.
    note(found.skipped, { path: item.source, reason: 'too many values; name a smaller folder' });
    found.items.push({ ...item, kind: 'unread', reason: '', name: '' });
  }
}

/** A written value as an item: converted, or unread with why. */
function written(name: string, raw: string | number, hint?: TokenType): Said {
  const read = literal(name, raw, hint);
  if (typeof read === 'string') return { kind: 'unread', reason: read };
  const { note: converted, ...value } = read;
  return { kind: 'value', ...value, ...(converted ? { converted } : {}) };
}

/** Where the next thing starts that a comment opener may hide in, or that is one. */
const OPENS = /\/\*|["']|\\|(?<![\w-])url\(\s*(?!["'\s])/gi;

/** The end of a string or unquoted address, its escapes passed over. */
function closing(css: string, from: number, end: string): number {
  for (let at = from; at < css.length; at += 1) {
    const next = css[at] as string;
    if (next === '\\') at += 1;
    // A string ends with its line, closed or not.
    else if (next === end || (end !== ')' && next === '\n')) return at + 1;
  }
  return css.length;
}

/**
 * The sheet with comments taken out, and braces and semicolons inside strings
 * and addresses hidden, so that neither can be read as the sheet's structure.
 */
function plain(css: string): { text: string; unclosed: boolean } {
  const out: string[] = [];
  const opens = new RegExp(OPENS);
  let at = 0;
  for (;;) {
    const found = opens.exec(css);
    if (!found) break;
    const [open] = found;
    let next = found.index + open.length;
    out.push(css.slice(at, found.index));
    if (open === '/*') {
      const close = css.indexOf('*/', next);
      if (close < 0) return { text: out.join(''), unclosed: true };
      out.push(' ');
      next = close + 2;
    } else if (open === '\\') {
      next += 1;
      // An escaped mark is part of a name, never structure.
      out.push(css.slice(found.index, next).replace(/[{};]/g, '\u0001'));
    } else {
      next = closing(css, next, open.length === 1 ? open : ')');
      out.push(css.slice(found.index, next).replace(/[{};]/g, '\u0001'));
    }
    at = next;
    opens.lastIndex = next;
  }
  out.push(css.slice(at));
  return { text: out.join(''), unclosed: false };
}

type Scope = 'dark' | 'base' | 'negated' | null;

/** What one block's prelude says. */
type Prelude =
  /** A wrapper that changes nothing, or that asks for the dark scheme. */
  | { kind: 'group'; dark: boolean }
  | { kind: 'rule'; selectors: string[] }
  /** A colour scheme query turned around, or any other condition. */
  | { kind: 'negated' }
  | { kind: 'condition' };

function readPrelude(prelude: string): Prelude {
  const text = prelude.replace(/\s+/g, ' ').trim();
  const lower = text.toLowerCase();
  const tight = lower.replaceAll(' ', '');
  if (THEME_BLOCK.test(lower)) return { kind: 'rule', selectors: ['@theme'] };
  if (tight.startsWith('@layer')) return { kind: 'group', dark: false };
  if (tight.startsWith('@media') && tight.includes('prefers-color-scheme')) {
    if (/\bnot\b/.test(lower)) return { kind: 'negated' };
    if (tight.includes('prefers-color-scheme:dark')) return { kind: 'group', dark: true };
  }
  if (text.startsWith('@')) return { kind: 'condition' };
  return { kind: 'rule', selectors: text.split(',').map((s) => s.trim()) };
}

/**
 * What a selector list says of the whole page. `within` is what the selector it
 * is nested in said: there only `&` and `.dark &` forms still mean the page.
 */
function ofPage(selectors: readonly string[], within: 'base' | 'dark' | undefined) {
  let dark = within === 'dark';
  for (const selector of selectors) {
    if (within === undefined) {
      if (DARK_SELECTORS.has(selector)) dark = true;
      else if (!ROOT_SELECTORS.has(selector)) return undefined;
    } else if (selector !== '&') {
      const as = selector.startsWith('&')
        ? `:root${selector.slice(1)}`
        : selector.endsWith(' &')
          ? selector.slice(0, -2)
          : undefined;
      if (as === undefined || !DARK_SELECTORS.has(as)) return undefined;
      dark = true;
    }
  }
  return dark ? 'dark' : 'base';
}

/** Which mode the blocks around a declaration put it in; null when it is not global. */
function cssMode(context: readonly string[], read: (prelude: string) => Prelude): Scope {
  let dark = false;
  let page: 'base' | 'dark' | undefined;
  for (const prelude of context) {
    const said = read(prelude);
    if (said.kind === 'negated') return 'negated';
    if (said.kind === 'condition') return null;
    if (said.kind === 'group') dark ||= said.dark;
    else {
      page = ofPage(said.selectors, page);
      if (page === undefined) return null;
    }
  }
  if (page === undefined) return null;
  return dark ? 'dark' : page;
}

/** `var(--name)` and nothing else; the name that follows `--`. */
const VAR = /^var\(\s*--([A-Za-z0-9_-]+)\s*\)$/;

function readCss(text: string, source: string, found: Found): void {
  const sheet = plain(text);
  if (sheet.unclosed)
    note(found.skipped, {
      path: source,
      reason: 'a comment is never closed; what follows it is not read',
    });
  const { found: declarations, tooDeep } = parseCssDeclarations(sheet.text);
  if (tooDeep) note(found.skipped, { path: source, reason: 'blocks are nested too deeply' });
  // Each prelude and each chain of blocks is read once, so that the work grows
  // with the size of the file and not with how often a block is returned to.
  const preludes = new Map<string, Prelude>();
  const read = (prelude: string): Prelude => {
    let known = preludes.get(prelude);
    if (!known) {
      known = readPrelude(prelude);
      preludes.set(prelude, known);
    }
    return known;
  };
  const scopes = new Map<number, Scope>();
  let negated = false;
  /** Blocks that reach the page but are not read, each told once. */
  const unread = new Set<number>();
  for (const { property, value, context, scope: chain } of declarations) {
    if (!property.startsWith('--')) continue;
    let scope = scopes.get(chain);
    if (scope === undefined) {
      scope = cssMode(context, read);
      scopes.set(chain, scope);
    }
    if (scope === 'negated') {
      if (!negated)
        note(found.skipped, { path: source, reason: 'a negated colour scheme query is left out' });
      negated = true;
    }
    if (scope === null && !unread.has(chain) && context.some((p) => LOOKS_GLOBAL.test(p.trim()))) {
      unread.add(chain);
      const where = context
        .map((p) => p.replace(/\s+/g, ' ').trim())
        .join(' ')
        .replaceAll('\u0001', '')
        .slice(0, 120);
      note(found.skipped, {
        path: source,
        reason: `custom properties under "${where}" are not read`,
      });
    }
    if (scope === null || scope === 'negated') continue;
    // The parser lowercases property names, so references are lowercased too.
    const name = tokenName(property);
    if (!name) {
      note(found.skipped, { path: source, reason: 'a property name cannot be a token name' });
      continue;
    }
    const dark = scope === 'dark';
    const alias = VAR.exec(value);
    const target = alias ? tokenName((alias[1] as string).toLowerCase()) : undefined;
    const said: Said = target ? { kind: 'alias', target } : written(name, value);
    add(found, { ...said, name, dark, source });
  }
}

const DTCG_TYPES: Record<string, TokenType> = {
  color: 'color',
  dimension: 'number',
  number: 'number',
  fontWeight: 'number',
  fontFamily: 'font',
};

function readDtcg(value: unknown, source: string, found: Found): void {
  const stack: Array<{ at: unknown; path: string[]; type: string | undefined }> = [
    { at: value, path: [], type: undefined },
  ];
  while (stack.length > 0) {
    const { at, path, type: inherited } = stack.pop() as (typeof stack)[number];
    if (!isPlainObject(at)) continue;
    const type = typeof at.$type === 'string' ? at.$type : inherited;
    if (!Object.hasOwn(at, '$value')) {
      const keys = Object.keys(at).filter((key) => !key.startsWith('$'));
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i] as string;
        stack.push({ at: at[key], path: [...path, key], type });
      }
      continue;
    }
    const name = tokenName(path.join('.'));
    if (!name) {
      note(found.skipped, { path: source, reason: 'a token path cannot be a token name' });
      continue;
    }
    let held: unknown = at.$value;
    if (typeof held === 'string' && held.startsWith('{') && held.endsWith('}')) {
      const target = tokenName(held.slice(1, -1));
      if (target) add(found, { kind: 'alias', target, name, dark: false, source });
      continue;
    }
    const known = type && Object.hasOwn(DTCG_TYPES, type) ? DTCG_TYPES[type] : undefined;
    if (!known) {
      note(found.skipped, { path: source, name, reason: 'the token type is not supported' });
      continue;
    }
    if (known === 'color' && isPlainObject(held)) held = held.hex;
    if (known === 'font' && Array.isArray(held)) held = held[0];
    if (isPlainObject(held) && held.unit === 'px') held = held.value;
    if (isPlainObject(held) && held.unit === 'rem') held = `${held.value}rem`;
    if (typeof held !== 'string' && typeof held !== 'number') {
      note(found.skipped, { path: source, name, reason: 'the value is not supported' });
      continue;
    }
    add(found, { ...written(name, held, known), name, dark: false, source });
  }
}

/** A theme preset: `tokens` and `dark`, keyed by the built-in token names. */
function readPreset(value: unknown, source: string, found: Found): boolean {
  if (!isPlainObject(value) || !isPlainObject(value.tokens)) return false;
  if (!Object.keys(value.tokens).some((key) => Object.hasOwn(TOKEN_SPECS, key))) return false;
  for (const [field, dark] of [
    ['tokens', false],
    ['dark', true],
  ] as const) {
    const map = value[field];
    if (!isPlainObject(map)) continue;
    for (const [name, raw] of Object.entries(map)) {
      const spec = Object.hasOwn(TOKEN_SPECS, name) ? TOKEN_SPECS[name] : undefined;
      if (!spec || validateTokenValue(name, raw) !== undefined) {
        const id = tokenName(name);
        note(found.skipped, {
          path: source,
          ...(id ? { name: id } : {}),
          reason: 'not a valid theme token value',
        });
        continue;
      }
      const hint =
        spec.kind === 'color' ? 'color' : spec.kind === 'font-stack' ? 'font' : undefined;
      add(found, { ...written(name, raw as string | number, hint), name, dark, source });
    }
  }
  return true;
}

function parseData(text: string, yaml: boolean): unknown {
  if (!yaml) {
    if (scanJson(text).problem) throw new Error('duplicate keys, or too large or deep');
    return JSON.parse(text);
  }
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) throw new Error('not valid YAML');
  return document.toJS({ maxAliasCount: 0 });
}

/** Read a file already known to be inside the folder, never past the cap. */
function readCapped(file: string, cap: number): string | undefined {
  if (statSync(file).size > cap) return undefined;
  const handle = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(cap + 1);
    let length = 0;
    for (;;) {
      const read = readSync(handle, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
      if (length > cap) return undefined;
    }
    return buffer.toString('utf8', 0, length).replace(/^\uFEFF/, '');
  } finally {
    closeSync(handle);
  }
}

/**
 * Whether a file is a token set such as a scan writes: a result, never a source,
 * so it may be written again. Its kind is the first thing in it, so only the
 * start is read and a result of any size is known.
 */
function holdsTokenSet(file: string): boolean {
  const start = Buffer.alloc(256);
  let length = 0;
  try {
    const handle = openSync(file, 'r');
    try {
      length = readSync(handle, start, 0, start.length, 0);
    } finally {
      closeSync(handle);
    }
  } catch {
    return false;
  }
  return TOKEN_SET_START.test(start.toString('utf8', 0, length));
}
const TOKEN_SET_START = new RegExp(`^\\uFEFF?\\s*\\{\\s*"kind"\\s*:\\s*"${TOKEN_SET_KIND}"`);

type Kind = 'css' | 'dtcg' | 'preset' | 'data' | 'code';
function kindOfFile(name: string, folder: string): Kind | undefined {
  const lower = name.toLowerCase();
  if (lower.endsWith('.css')) return 'css';
  if (lower === 'tokens.json' || lower.endsWith('.tokens.json') || lower.endsWith('.tokens'))
    return 'dtcg';
  // Named as a theme, so it is told when it is not one; any other data file
  // counts only when what it holds is a preset.
  if (PRESET_FILE.test(name))
    return PRESET_NAME.test(name) || PRESET_NAME.test(folder) ? 'preset' : 'data';
  return CODE_FILE.test(name) && CONFIG_NAME.test(name) ? 'code' : undefined;
}

/**
 * Scan `folder`. Throws when it is not a readable folder. The path of every file
 * it meant to read is added to `opened`, for a caller that must not write one.
 */
export function scanTokens(folder: string, opened: string[] = []): TokenSetFile {
  const root = realpathSync(folder);
  if (!statSync(root).isDirectory()) throw new Error('not a folder');
  const found: Found = { items: [], unsupported: [], skipped: [] };
  let candidates = 0;
  let entries = 0;
  let files = 0;
  const shown = (path: string) => relative(root, path).split(sep).join('/').slice(0, 300);

  const read = (path: string, real: string, kind: Kind): void => {
    const source = shown(path);
    if (kind === 'code') {
      note(found.unsupported, {
        path: source,
        reason: 'JavaScript and TypeScript configuration is not read or run',
      });
      return;
    }
    if (kind !== 'css' && holdsTokenSet(real)) return;
    opened.push(path, ...(real === path ? [] : [real]));
    const count = () => {
      files += 1;
      if (files <= TOKEN_SCAN_LIMITS.files) return true;
      note(found.skipped, { path: source, reason: 'too many token files; name a smaller folder' });
      return false;
    };
    const cap =
      kind === 'preset' || kind === 'data'
        ? TOKEN_SCAN_LIMITS.presetBytes
        : TOKEN_SCAN_LIMITS.fileBytes;
    if (kind === 'data') {
      candidates += 1;
      if (candidates > TOKEN_SCAN_LIMITS.candidates) return;
      try {
        const text = readCapped(real, cap);
        const value = text === undefined ? undefined : parseData(text, /\.ya?ml$/i.test(path));
        const preset = isPlainObject(value) && isPlainObject(value.tokens);
        if (
          preset &&
          Object.keys(value.tokens as object).some((k) => Object.hasOwn(TOKEN_SPECS, k))
        )
          if (count()) readPreset(value, source, found);
      } catch {
        // Not named as a token file, so not the scan's to complain about.
      }
      return;
    }
    if (!count()) return;
    try {
      const text = readCapped(real, cap);
      if (text === undefined)
        note(found.skipped, { path: source, reason: `larger than ${cap} bytes` });
      else if (kind === 'css') readCss(text, source, found);
      else {
        const value = parseData(text, /\.ya?ml$/i.test(path));
        if (kind === 'dtcg') readDtcg(value, source, found);
        else if (!readPreset(value, source, found))
          note(found.skipped, { path: source, reason: 'not a theme preset' });
      }
    } catch {
      note(found.skipped, { path: source, reason: 'cannot be read or parsed' });
    }
  };

  const walk = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      note(found.skipped, { path: shown(dir), reason: 'the folder cannot be read' });
      return;
    }
    for (const name of names) {
      if (entries >= TOKEN_SCAN_LIMITS.entries) {
        note(found.skipped, { path: shown(dir), reason: 'too many files; name a smaller folder' });
        return;
      }
      entries += 1;
      const path = join(dir, name);
      let stat: Stats;
      let real = path;
      try {
        stat = lstatSync(path);
        if (stat.isSymbolicLink()) {
          real = realpathSync(path);
          if (!inside(root, real)) {
            note(found.skipped, {
              path: shown(path),
              reason: 'refused: the link leaves the folder',
            });
            continue;
          }
          stat = statSync(real);
          if (stat.isDirectory()) {
            note(found.skipped, { path: shown(path), reason: 'a linked folder is not followed' });
            continue;
          }
        }
      } catch {
        note(found.skipped, { path: shown(path), reason: 'cannot be read' });
        continue;
      }
      if (stat.isDirectory()) {
        if (IGNORED.has(name)) continue;
        if (depth >= TOKEN_SCAN_LIMITS.depth)
          note(found.skipped, { path: shown(path), reason: 'folders are nested too deeply' });
        else walk(path, depth + 1);
        continue;
      }
      const kind = stat.isFile() ? kindOfFile(name, shown(dir)) : undefined;
      if (kind) read(path, real, kind);
    }
  };
  walk(root, 0);
  return assemble(found);
}

const shownValue = (said: Said): string =>
  said.kind === 'value'
    ? String(said.value).slice(0, 80)
    : said.kind === 'alias'
      ? `the reference to ${said.target}`
      : 'an unread value';

/**
 * Settle names. Within a file the last line wins, as in CSS; between files the
 * first in path order does. Whatever is not used is reported.
 */
function assemble({ items, unsupported, skipped }: Found): TokenSetFile {
  const settled = new Map<string, Item>();
  for (const item of items) {
    if (item.name === '') continue;
    const key = `${item.dark ? 'dark' : 'base'} ${item.name}`;
    const held = settled.get(key);
    // A name handed through to itself, as a theme block does, says nothing new.
    const itself = (said: Item) => said.kind === 'alias' && said.target === said.name;
    if (held && itself(item)) continue;
    if (!held || itself(held)) settled.set(key, item);
    else if (held.source === item.source) {
      if (shownValue(held) !== shownValue(item))
        note(skipped, {
          path: item.source,
          name: item.name,
          reason: `set again later in the file; ${shownValue(held)} is not used`,
        });
      settled.set(key, item);
    } else if (shownValue(held) !== shownValue(item))
      note(skipped, {
        path: item.source,
        name: item.name,
        reason: `already taken from ${held.source}`,
      });
  }
  const tokens = new Map<string, ScannedToken>();
  const converted: ScanNote[] = [];
  const full = (name: string, source: string) =>
    note(skipped, { path: source, name, reason: 'too many tokens' });
  /** Base aliases by what they name, so each is looked at once. */
  const waiting = new Map<string, Array<Item & { kind: 'alias' }>>();
  const dark: Item[] = [];
  for (const item of settled.values()) {
    if (item.kind === 'unread')
      note(skipped, { path: item.source, name: item.name, reason: item.reason });
    else if (item.dark) dark.push(item);
    else if (item.kind === 'alias') {
      const list = waiting.get(item.target);
      if (list) list.push(item);
      else waiting.set(item.target, [item]);
    } else if (tokens.size >= TOKEN_SCAN_LIMITS.tokens) full(item.name, item.source);
    else {
      tokens.set(item.name, { type: item.type, value: item.value, source: item.source });
      if (item.converted)
        note(converted, { path: item.source, name: item.name, reason: item.converted });
    }
  }
  // An alias takes the type of what it ends at.
  const ready = [...tokens.keys()];
  while (ready.length > 0) {
    const target = ready.pop() as string;
    for (const alias of waiting.get(target) ?? []) {
      if (tokens.size >= TOKEN_SCAN_LIMITS.tokens) {
        full(alias.name, alias.source);
        continue;
      }
      tokens.set(alias.name, {
        type: (tokens.get(target) as ScannedToken).type,
        value: { token: target },
        source: alias.source,
      });
      ready.push(alias.name);
    }
    waiting.delete(target);
  }
  for (const list of waiting.values())
    for (const alias of list)
      note(skipped, {
        path: alias.source,
        name: alias.name,
        reason: 'refers to a token that was not read, or to itself',
      });
  for (const item of dark) {
    if (item.kind === 'unread') continue;
    const target = item.kind === 'alias' ? tokens.get(item.target) : undefined;
    if (item.kind === 'alias' && !target) {
      note(skipped, {
        path: item.source,
        name: item.name,
        reason: 'refers to a token that was not read',
      });
      continue;
    }
    const type = item.kind === 'alias' ? (target as ScannedToken).type : item.type;
    const held = tokens.get(item.name);
    if (!held || held.type !== type)
      note(skipped, {
        path: item.source,
        name: item.name,
        reason: 'a dark value needs a base value of its type',
      });
    else {
      held.modes = { dark: item.kind === 'alias' ? { token: item.target } : item.value };
      if (item.kind === 'value' && item.converted)
        note(converted, { path: item.source, name: item.name, reason: item.converted });
    }
  }
  // Dark aliases can close a loop the base values do not have.
  const graph = dependencyGraph({
    nodes: {},
    tokens: Object.fromEntries(tokens),
  } as unknown as DesignDocument);
  for (const cycle of findCycles(graph))
    for (const key of cycle) {
      const name = key.slice('token:'.length);
      const held = tokens.get(name);
      if (!held?.modes) continue;
      delete held.modes;
      note(skipped, {
        path: held.source,
        name,
        reason: `dark values loop: ${[...cycle, cycle[0]].slice(0, 8).join(' -> ')}`,
      });
    }
  return {
    kind: TOKEN_SET_KIND,
    version: 1,
    tokens: Object.fromEntries([...tokens].sort(([a], [b]) => (a < b ? -1 : 1))),
    unsupported,
    converted,
    skipped,
  };
}
