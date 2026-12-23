/**
 * YAML and JSON forms of a design. JSON is the `.akdesign` file itself. YAML is
 * the same value, and is written only when reading it back gives that value.
 * Both are read through `parseDesign`, so its diagnostics apply.
 */
import {
  Composer,
  type Document,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  Lexer,
  Parser,
  stringify,
} from 'yaml';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { parseDesign, scanJson } from '../../design/parse.js';
import { serializeDesign } from '../../design/serialize.js';
import type { DesignDocument } from '../../design/types.js';
import {
  type CanvasIoCode,
  type CanvasIoDiagnostic,
  CanvasIoError,
  type CanvasIoFailure,
  failure,
  firstError,
} from './diagnostics.js';
import { CANVAS_IO_LIMITS, SHALLOWER, SMALLER, stepFor } from './limits.js';

export type DesignTextFormat = 'json' | 'yaml';

export type DesignFromTextResult =
  | { ok: true; document: DesignDocument; diagnostics: CanvasIoDiagnostic[] }
  | CanvasIoFailure;

export type DesignToTextResult = { ok: true; text: string } | CanvasIoFailure;

const refuse = (code: CanvasIoCode, message: string) => new CanvasIoError(code, '$', message);

const TOO_DEEP = `the file is nested too deeply; ${SHALLOWER}`;

/** The lexer's mark before the source of a plain or block scalar. */
const SCALAR_MARK = '\u001f';
const PLAIN_TAGS = new Set(['!!map', '!!seq', '!!str']);

/**
 * One pass of the lexer before anything is built. It bounds the tokens, which
 * every construct of a hostile file must spend, and refuses what a design never
 * needs: anchors, aliases, directives and tags that change a value's type.
 */
function checkTokens(source: string): void {
  let count = 0;
  let depth = 0;
  let flows = 0;
  let scalar = false;
  let quoted = 0;
  let line = 1;
  for (const token of new Lexer().lex(source)) {
    // A block scalar is one token, and the parser still splits it into its lines.
    count += 1;
    if (token !== '\n' && token !== '\r\n')
      for (let at = token.indexOf('\n'); at >= 0; at = token.indexOf('\n', at + 1)) count += 1;
    if (count > CANVAS_IO_LIMITS.yamlTokens)
      throw refuse(
        'DESIGN_BOUNDS',
        'the file holds too many values to be read as YAML; give the design as JSON',
      );
    if (token === '\n' || token === '\r\n') line += 1;
    if (scalar) {
      scalar = false;
      continue;
    }
    const first = token[0];
    if (first === '"') {
      // The parser builds these one character at a time.
      quoted += token.length;
      if (quoted > CANVAS_IO_LIMITS.yamlQuoted)
        throw refuse(
          'DESIGN_BOUNDS',
          'the file has too much double-quoted text to be read as YAML; give the design as JSON',
        );
    }
    if (token === SCALAR_MARK) scalar = true;
    else if (first === '&' || first === '*')
      throw refuse('DESIGN_PARSE', 'YAML anchors and aliases are not accepted');
    else if (first === '!' && !PLAIN_TAGS.has(token))
      throw refuse(
        'DESIGN_PARSE',
        `line ${line}: the YAML tag ${token.slice(0, 40)} is not accepted`,
      );
    else if (first === '%') throw refuse('DESIGN_PARSE', 'YAML directives are not accepted');
    else if (first === '[' || first === '{') {
      depth += 1;
      flows += 1;
      if (flows > CANVAS_IO_LIMITS.yamlFlows)
        throw refuse(
          'DESIGN_BOUNDS',
          'the file has too many [ and { to be read as YAML; give the design as JSON, or write it in indented blocks',
        );
      if (depth > DESIGN_LIMITS.jsonDepth) throw refuse('DESIGN_BOUNDS', TOO_DEEP);
    } else if (first === ']' || first === '}') {
      depth -= 1;
      if (depth < 0) throw refuse('DESIGN_PARSE', `line ${line}: ${first} closes nothing`);
    }
  }
}

