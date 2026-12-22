/**
 * YAML and JSON forms of a design. JSON is the `.akdesign` file itself. YAML is
 * the same value, and is written only when reading it back gives that value.
 * Both are read through `parseDesign`, so its diagnostics apply.
 */
import {
  type Document,
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  stringify,
} from 'yaml';
import { DESIGN_LIMITS } from '../../design/limits.js';
import { parseDesign } from '../../design/parse.js';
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
import { CANVAS_IO_LIMITS } from './limits.js';

export type DesignTextFormat = 'json' | 'yaml';

export type DesignFromTextResult =
  | { ok: true; document: DesignDocument; diagnostics: CanvasIoDiagnostic[] }
  | CanvasIoFailure;

export type DesignToTextResult = { ok: true; text: string } | CanvasIoFailure;

/**
 * An upper bound on the values a YAML source can hold, counted before the
 * parser builds an object for each one.
 */
function tooManyItems(source: string): boolean {
  let count = 0;
  for (let i = 0; i < source.length; i += 1) {
    const c = source.charCodeAt(i);
    // newline , [ { and "- " or "? "
    if (
      c === 10 ||
      c === 44 ||
      c === 91 ||
      c === 123 ||
      ((c === 45 || c === 63) && source.charCodeAt(i + 1) === 32)
    ) {
      count += 1;
      if (count > CANVAS_IO_LIMITS.yamlItems) return true;
    }
  }
  return false;
}

const refuse = (code: CanvasIoCode, message: string) => new CanvasIoError(code, '$', message);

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
    if (depth > DESIGN_LIMITS.jsonDepth)
      throw refuse('DESIGN_BOUNDS', 'the file is nested too deeply');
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
    throw refuse('DESIGN_BOUNDS', 'the file is larger than the limit');
  if (tooManyItems(source)) throw refuse('DESIGN_BOUNDS', 'the file holds too many values');
  try {
    const document = parseDocument(source, {
      uniqueKeys: false,
      merge: false,
      prettyErrors: false,
      logLevel: 'error',
    });
    const problem = document.errors[0] ?? document.warnings[0];
    if (problem?.message.includes('call stack'))
      throw refuse('DESIGN_BOUNDS', 'the file is nested too deeply');
    if (problem) {
      const line = source.slice(0, problem.pos[0]).split('\n').length;
      throw refuse('DESIGN_PARSE', `line ${line}: ${problem.message.slice(0, 160)}`);
    }
    checkTree(document);
    return document.toJS();
  } catch (error) {
    if (error instanceof CanvasIoError) throw error;
    // Deep nesting overflows the parser before the depth check can see it.
    throw error instanceof RangeError
      ? refuse('DESIGN_BOUNDS', 'the file is nested too deeply')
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
        return failure('DESIGN_BOUNDS', '$', 'the file is larger than the limit');
      }
      return failure(error.code, error.path, error.message);
    }
  }
  const parsed = parseDesign(json);
  return parsed.ok
    ? { ok: true, document: parsed.document, diagnostics: parsed.diagnostics }
    : { ok: false, diagnostics: parsed.diagnostics };
}

export function designToText(
  document: DesignDocument,
  format: DesignTextFormat,
): DesignToTextResult {
  const json = serializeDesign(document);
  const checked = parseDesign(json);
  if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics };
  const readable = (text: string): DesignToTextResult =>
    Buffer.byteLength(text) > CANVAS_IO_LIMITS.documentBytes
      ? failure('DESIGN_BOUNDS', '$', 'the file would be larger than can be read back')
      : { ok: true, text };
  if (format === 'json') return readable(json);
  const text = stringify(JSON.parse(json), {
    lineWidth: 0,
    blockQuote: false,
    aliasDuplicateObjects: false,
  });
  const back = designFromText(text, 'yaml');
  if (!back.ok && firstError(back.diagnostics)?.code === 'DESIGN_BOUNDS')
    return failure('DESIGN_BOUNDS', '$', 'this design is too large for YAML; export it as JSON');
  if (!back.ok || serializeDesign(back.document) !== json)
    return failure(
      'DESIGN_INVALID',
      '$',
      'this design cannot be read back from YAML unchanged; export it as JSON',
    );
  return readable(text);
}
