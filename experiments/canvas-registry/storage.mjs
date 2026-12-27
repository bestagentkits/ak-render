import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export class Refusal extends Error {}
export function check(ok, message = 'Not available') {
  if (!ok) throw new Refusal(message);
}
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const local = (path) =>
  typeof path === 'string' && path.length > 0 && !path.includes('://') && !/^[\\/]{2}/u.test(path);
export const identity = (value) =>
  typeof value === 'string' && /^[a-z][a-z0-9-]{1,14}$/u.test(value);

export function read(path, limit) {
  check(local(path) && lstatSync(path).isFile(), 'Expected a regular local file');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    check(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid input size');
    const data = Buffer.alloc(stat.size);
    let cursor = 0;
    while (cursor < data.length) {
      const n = readSync(fd, data, cursor, data.length - cursor, cursor);
      check(n > 0, 'Truncated file');
      cursor += n;
    }
    const end = fstatSync(fd);
    check(stat.mtimeMs === end.mtimeMs && stat.size === end.size, 'Input changed while reading');
    return new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(data);
  } finally {
    closeSync(fd);
  }
}

export function create(path, value) {
  check(local(path), 'Expected a new local file');
  writeFileSync(path, value, { flag: 'wx', mode: 0o600 });
}

const schema = `
  CREATE TABLE people(id TEXT PRIMARY KEY,role TEXT NOT NULL,credential TEXT UNIQUE NOT NULL);
  CREATE TABLE orgs(id TEXT PRIMARY KEY);
  CREATE TABLE members(org TEXT,person TEXT,role TEXT NOT NULL,PRIMARY KEY(org,person));
  CREATE TABLE releases(
    ref TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT NOT NULL, version INTEGER NOT NULL,
    visibility TEXT NOT NULL,kind TEXT NOT NULL,publisher TEXT NOT NULL,reviewer TEXT NOT NULL,
    digest TEXT NOT NULL, metadata TEXT NOT NULL,status TEXT NOT NULL,revokedBy TEXT);
  CREATE TABLE grants(person TEXT,ref TEXT,digest TEXT,capabilities TEXT,PRIMARY KEY(person,ref));
  CREATE TABLE pins(person TEXT,name TEXT,ref TEXT,previous TEXT,PRIMARY KEY(person,name));
  CREATE TABLE cache(person TEXT,ref TEXT,payload TEXT NOT NULL,PRIMARY KEY(person,ref));
`;
export function addPerson(db, id, role, profile) {
  check(identity(id) && ['user', 'curator', 'admin'].includes(role), 'Invalid account');
  check(!db.prepare('SELECT 1 FROM orgs WHERE id=?').get(id), 'Namespace taken');
  const secret = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO people VALUES (?,?,?)').run(id, role, digest(secret));
  create(profile, secret);
  return { id, role };
}

export function init(root, profile, id) {
  check(local(root) && identity(id), 'Expected a new private directory and account');
  mkdirSync(root, { mode: 0o700 });
  mkdirSync(join(root, 'packages'), { mode: 0o700 });
  const path = join(root, 'registry.db');
  create(path, '');
  const db = new DatabaseSync(path);
  try {
    db.exec(schema);
    return addPerson(db, id, 'admin', profile);
  } finally {
    db.close();
  }
}

export const credential = (profile) => digest(read(profile, 64));

// Each call rechecks the bound account. A mutation holds a local write
// transaction across the policy decision and the corresponding file I/O.
export function transaction(root, proof, write, action) {
  check(local(root) && lstatSync(root).isDirectory());
  const path = join(root, 'registry.db');
  check(lstatSync(path).isFile());
  const db = new DatabaseSync(path, { readOnly: !write });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000');
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    const actor = db.prepare('SELECT id,role FROM people WHERE credential=?').get(proof);
    check(actor);
    const result = action({ db, root, actor });
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}
