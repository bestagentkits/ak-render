/** The one way text becomes a design document: bounded, migrated, then validated. */
import { createReport, type DesignDiagnostic } from './diagnostics.js';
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

/** Bracket depth outside strings, so a nesting bomb is refused before it is parsed. */
function tooDeep(source: string): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const c = source.charCodeAt(i);
    if (quoted) {
      if (c === 92) i += 1;
      else if (c === 34) quoted = false;
    } else if (c === 34) quoted = true;
    else if (c === 123 || c === 91) {
      depth += 1;
      if (depth > DESIGN_LIMITS.jsonDepth) return true;
    } else if (c === 125 || c === 93) depth -= 1;
  }
  return false;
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
  if (tooDeep(source)) return refuse('DESIGN_BOUNDS', 'the file is nested too deeply');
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
    document: migrated.document as DesignDocument,
    diagnostics,
    ...(migrated.from === undefined ? {} : { migratedFrom: migrated.from }),
  };
}
