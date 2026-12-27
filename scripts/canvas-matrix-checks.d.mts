export function decision(rows: ReadonlyArray<{ status: string }>): 0 | 1 | 2;
export function unitEvidence(report: unknown, file: string, titles: string[]): number;
export function browserEvidence(report: unknown, file: string, titles: string[]): number;
export function exchangeEvidence(report: unknown): {records: number; retained: number; edits: number};
export function profileEvidence(before: unknown, after: unknown): {fps: number; p95: number};
