/** Validates files for Docs Studio off its server thread, one at a time. */

import { parentPort } from 'node:worker_threads';
import { readProblems } from './docs-problems.js';

parentPort?.on('message', ({ job, file }: { job: number; file: string }) => {
  parentPort?.postMessage({ job, found: readProblems(file) });
});
