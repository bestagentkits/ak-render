/** The one way text becomes a design document: bounded, migrated, then validated. */
import { createReport, type DesignDiagnostic, show } from './diagnostics.js';
import { DESIGN_LIMITS } from './limits.js';
import { type Migration, migrateDesign } from './migrate.js';
import type { DesignDocument } from './types.js';
import { validateDesign } from './validate.js';

export type ParseResult =
  | {
      ok: true;
      document: DesignDocument;
      diagnostics: DesignDiagnostic[];
      /** The version the file was written in, when it was upgraded. */
      migratedFrom?: number;
    }
  | { ok: false; diagnostics: DesignDiagnostic[] };

/**
 * One pass over the text before it is parsed: a nesting bomb and a flood of
 * values are refused, and so is a repeated key, which `JSON.parse` would
 * silently resolve to the last one. `values` counts commas and opening brackets
 * outside strings, so it bounds what the parser will allocate.
 */
export function scanJson(
  source: string,
  maxValues: number = DESIGN_LIMITS.values,
): { problem?: 'deep' | 'many' | { duplicate: string }; values: number } {
  let values = 0;
  /** Keys seen in each open object; `null` for an array. */
  const open: Array<Set<string> | null> = [];
  for (let i = 0; i < source.length; i += 1) {
    const c = source.charCodeAt(i);
    if (c === 44) {
      values += 1;
      if (values > maxValues) return { problem: 'many', values };
    } else if (c === 123 || c === 91) {
      values += 1;
      if (values > maxValues) return { problem: 'many', values };
      open.push(c === 123 ? new Set() : null);
      if (open.length > DESIGN_LIMITS.jsonDepth) return { problem: 'deep', values };
    } else if (c === 125 || c === 93) open.pop();
    else if (c === 34) {
      const start = i;
      let escaped = false;
      for (i += 1; i < source.length && source.charCodeAt(i) !== 34; i += 1)
        if (source.charCodeAt(i) === 92) {
          escaped = true;
          i += 1;
        }
      const keys = open[open.length - 1];
      if (!keys) continue;
      let after = i + 1;
      while (' \t\r\n'.includes(source[after] ?? '-')) after += 1;
      if (source[after] !== ':') continue;
      let key = source.slice(start + 1, i);
      if (escaped) {
        try {
          key = JSON.parse(source.slice(start, i + 1)) as string;
        } catch {
          return { values }; // not JSON; the parser says so
        }
      }
      if (keys.has(key)) return { problem: { duplicate: key }, values };
      keys.add(key);
    }
  }
  return { values };
}

/** A design without empty token and asset maps, so there is one way to write "none". */
export function normalise(document: DesignDocument): DesignDocument {
  const next = { ...document };
  for (const section of ['tokens', 'assets'] as const)
    if (next[section] && Object.keys(next[section]).length === 0) delete next[section];
  return next;
}

export function parseDesign(
  source: string,
  options: { migrations?: Readonly<Record<number, Migration>> } = {},
): ParseResult {
  const report = createReport();
  const refuse = (code: 'DESIGN_PARSE' | 'DESIGN_BOUNDS' | 'DESIGN_VERSION', message: string) => {
    report.error(code, '$', message);
    return { ok: false as const, diagnostics: report.items };
  };
  if (source.length > DESIGN_LIMITS.sourceLength)
    return refuse('DESIGN_BOUNDS', 'the file is larger than the limit');
  const found = scanJson(source).problem;
  if (found === 'many') return refuse('DESIGN_BOUNDS', 'the file holds too many values');
  if (found === 'deep') return refuse('DESIGN_BOUNDS', 'the file is nested too deeply');
  if (found) return refuse('DESIGN_PARSE', `duplicate key "${show(found.duplicate)}"`);
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return refuse('DESIGN_PARSE', 'the file is not valid JSON');
  }
  const migrated = migrateDesign(value, options.migrations);
  if (!migrated.ok) return refuse('DESIGN_VERSION', migrated.message);
  const diagnostics = validateDesign(migrated.document);
  if (diagnostics.some((d) => d.severity === 'error')) return { ok: false, diagnostics };
  return {
    ok: true,
    document: normalise(migrated.document as DesignDocument),
    diagnostics,
    ...(migrated.from === undefined ? {} : { migratedFrom: migrated.from }),
  };
}
