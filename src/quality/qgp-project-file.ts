/**
 * The project QGP layer on disk: `ak-render.qgp.json` in the working
 * directory. A project commits it to choose a profile, turn rules off, accept
 * intentional states or opt out entirely; it can never grant vision or
 * override a host lock (`qgp-policy.ts`). Node only: the CLI and the local MCP
 * server read it, the Worker has no project directory.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { QgpPolicyError } from './qgp-policy.js';

export const QGP_PROJECT_FILE = 'ak-render.qgp.json';

/** The project layer at `file`, or in `dir`; undefined when there is none. */
export function readQgpProjectPolicy(dir: string, file?: string): unknown {
  const path = file ?? join(dir, QGP_PROJECT_FILE);
  if (file === undefined && !existsSync(path)) return undefined;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new QgpPolicyError(`cannot read the QGP policy ${path}: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new QgpPolicyError(`the QGP policy ${path} is not valid JSON`);
  }
}
