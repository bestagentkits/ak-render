/**
 * Node-only memory sampler for the stage profiler. Kept apart from
 * `stage-profile.ts` so the Worker, which imports the profiler, never imports
 * `node:process`.
 */

import process from 'node:process';
import type { MemorySample } from './stage-profile.js';

/** Heap and RSS at the moment of the call; the profiler keeps the peak per stage boundary. */
export function nodeMemorySampler(): () => MemorySample {
  return () => {
    const usage = process.memoryUsage();
    return { heapBytes: usage.heapUsed, rssBytes: usage.rss };
  };
}