type ErrorSink = (at: unknown, code: string, message: string) => void;

type CstToken = ReturnType<Parser['parse']> extends Generator<infer T> ? T : never;

/**
 * The parser's tokens, up to the first the composer would record without
 * reporting: an `error`, an end marker with no document, or an unknown kind.
 */
function* checked(tokens: Iterable<CstToken>): Generator<CstToken> {
  let open = false;
  for (const token of tokens) {
    if (token.type === 'document') open = true;
    else if (token.type === 'doc-end' && open) open = false;
    else if (
      token.type !== 'comment' &&
      token.type !== 'newline' &&
      token.type !== 'space' &&
      token.type !== 'byte-order-mark'
    )
      throw refuse('DESIGN_PARSE', 'the file is not valid YAML');
    yield token;
  }
}

/**
 * The one document of the source. The composer keeps going after an error and
 * keeps every one, which a hostile file turns into millions, so its first report
 * ends the parse. A test fails if a new `yaml` stops reporting through `onError`.
 */
function composeOne(source: string): Document {
  const composer = new Composer({ uniqueKeys: false, merge: false, logLevel: 'error' });
  // The composer catches what is thrown and reports it again, so the first stands.
  let first: CanvasIoError | undefined;
  const stop = (error: CanvasIoError) => {
    first ??= error;
    throw first;
  };
  (composer as unknown as { onError: ErrorSink }).onError = (at, _code, message) => {
    if (first) throw first;
    const found = Array.isArray(at) ? at[0] : ((at as { offset?: number }).offset ?? at);
    const line = typeof found === 'number' ? source.slice(0, found).split('\n').length : 1;
    if (message.includes('call stack')) stop(refuse('DESIGN_BOUNDS', TOO_DEEP));
    stop(refuse('DESIGN_PARSE', `line ${line}: ${message.slice(0, 160)}`));
  };
  let only: Document | undefined;
  for (const document of composer.compose(
    checked(new Parser().parse(source)),
    true,
    source.length,
  )) {
    if (only) throw refuse('DESIGN_PARSE', 'the file holds more than one document');
    only = document;
  }
  const problem = only?.errors[0] ?? only?.warnings[0];
  if (!only || problem) throw refuse('DESIGN_PARSE', 'the file is not valid YAML');
  return only;
}

/**
 * What JSON cannot say is refused rather than changed: aliases, keys that are
 * not plain or appear twice, and numbers that are not finite. One pass, so a
 * large map costs its size and not its square.
 */
function checkTree(document: Document): void {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: document.contents, depth: 1 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: unknown; depth: number };
    if (isAlias(node)) throw refuse('DESIGN_PARSE', 'YAML aliases are not accepted');
    if (isScalar(node)) {
      const { value } = node;
      if (typeof value === 'number' && !Number.isFinite(value))
        throw refuse('DESIGN_INVALID', 'a number is not finite');
      if (value !== null && !['string', 'number', 'boolean'].includes(typeof value))
        throw refuse('DESIGN_INVALID', 'a value has a type that JSON does not have');
      continue;
    }
    if (!isMap(node) && !isSeq(node)) continue;
    if (depth > DESIGN_LIMITS.jsonDepth) throw refuse('DESIGN_BOUNDS', TOO_DEEP);
    const keys = new Set<string>();
    for (const item of node.items) {
      if (!isPair(item)) {
        stack.push({ node: item, depth: depth + 1 });
        continue;
      }
      const { key, value } = item;
      if (!isScalar(key) || typeof key.value !== 'string')
        throw refuse('DESIGN_PARSE', 'every key must be a string; quote it');
      if (keys.has(key.value))
        throw refuse('DESIGN_PARSE', `duplicate key "${key.value.slice(0, 64)}"`);
      keys.add(key.value);
      stack.push({ node: value, depth: depth + 1 });
    }
  }
}

