// Synthetic issue snapshots for the issue-state rule engine. No network.
import { readFileSync } from 'node:fs';

export const policy = JSON.parse(
  readFileSync(new URL('../../../.github/issue-state-policy.json', import.meta.url), 'utf8'),
);

export interface PrFixture {
  number: number;
  url: string;
  state: 'open' | 'closed';
  draft: boolean;
  merged: boolean;
  base: string;
  mergeSha: string | null;
  onMain: boolean | null;
  link: 'closes' | 'branch' | 'refs' | 'mention';
}

export interface IssueFixture {
  number: number;
  title: string;
  state: 'open' | 'closed';
  stateReason: string | null;
  labels: string[];
  assignees: string[];
  reopened: boolean;
  prs: PrFixture[];
  deploy?: { build: string | null; containsMerge: boolean | null; smoke: string | null };
}

export function pr(number: number, over: Partial<PrFixture> = {}): PrFixture {
  return {
    number,
    url: `https://github.com/o/r/pull/${number}`,
    state: 'open',
    draft: false,
    merged: false,
    base: 'dev',
    mergeSha: null,
    onMain: null,
    link: 'closes',
    ...over,
  };
}

/** A PR merged into `dev` (onMain false) or promoted to `main` (onMain true). */
export function merged(number: number, onMain: boolean, over: Partial<PrFixture> = {}): PrFixture {
  return pr(number, { state: 'closed', merged: true, mergeSha: `sha${number}`, onMain, ...over });
}

export function issue(over: Partial<IssueFixture> = {}): IssueFixture {
  return {
    number: 1,
    title: 'fix(render): something',
    state: 'open',
    stateReason: null,
    labels: [],
    assignees: ['someone'],
    reopened: false,
    prs: [],
    ...over,
  };
}
