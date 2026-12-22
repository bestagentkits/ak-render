/** Collects text diagnostics, merging neighbouring ranges of one kind. */
import type { TextDiagnostic, TextDiagnosticCode } from './types.js';

const LIMIT = 100;

export interface DiagnosticCollector {
  add(code: TextDiagnosticCode, message: string, start: number, end: number): void;
  list(): TextDiagnostic[];
}

export function createCollector(): DiagnosticCollector {
  const all: TextDiagnostic[] = [];
  const last = new Map<string, TextDiagnostic>();
  return {
    add(code, message, start, end) {
      const key = `${code}|${message}`;
      const previous = last.get(key);
      if (previous && start <= previous.end) {
        previous.end = Math.max(previous.end, end);
        return;
      }
      if (all.length >= LIMIT) return;
      const next = { code, message, start, end };
      all.push(next);
      last.set(key, next);
    },
    list: () => [...all].sort((a, b) => a.start - b.start || a.end - b.end),
  };
}
