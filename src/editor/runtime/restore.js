/**
 * One way to replace the open content, for a draft, a snapshot and the file.
 * Editing pauses while a restore waits for storage, and the content is checked
 * again just before the load: what was not kept yet is kept, or nothing is
 * replaced.
 */

import { specHash } from '../../spec/spec-hash.ts';

export function createRestorer(host) {
  let busy = false;
  return {
    /** Run one restore with editing paused; null when one is already running. */
    async run(task) {
      if (busy) return null;
      busy = true;
      host.lock(true);
      try {
        return await task();
      } finally {
        busy = false;
        host.lock(false);
      }
    },
    /**
     * Load `spec` over the content `kept` holds. `keep(content)` stores
     * anything that appeared since and answers false when it cannot.
     */
    async load(spec, kept, keep) {
      let held = specHash(kept);
      for (let tries = 0; tries < 3; tries += 1) {
        const current = host.current();
        const hash = specHash(current);
        if (hash === held) {
          host.lock(false);
          host.load(spec);
          return true;
        }
        if (!(await keep(current))) return false;
        held = hash;
      }
      return false;
    },
  };
}
