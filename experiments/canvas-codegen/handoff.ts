import { readFileSync, statSync } from 'node:fs';
import { propose } from './index.js';

function read(file: string, limit: number) {
  const stats = statSync(file);
  if (!stats.isFile() || stats.size > limit) throw new Error('Expected a bounded local file');
  return readFileSync(file, 'utf8');
}
try {
  const [file, map, flag, review, ...extra] = process.argv.slice(2);
  if (!file || !map || extra.length || (flag !== undefined && (flag !== '--approve' || !review)))
    throw new Error('Usage: tsx handoff.ts design.akdesign map.json [--approve REVIEW]');
  const proposal = propose(read(file, 48 * 1024 * 1024), read(map, 128 * 1024), review);
  process.stdout.write(`${JSON.stringify(proposal, null, 2)}\n`);
  if (proposal.status === 'unsupported') process.exitCode = 1;
} catch (error) {
  process.stderr.write(
    `${JSON.stringify({ error: error instanceof Error ? error.message : 'Handoff failed' })}\n`,
  );
  process.exitCode = 1;
}
