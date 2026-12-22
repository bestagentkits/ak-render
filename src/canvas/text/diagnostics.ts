/** Collects text diagnostics, merging neighbouring ranges of one kind. */
import type { TextDiagnostic, TextDiagnosticCode } from './types.js';

/** Entries kept of each kind, so one kind cannot push out another. */
const LIMIT = 100;

export interface DiagnosticCollector {
  add(code: TextDiagnosticCode, message: string, start: number, end: number): void;
  list(): TextDiagnostic[];
}

export function createCollector(): DiagnosticCollector {
  const all: TextDiagnostic[] = [];
  const last = new Map<string, TextDiagnostic>();
  const counts = new Map<TextDiagnosticCode, number>();
  /** One entry per kind whose list was cut, covering what was left out. */
  const cut = new Map<TextDiagnosticCode, TextDiagnostic>();
  return {
    add(code, message, start, end) {
      const key = `${code}|${message}`;
      const previous = last.get(key);
      if (previous && start <= previous.end) {
        previous.end = Math.max(previous.end, end);
        return;
      }
      const count = counts.get(code) ?? 0;
      if (count >= LIMIT) {
        const rest = cut.get(code);
        if (rest) rest.end = Math.max(rest.end, end);
        else
          cut.set(code, {
            code: 'diagnostics-truncated',
            message: `further "${code}" findings are not listed`,
            start,
            end,
          });
        return;
      }
      counts.set(code, count + 1);
      const next = { code, message, start, end };
      all.push(next);
      last.set(key, next);
    },
    list: () => [...all, ...cut.values()].sort((a, b) => a.start - b.start || a.end - b.end),
  };
}
