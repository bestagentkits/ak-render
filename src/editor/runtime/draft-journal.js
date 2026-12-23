/**
 * The last words before a page goes away. A draft write is asynchronous, so a
 * reload or a closed tab can end it half way. `keep` also writes the pending
 * content to `localStorage`, which finishes before the event returns, and the
 * next open turns that entry into an ordinary draft.
 *
 * Files the page or its stored draft already hold are left out, so an entry
 * stays small. One that is still too large, or refused by the browser, is not
 * kept: the draft stored before it is all there is.
 */

import { draftKeyOf, readDraft, writeDraft } from '../../document/local-history.ts';

const PREFIX = 'ak-render:journal:';
/** Characters of one entry. Browsers give an origin about 5 million. */
export const JOURNAL_LIMIT = 2_000_000;

export function createDraftJournal({
  documentId,
  location,
  session,
  origin,
  name,
  prefix = PREFIX,
}) {
  const own = prefix + draftKeyOf(documentId, location, session);
  /** Ids of the files in the draft this tab last stored. */
  let stored = new Set();
  let present = false;

  const forget = (key) => {
    try {
      localStorage.removeItem(key);
    } catch {
      // Refused storage holds no entry to remove.
    }
  };

  return {
    /** Write `spec` now, synchronously. */
    keep(spec, { baseHash, base, invalid }) {
      const assets = spec.assets ?? {};
      const held = Object.keys(assets).filter(
        (id) => Object.hasOwn(origin().assets ?? {}, id) || stored.has(id),
      );
      const rest = Object.fromEntries(Object.entries(assets).filter(([id]) => !held.includes(id)));
      const text = JSON.stringify({
        documentId,
        location,
        session,
        baseHash,
        base,
        invalid,
        held,
        spec: held.length === 0 ? spec : { ...spec, assets: rest },
        savedAt: new Date().toISOString(),
        name,
      });
      // An older entry must not outlive a newer one that cannot be written.
      forget(own);
      present = false;
      if (text.length > JOURNAL_LIMIT) return;
      try {
        localStorage.setItem(own, text);
        present = true;
      } catch {
        // Full or refused: the stored draft stays.
      }
    },
    /** The draft holding `spec` is stored (or there is nothing left to keep). */
    settled(spec) {
      stored = new Set(Object.keys(spec?.assets ?? {}));
      if (present) forget(own);
      present = false;
    },
    /** Turn the entries earlier tabs of this document left into drafts. */
    async recover(backend) {
      let keys;
      try {
        keys = Object.keys(localStorage).filter((key) => key.startsWith(`${prefix}${documentId}|`));
      } catch {
        return;
      }
      for (const key of keys) {
        try {
          const { held, spec, ...entry } = JSON.parse(localStorage.getItem(key));
          const found = await readDraft(
            backend,
            await backend.get('drafts', draftKeyOf(documentId, entry.location, entry.session)),
          );
          const before = found.ok ? found.draft : null;
          if (before !== null && before.savedAt > entry.savedAt) {
            forget(key);
            continue;
          }
          const files = { ...(spec.assets ?? {}) };
          for (const id of held) {
            const file = origin().assets?.[id] ?? before?.spec.assets?.[id];
            // Without its files the content is not whole; the stored draft stays.
            if (file === undefined) throw new Error(`missing file ${id}`);
            files[id] = file;
          }
          const whole = held.length === 0 ? spec : { ...spec, assets: files };
          await writeDraft(backend, { ...entry, spec: whole });
          forget(key);
        } catch {
          // Unreadable, or storage refused: leave it for a later open.
        }
      }
    },
  };
}
