/**
 * Where local stage profiles go: one JSON line on stderr per CLI invocation or
 * per MCP tool call. stdout stays the artifact (CLI) or the protocol (MCP).
 */

import process from 'node:process';
import { profilingRequested, type StageProfileReport } from '../profile/stage-profile.js';

/** Write one report as a single JSON line. */
export function writeProfile(report: StageProfileReport, write: (line: string) => void): void {
  write(`${JSON.stringify(report)}\n`);
}

/**
 * The MCP context field that turns per-call profiling on: `--profile`, or
 * `AK_RENDER_PROFILE=1` in the server's environment. Empty when off.
 */
export function profileSinkFor(
  flag: boolean,
  write: (line: string) => void,
): { profile?: (report: StageProfileReport) => void } {
  if (!flag && !profilingRequested(process.env.AK_RENDER_PROFILE)) return {};
  return { profile: (report) => writeProfile(report, write) };
}
