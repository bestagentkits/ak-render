import { join } from 'node:path';
import { inspect, maxBytes } from './packages.mjs';
import { check, create, identity, read } from './storage.mjs';

export function record(row) {
  const metadata = JSON.parse(row.metadata);
  // Older local catalogs could retain extra keys on token requirements.
  if (row.kind === 'ak-library') {
    metadata.requires = metadata.requires.map(({ name, type }) => ({ name, type }));
  }
  return {
    ref: row.ref,
    id: row.name,
    release: row.version,
    kind: row.kind,
    visibility: row.visibility,
    publisher: row.publisher,
    reviewer: row.reviewer,
    status: row.status,
    digest: row.digest,
    ...metadata,
  };
}

export function forget(db, person, ref) {
  db.prepare('DELETE FROM cache WHERE person=? AND ref=?').run(person, ref);
  db.prepare('DELETE FROM grants WHERE person=? AND ref=?').run(person, ref);
  db.prepare('DELETE FROM pins WHERE person=? AND ref=?').run(person, ref);
  db.prepare('UPDATE pins SET previous=NULL WHERE person=? AND previous=?').run(person, ref);
}

export function organization({ db, actor }, org) {
  check(
    actor.role === 'admin' &&
      identity(org) &&
      !db.prepare('SELECT 1 FROM people WHERE id=?').get(org),
  );
  db.prepare('INSERT INTO orgs VALUES(?)').run(org);
  return { org };
}

export function membership({ db, actor }, org, person, role) {
  check(
    actor.role === 'admin' &&
      db.prepare('SELECT 1 FROM orgs WHERE id=?').get(org) &&
      db.prepare('SELECT 1 FROM people WHERE id=?').get(person),
  );
  if (role === 'remove') {
    db.prepare('DELETE FROM members WHERE org=? AND person=?').run(org, person);
    for (const { ref } of db
      .prepare("SELECT ref FROM releases WHERE owner=? AND visibility='private'")
      .all(org)) {
      forget(db, person, ref);
    }
  } else {
    check(['reader', 'publisher', 'reviewer'].includes(role), 'Unknown organization role');
    db.prepare('INSERT OR REPLACE INTO members VALUES(?,?,?)').run(org, person, role);
  }
  return { org, person, role };
}

function role(db, org, person) {
  return db.prepare('SELECT role FROM members WHERE org=? AND person=?').get(org, person)?.role;
}
function canPublish({ db, actor }, owner) {
  return owner === actor.id || role(db, owner, actor.id) === 'publisher';
}
function canReview(db, owner, visibility, reviewer) {
  if (visibility === 'private' && db.prepare('SELECT 1 FROM orgs WHERE id=?').get(owner)) {
    return role(db, owner, reviewer) === 'reviewer';
  }
  return ['curator', 'admin'].includes(
    db.prepare('SELECT role FROM people WHERE id=?').get(reviewer)?.role,
  );
}

const source = (root, digest) => join(root, 'packages', `${digest}.json`);
export function submit(ctx, visibility, reviewer, file) {
  const { db, actor, root } = ctx;
  const payload = read(file, maxBytes);
  const item = inspect(payload);
  check(['private', 'community'].includes(visibility) && canPublish(ctx, item.owner));
  check(
    actor.id !== reviewer && canReview(db, item.owner, visibility, reviewer),
    'Choose an independent reviewer',
  );
  const old = db.prepare('SELECT kind,visibility FROM releases WHERE name=?').get(item.id);
  check(
    !old || (old.visibility === visibility && old.kind === item.kind),
    'Use a new name to change type or visibility',
  );
  check(
    !db.prepare('SELECT 1 FROM releases WHERE ref=?').get(item.ref),
    'Release number already reserved',
  );
  check(
    db.prepare('SELECT count(*) AS total FROM releases').get().total < 256,
    'Local catalog full',
  );
  db.prepare("INSERT INTO releases VALUES(?,?,?,?,?,?,?,?,?,?,'pending',NULL)").run(
    item.ref,
    item.id,
    item.owner,
    item.release,
    visibility,
    item.kind,
    actor.id,
    reviewer,
    item.digest,
    JSON.stringify(item.metadata),
  );
  create(source(root, item.digest), payload);
  return record(lookup(db, item.ref));
}

const lookup = (db, ref) => db.prepare('SELECT * FROM releases WHERE ref=?').get(ref);
export function approved({ db, actor }, ref, digest) {
  const row = lookup(db, ref);
  check(
    row?.status === 'approved' &&
      (row.visibility === 'community' || row.owner === actor.id || role(db, row.owner, actor.id)),
  );
  check(digest === undefined || digest === row.digest, 'Release digest mismatch');
  return row;
}

export function verified(row, payload) {
  const item = inspect(payload);
  check(
    item.digest === row.digest &&
      item.ref === row.ref &&
      item.kind === row.kind &&
      JSON.stringify(item.metadata) === row.metadata,
    'Package differs from reviewed bytes',
  );
  return item;
}
export function fetchLocal({ root }, row) {
  const payload = read(source(root, row.digest), maxBytes);
  verified(row, payload);
  return payload;
}

function assigned({ db, actor }, row) {
  return (
    row.reviewer === actor.id &&
    row.publisher !== actor.id &&
    canReview(db, row.owner, row.visibility, actor.id)
  );
}

export function examine(ctx, ref, out) {
  const row = lookup(ctx.db, ref);
  if (row?.status === 'pending') {
    check((row.publisher === ctx.actor.id && canPublish(ctx, row.owner)) || assigned(ctx, row));
  } else approved(ctx, ref);
  const payload = fetchLocal(ctx, row);
  if (out !== undefined) create(out, payload);
  return record(row);
}

export function decide(ctx, action, ref, digest) {
  const { db, actor } = ctx;
  const row = lookup(db, ref);
  check(row?.digest === digest);
  if (action === 'revoke') {
    check(
      row.status === 'approved' &&
        (canPublish(ctx, row.owner) || assigned(ctx, row) || actor.role === 'admin'),
    );
    db.prepare("UPDATE releases SET status='revoked',revokedBy=? WHERE ref=?").run(actor.id, ref);
    for (const { id } of db.prepare('SELECT id FROM people').all()) forget(db, id, ref);
    return { ref, status: 'revoked', revokedBy: actor.id };
  }
  check(row.status === 'pending' && assigned(ctx, row));
  if (action === 'approve') {
    check(
      row.publisher === row.owner || role(db, row.owner, row.publisher) === 'publisher',
      'Publisher no longer authorized',
    );
    fetchLocal(ctx, row);
  }
  db.prepare('UPDATE releases SET status=? WHERE ref=?').run(
    action === 'approve' ? 'approved' : 'rejected',
    ref,
  );
  return record(lookup(db, ref));
}
