import { record } from './catalog.mjs';
import { check, credential, transaction } from './storage.mjs';

// Hand only the resulting function to the agent. The host chooses the store
// and profile. Every query reads today's membership and release decisions.
export function forCaller(root, profile) {
  const proof = credential(profile);
  return (query = '') =>
    transaction(root, proof, false, ({ db, actor }) => {
      check(typeof query === 'string' && query.length <= 128, 'Expected a short text query');
      const words = query.normalize('NFC').toLowerCase().trim().split(/\s+/u);
      const rows = db
        .prepare(`SELECT * FROM releases r WHERE r.status='approved' AND
      (r.visibility='community' OR r.owner=? OR EXISTS
        (SELECT 1 FROM members WHERE org=r.owner AND person=?))
      ORDER BY r.name, r.version DESC`)
        .all(actor.id, actor.id);
      return rows
        .map(record)
        .filter((item) => {
          const terms = [item.id, item.name, item.kind, ...(item.components ?? item.capabilities)]
            .join(' ')
            .normalize('NFC')
            .toLowerCase();
          return words.every((w) => terms.includes(w));
        })
        .slice(0, 20);
    });
}
