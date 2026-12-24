/**
 * The IndexedDB `LocalBackend` (`src/document/local-history.ts`) for drafts,
 * snapshots and their media. One database per browser profile and origin;
 * records are keyed by document id, so files that share a name never share
 * a draft.
 *
 * Opening fails closed: a browser that refuses storage (private mode,
 * blocked site data, a file:// origin without IndexedDB) or a database an
 * older tab holds open (`blocked`) yields `null`, and the page says drafts
 * are unavailable instead of pretending to keep them.
 */

const DB_NAME = 'ak-render-documents';
/**
 * 2: runtimes that hold the media lock and follow the media epoch while they
 * write media (`withMediaLock`), so the media cleanup can run. A page built
 * with an older runtime (version 1) carries that runtime for good; once this
 * database is at version 2 its open fails with a VersionError and it keeps
 * drafts in the tab only instead of writing media the cleanup cannot see, and
 * a version 1 tab already open closes its connection (`onversionchange`).
 * Upgrading keeps every record: the stores are the same.
 */
const DB_VERSION = 2;
const STORES = ['drafts', 'snapshots', 'assets'];
const OPEN_TIMEOUT_MS = 3000;

function promised(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function done(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(transaction.error ?? new DOMException('aborted', 'AbortError'));
  });
}

/** @returns {Promise<{ backend: object | null, reason?: 'blocked' | 'error' }>} */
export function openIndexedDbBackend(source, name = DB_NAME) {
  let factory = source;
  try {
    factory ??= globalThis.indexedDB;
  } catch {
    // Reading `indexedDB` itself throws where site data is blocked.
    factory = undefined;
  }
  if (factory === undefined || factory === null)
    return Promise.resolve({ backend: null, reason: 'blocked' });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => finish({ backend: null, reason: 'blocked' }), OPEN_TIMEOUT_MS);
    let request;
    try {
      request = factory.open(name, DB_VERSION);
    } catch {
      clearTimeout(timer);
      finish({ backend: null, reason: 'blocked' });
      return;
    }
    request.onupgradeneeded = () => {
      // From nothing, create the stores; from version 1, they exist and every
      // draft, snapshot and media record stays as it is.
      const db = request.result;
      for (const name of STORES)
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
    };
    request.onblocked = () => {
      clearTimeout(timer);
      finish({ backend: null, reason: 'blocked' });
    };
    request.onerror = (event) => {
      event.preventDefault?.();
      clearTimeout(timer);
      finish({ backend: null, reason: 'blocked' });
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      // Another tab upgrading the schema: step aside instead of blocking it.
      db.onversionchange = () => db.close();
      finish({ backend: wrap(db) });
    };
  });
}

function webLocks() {
  const locks = globalThis.navigator?.locks;
  return locks !== undefined && locks !== null && typeof locks.request === 'function'
    ? locks
    : null;
}

/** Web Locks span every tab of the origin; without them, a lock for this tab only. */
function lockFor() {
  const locks = webLocks();
  if (locks !== null) {
    return (name, task) => locks.request(name, () => task());
  }
  const tails = new Map();
  return (name, task) => {
    const next = (tails.get(name) ?? Promise.resolve()).then(task, task);
    tails.set(
      name,
      next.catch(() => undefined),
    );
    return next;
  };
}

function wrap(db) {
  const tx = (store, mode) => db.transaction(store, mode);
  return {
    kind: 'indexeddb',
    exclusive: lockFor(),
    // Only Web Locks hold other tabs; media cleanup refuses without them.
    sharedLock: webLocks() !== null,
    async get(store, key) {
      return promised(tx(store, 'readonly').objectStore(store).get(key));
    },
    async put(store, key, value) {
      const transaction = tx(store, 'readwrite');
      transaction.objectStore(store).put(value, key);
      await done(transaction);
    },
    async add(store, key, value) {
      const transaction = tx(store, 'readwrite');
      const request = transaction.objectStore(store).add(value, key);
      // Let the transaction report the ConstraintError instead of the request.
      request.onerror = () => {};
      await done(transaction);
    },
    async delete(store, key) {
      const transaction = tx(store, 'readwrite');
      transaction.objectStore(store).delete(key);
      await done(transaction);
    },
    async deleteIf(store, key, matches) {
      // One transaction, so no tab can write between the read and the delete.
      const transaction = tx(store, 'readwrite');
      const objects = transaction.objectStore(store);
      const request = objects.get(key);
      let kept = false;
      request.onsuccess = () => {
        if (request.result === undefined) return;
        if (matches(request.result)) objects.delete(key);
        else kept = true;
      };
      await done(transaction);
      return !kept;
    },
    async keys(store, prefix) {
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      return promised(tx(store, 'readonly').objectStore(store).getAllKeys(range));
    },
    async list(store, prefix) {
      const transaction = tx(store, 'readonly');
      const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
      const objects = transaction.objectStore(store);
      const [keys, values] = await Promise.all([
        promised(objects.getAllKeys(range)),
        promised(objects.getAll(range)),
      ]);
      return keys.map((key, index) => ({ key, value: values[index] }));
    },
    async estimate() {
      const storage = globalThis.navigator?.storage;
      const out = {};
      try {
        const estimate = await storage?.estimate?.();
        if (estimate !== undefined) {
          out.usage = estimate.usage;
          out.quota = estimate.quota;
        }
        const persisted = await storage?.persisted?.();
        if (typeof persisted === 'boolean') out.persisted = persisted;
      } catch {
        // An estimate is a courtesy; its absence changes nothing.
      }
      return out;
    },
  };
}
