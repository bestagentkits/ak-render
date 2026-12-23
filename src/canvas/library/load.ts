/**
 * The one way text becomes a library. The text is untrusted: it is bounded
 * before it is parsed, and its definitions, tokens and assets are validated as
 * a design that holds only them, so the same rules refuse markup and script
 * keys, bad values and dependency cycles.
 */
import { DESIGN_LIMITS } from '../../design/limits.js';
import { scanJson } from '../../design/parse.js';
import type { DesignDocument, Token } from '../../design/types.js';
import { validateDesign } from '../../design/validate.js';
import { isPlainObject } from '../../json.js';
import { hashOf } from './hashes.js';
import {
  LIBRARY_ID,
  LIBRARY_KIND,
  LIBRARY_VERSION,
  type Library,
  type LibraryFile,
  type LibraryProblem,
} from './types.js';

export type LibraryResult =
  | { ok: true; library: Library; warnings: LibraryProblem[] }
  | { ok: false; problems: LibraryProblem[] };

const FIELDS = new Set([
  'kind',
  'version',
  'id',
  'release',
  'name',
  'license',
  'provenance',
  'notices',
  'requires',
  'children',
  'nodes',
  'tokens',
  'assets',
]);

const problem = (
  code: string,
  path: string,
  message: string,
  severity: LibraryProblem['severity'] = 'error',
): LibraryProblem => ({ code, severity, path, message });
const refuse = (code: string, path: string, message: string): LibraryResult => ({
  ok: false,
  problems: [problem(code, path, message)],
});

/** A literal of each type, to stand in for a token the library only requires. */
const PLACEHOLDER = { color: '#000000', number: 1, font: 'serif' } as const;

export function parseLibrary(source: string): LibraryResult {
  if (source.length > DESIGN_LIMITS.sourceLength)
    return refuse('DESIGN_BOUNDS', '$', 'the library is larger than the limit');
  const found = scanJson(source).problem;
  if (found === 'many') return refuse('DESIGN_BOUNDS', '$', 'the library holds too many values');
  if (found === 'deep') return refuse('DESIGN_BOUNDS', '$', 'the library is nested too deeply');
  if (found) return refuse('DESIGN_PARSE', '$', 'the library has a duplicate key');
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return refuse('DESIGN_PARSE', '$', 'the library is not valid JSON');
  }
  return readLibrary(value);
}

export function readLibrary(value: unknown): LibraryResult {
  if (!isPlainObject(value) || value.kind !== LIBRARY_KIND)
    return refuse('LIBRARY_INVALID', '$.kind', `not a library file: kind must be ${LIBRARY_KIND}`);
  if (value.version !== LIBRARY_VERSION)
    return refuse('DESIGN_VERSION', '$.version', `this build reads version ${LIBRARY_VERSION}`);
  if (typeof value.id !== 'string' || !LIBRARY_ID.test(value.id))
    return refuse(
      'LIBRARY_INVALID',
      '$.id',
      'a library id is up to 32 letters, digits, "_", "." or "-"',
    );
  const requires = value.requires ?? [];
  if (
    !Array.isArray(requires) ||
    requires.length > DESIGN_LIMITS.tokens ||
    !requires.every(
      (entry) =>
        isPlainObject(entry) &&
        typeof entry.name === 'string' &&
        typeof entry.type === 'string' &&
        Object.hasOwn(PLACEHOLDER, entry.type),
    )
  )
    return refuse('LIBRARY_INVALID', '$.requires', 'each entry is a token name and type');
  const tokens = value.tokens ?? {};
  if (!isPlainObject(tokens))
    return refuse('LIBRARY_INVALID', '$.tokens', 'expected an object of tokens');
  const stand: Record<string, Token> = {};
  for (const { name, type } of requires as Array<{
    name: string;
    type: keyof typeof PLACEHOLDER;
  }>) {
    if (Object.hasOwn(tokens, name))
      return refuse('LIBRARY_INVALID', '$.requires', 'a required token is one the library lacks');
    Object.defineProperty(stand, name, {
      value: { type, value: PLACEHOLDER[type] },
      enumerable: true,
    });
  }
  // The library as a design of its own, so one set of rules covers both.
  const design: Record<string, unknown> = {
    format: 'akdesign',
    version: 1,
    id: value.id,
    children: value.children,
    nodes: value.nodes,
    tokens: Object.fromEntries([...Object.entries(tokens), ...Object.entries(stand)]),
    libraries: [
      {
        id: value.id,
        release: value.release,
        sha256: '0'.repeat(64),
        ...(value.name === undefined ? {} : { name: value.name }),
        ...(value.license === undefined ? {} : { license: value.license }),
        ...(value.provenance === undefined ? {} : { provenance: value.provenance }),
        ...(value.notices === undefined ? {} : { notices: value.notices }),
        components: [],
        tokens: [],
        assets: [],
      },
    ],
  };
  if (value.assets !== undefined) design.assets = value.assets;
  const found = validateDesign(design);
  const problems: LibraryProblem[] = found.map(({ code, severity, path, message }) => ({
    code,
    severity,
    path: path.replace('$.libraries[0]', '$'),
    message,
  }));
  // A command cannot write what it does not know, so a definition may not carry it.
  for (const entry of problems) if (entry.code === 'DESIGN_UNKNOWN') entry.severity = 'error';
  if (problems.some((p) => p.severity === 'error')) return { ok: false, problems };
  const { nodes, children } = design as unknown as DesignDocument;
  for (const id of children)
    if (nodes[id]?.type !== 'component')
      return refuse('LIBRARY_INVALID', `$.nodes.${id}`, 'every top-level entry is a component');
  const warnings = [
    ...problems,
    ...Object.keys(value)
      .filter((key) => !FIELDS.has(key))
      .map((key) =>
        problem('DESIGN_UNKNOWN', `$.${key.slice(0, 64)}`, 'unknown field is ignored', 'warning'),
      ),
  ];
  const content = Object.fromEntries(Object.entries(value).filter(([key]) => FIELDS.has(key)));
  return {
    ok: true,
    library: { ...(content as unknown as LibraryFile), sha256: hashOf(content) },
    warnings,
  };
}
