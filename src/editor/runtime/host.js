/**
 * Saving through a host that owns the file, such as Docs Studio.
 *
 * A host serves the page in a frame and adds `#ak-edit-host` (its origin, the
 * file name and the revision the page was built from). The page's CSP allows
 * no network, so Save is a `postMessage` to the parent window at exactly that
 * origin; the host validates and writes. A page without the marker, which is
 * every page on disk, never talks to a parent window.
 *
 * The marker may also carry `locale`, the interface language of the host. It
 * applies to a document that names none and is never written into the document.
 * `remote` says the host keeps documents on a service rather than in files, and
 * `scope` names the account there, so one browser never offers one account's
 * drafts to another.
 */

const TIMEOUT_MS = 30_000;

function marker() {
  try {
    const value = JSON.parse(document.getElementById('ak-edit-host')?.textContent ?? 'null');
    return typeof value?.origin === 'string' && typeof value.base === 'string' ? value : null;
  } catch {
    return null;
  }
}

const LANGUAGE_TAG = /^[a-z]{2,3}(-[a-z0-9]{1,8}){0,3}$/iu;

let interfaceLanguage;

function chooseLanguage() {
  const own = document.documentElement.lang;
  const offered = window.parent === window ? undefined : marker()?.locale;
  if (typeof offered !== 'string' || !LANGUAGE_TAG.test(offered)) return own;
  try {
    const source = document.getElementById('ak-edit-source')?.textContent ?? 'null';
    return JSON.parse(source)?.meta?.locale === undefined ? offered : own;
  } catch {
    return own;
  }
}

/** The language the editor's own text is in. */
export function uiLanguage() {
  interfaceLanguage ??= chooseLanguage();
  return interfaceLanguage;
}

/** Tell assistive technology when a piece of the editor is not in the page's language. */
export function markLanguage(element) {
  if (uiLanguage() !== document.documentElement.lang) element.lang = uiLanguage();
}

/**
 * What a host that owns the files says about drafts: the documents whose files
 * are gone. Undefined for a page on its own.
 */
export function hostDrafts() {
  const host = window.parent === window ? null : marker();
  if (host === null || !Array.isArray(host.gone)) return undefined;
  const known = (item) =>
    typeof item?.documentId === 'string' &&
    typeof item.location === 'string' &&
    typeof item.from === 'string';
  return { gone: host.gone.filter(known), name: String(host.name ?? '') };
}

/** The adapter `createSave` writes through, or null when the page has no host. */
export function connectHost() {
  const host = marker();
  if (host === null || window.parent === window) return null;
  /** The revision the host holds, as far as this page knows. */
  let head = host.base;
  /** The revision the content in the editor was built on: what a save names. */
  let base = host.base;
  let sequence = 0;
  const pending = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== host.origin) return;
    if (event.data?.type !== 'ak-render:saved') return;
    const resolve = pending.get(event.data.request);
    pending.delete(event.data.request);
    resolve?.(event.data);
  });

  function send(type, payload) {
    sequence += 1;
    const request = sequence;
    return new Promise((resolve) => {
      pending.set(request, resolve);
      // A service's copy waits for the person to name it in Studio.
      if (!(host.remote === true && type === 'ak-render:save-copy'))
        setTimeout(() => {
          if (pending.delete(request))
            resolve({ status: 'error', message: 'no answer from Studio' });
        }, TIMEOUT_MS);
      window.parent.postMessage({ type, request, ...payload }, host.origin);
    });
  }

  /** The head the last conflict named; an overwrite is made on top of it. */
  let conflictHead = null;

  return {
    name: String(host.name ?? 'the file'),
    missing: host.missing === true,
    remote: host.remote === true,
    scope: typeof host.scope === 'string' ? host.scope : '',
    revision: () => head,
    /** The content now continues `revision`; with none, the host's own again. */
    from(revision) {
      base = revision ?? head;
    },
    async save(spec, { overwrite = false } = {}) {
      const reply = await send('ak-render:save', {
        spec,
        base: overwrite && conflictHead !== null ? conflictHead : base,
        overwrite,
      });
      if (typeof reply.revision === 'string') {
        head = reply.revision;
        base = reply.revision;
      }
      conflictHead = typeof reply.head === 'string' ? reply.head : null;
      return reply;
    },
    saveCopy: (spec) => send('ak-render:save-copy', { spec }),
  };
}