function yamlValue(source: string): unknown {
  if (source.length > DESIGN_LIMITS.sourceLength)
    throw refuse('DESIGN_BOUNDS', `the file is larger than the limit; ${SMALLER}`);
  try {
    checkTokens(source);
    const document = composeOne(source);
    checkTree(document);
    return document.toJS();
  } catch (error) {
    if (error instanceof CanvasIoError) throw error;
    // Deep nesting overflows the parser before the depth check can see it.
    throw error instanceof RangeError
      ? refuse('DESIGN_BOUNDS', TOO_DEEP)
      : refuse('DESIGN_PARSE', 'the file is not valid YAML');
  }
}

export function designFromText(source: string, format: DesignTextFormat): DesignFromTextResult {
  let json = source;
  if (format === 'yaml') {
    try {
      // A scalar at the root has no JSON text when it is empty; `null` reads the same.
      json = JSON.stringify(yamlValue(source)) ?? 'null';
    } catch (error) {
      if (!(error instanceof CanvasIoError)) {
        if (!(error instanceof RangeError)) throw error;
        return failure('DESIGN_BOUNDS', '$', `the file is larger than the limit; ${SMALLER}`);
      }
      return failure(error.code, error.path, error.message);
    }
  }
  const parsed = parseDesign(json);
  return parsed.ok
    ? { ok: true, document: parsed.document, diagnostics: parsed.diagnostics }
    : { ok: false, diagnostics: parsed.diagnostics.map(withStep) };
}

/** A refused bound says how to get the file under it. */
const withStep = <T extends { code: string; message: string }>(found: T): T =>
  found.code === 'DESIGN_BOUNDS' && !found.message.includes(SMALLER)
    ? { ...found, message: `${found.message}; ${stepFor(found.message)}` }
    : found;

/** A package keeps asset bytes in files of their own, outside the design file. */
function fitsPackage(document: DesignDocument): boolean {
  const assets = Object.entries(document.assets ?? {});
  if (!assets.some(([, asset]) => asset.data !== undefined)) return false;
  const bare = assets.map(([id, { data: _, ...rest }]) => [id, rest]);
  const text = serializeDesign({ ...document, assets: Object.fromEntries(bare) });
  return (
    Buffer.byteLength(text) <= CANVAS_IO_LIMITS.documentBytes &&
    scanJson(text).values <= CANVAS_IO_LIMITS.packageDesignValues
  );
}

export function designToText(
  document: DesignDocument,
  format: DesignTextFormat,
): DesignToTextResult {
  const json = serializeDesign(document);
  const checked = parseDesign(json);
  if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics };
  const fits = (text: string) => Buffer.byteLength(text) <= CANVAS_IO_LIMITS.documentBytes;
  /** A format that does hold this design. */
  const instead = () => {
    if (format === 'yaml' && fits(json)) return 'export it as JSON';
    return fitsPackage(checked.document) ? 'export it as a package' : SMALLER;
  };
  const readable = (text: string): DesignToTextResult =>
    fits(text)
      ? { ok: true, text }
      : failure(
          'DESIGN_BOUNDS',
          '$',
          `the file would be larger than can be read back; ${instead()}`,
        );
  if (format === 'json') return readable(json);
  // Each value takes at least two YAML tokens, so this is known before building any.
  const tooLarge = () =>
    failure('DESIGN_BOUNDS', '$', `this design is too large for YAML; ${instead()}`);
  if (scanJson(json).values > CANVAS_IO_LIMITS.yamlTokens / 2) return tooLarge();
  const text = stringify(JSON.parse(json), {
    lineWidth: 0,
    blockQuote: false,
    aliasDuplicateObjects: false,
  });
  const back = designFromText(text, 'yaml');
  if (!back.ok && firstError(back.diagnostics)?.code === 'DESIGN_BOUNDS') return tooLarge();
  if (!back.ok || serializeDesign(back.document) !== json)
    return failure(
      'DESIGN_INVALID',
      '$',
      'this design cannot be read back from YAML unchanged; export it as JSON',
    );
  return readable(text);
}
