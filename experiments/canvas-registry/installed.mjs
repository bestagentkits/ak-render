import { approved, fetchLocal, record, verified } from './catalog.mjs';
import { check } from './storage.mjs';

function authorized(ctx, ref, digest) {
  const row = approved(ctx, ref, digest);
  if (row.kind === 'ak-extension') {
    const grant = ctx.db
      .prepare('SELECT * FROM grants WHERE person=? AND ref=?')
      .get(ctx.actor.id, ref);
    check(
      grant?.digest === row.digest &&
        grant.capabilities === JSON.stringify(record(row).capabilities),
      'Grant required for this exact release',
    );
  }
  return row;
}

const pin = ({ db, actor }, name) =>
  db.prepare('SELECT ref,previous FROM pins WHERE person=? AND name=?').get(actor.id, name);
function cached({ db, actor }, row) {
  const hit = db
    .prepare('SELECT payload FROM cache WHERE person=? AND ref=?')
    .get(actor.id, row.ref);
  check(hit, 'No local copy');
  return verified(row, hit.payload);
}

export function install(ctx, ref, digest, rollback) {
  const { db, actor } = ctx;
  const row = authorized(ctx, ref, digest);
  const held = pin(ctx, row.name);
  if (rollback) {
    check(held?.previous === ref, 'Expected the preceding pin');
    cached(ctx, row);
  } else {
    if (held)
      check(row.version > approved(ctx, held.ref).version, 'Choose a newer release or roll back');
    const payload = fetchLocal(ctx, row);
    db.prepare('INSERT OR REPLACE INTO cache VALUES(?,?,?)').run(actor.id, ref, payload);
  }
  const previous = rollback ? null : (held?.ref ?? null);
  db.prepare('INSERT OR REPLACE INTO pins VALUES(?,?,?,?)').run(actor.id, row.name, ref, previous);
  return { ...record(row), previous };
}

export function active(ctx, ref) {
  const row = authorized(ctx, ref);
  check(pin(ctx, row.name)?.ref === ref, 'Pin this release before use');
  return cached(ctx, row);
}

export function pins(ctx) {
  const entries = ctx.db
    .prepare('SELECT ref,previous FROM pins WHERE person=? ORDER BY name')
    .all(ctx.actor.id);
  return entries.map(({ ref, previous }) => ({ ...record(authorized(ctx, ref)), previous }));
}
