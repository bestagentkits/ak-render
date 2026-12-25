/**
 * Save, Save As, Export editable and Export published, as the save contract
 * of #216 defines them.
 *
 * Every file this module writes is compiled fresh from the current spec by
 * the compiler the page carries (`#ak-edit-compiler`, run on first use under
 * the page's own script nonce), never serialized from the live DOM:
 *
 * - **Save** writes an updated editable page to a file the person confirmed
 *   (File System Access API), after checking write permission and that the
 *   file still holds what this tab last saw. Without the API, or when
 *   permission is refused or revoked, it downloads the updated page and says
 *   where it went.
 * - **Save As** writes an independent document: a new document id, so it
 *   shares no drafts or history with this one.
 * - **Export editable** downloads a portable editable page; history only
 *   when the person ticks it, after a warning.
 * - **Export published** downloads the page compiled without `editable`: no
 *   editor, source, drafts, history, identity or local paths.
 */

import { documentIdFrom } from '../../document/document-identity.ts';
import { specHash } from '../../spec/spec-hash.ts';
import { uiLanguage } from './host.js';
import { saveStringsFor } from './save-strings.js';

// Read while the page's script runs: the nonce and this runtime's own text,
// which the in-page compiler emits again into every editable page it writes.
const SCRIPT = document.currentScript;
const NONCE = SCRIPT?.nonce ?? '';
const RUNTIME_MARK = '/*! Tiptap ';
const OWN_TEXT = SCRIPT?.textContent ?? '';
const RUNTIME =
  OWN_TEXT.indexOf(RUNTIME_MARK) >= 0 ? OWN_TEXT.slice(OWN_TEXT.indexOf(RUNTIME_MARK)) : '';

const SOURCE = /<script type="application\/json" id="ak-edit-source">([\s\S]*?)<\/script>/u;
const DOCUMENT = /<script type="application\/json" id="ak-edit-document">([\s\S]*?)<\/script>/u;

let compilerPromise = null;

/** The page's compiler, run once on first use; null when the page carries none. */
export function loadCompiler() {
  if (globalThis.akRenderCompiler !== undefined)
    return Promise.resolve(globalThis.akRenderCompiler);
  const source = document.getElementById('ak-edit-compiler');
  if (source === null || RUNTIME === '') return Promise.resolve(null);
  compilerPromise ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.nonce = NONCE;
    script.textContent = source.textContent ?? '';
    document.head.append(script);
    script.remove();
    resolve(globalThis.akRenderCompiler ?? null);
  });
  return compilerPromise;
}

export function hasCompiler() {
  return document.getElementById('ak-edit-compiler') !== null && RUNTIME !== '';
}

function fileName() {
  const last = window.location.pathname.split('/').filter(Boolean).at(-1) ?? 'page.html';
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function stem(name) {
  return name.replace(/\.html?$/iu, '') || 'page';
}

function download(name, html) {
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function newDocumentId(from) {
  const random = (() => {
    try {
      return globalThis.crypto.randomUUID();
    } catch {
      return `${Date.now()}-${Math.random()}`;
    }
  })();
  return documentIdFrom(`${from}|copy|${random}`);
}

/** What an editable page on disk holds: its spec hash and document id, or null. */
function readEditable(text) {
  try {
    const source = SOURCE.exec(text)?.[1];
    const identity = DOCUMENT.exec(text)?.[1];
    if (source === undefined) return null;
    return {
      hash: specHash(JSON.parse(source)),
      id: identity === undefined ? null : (JSON.parse(identity)?.id ?? null),
    };
  } catch {
    return null;
  }
}

/**
 * @param {object} host
 * @param {object} [host.strings] Wording of an editor that is not a page's.
 * @param {string} host.documentId
 * @param {unknown} host.theme Theme the page was compiled with, if not in the spec.
 * @param {unknown} host.themes Presets outside the built-in catalog, as typed data.
 * @param {() => object} host.current
 * @param {() => object} host.origin The spec the file on disk holds.
 * @param {() => boolean} host.valid
 * @param {(spec: object) => void} host.onSaved
 * @param {(text: string) => void} host.notify
 * @param {ReturnType<import('./host.js').connectHost>} [host.adapter] Saves go to a
 *   host that owns the file instead of the File System Access API.
 * @param {{ exportHistory: () => Promise<object>, snapshotCount: () => Promise<number> }} host.history
 */
export function createSave(host) {
  const adapter = host.adapter ?? null;
  const worded = saveStringsFor(uiLanguage());
  const t = { ...(adapter?.remote ? { ...worded, ...worded.remote } : worded), ...host.strings };
  const supported = adapter !== null || typeof window.showSaveFilePicker === 'function';
  let handle = null;
  /** Hash of the spec the confirmed file holds, as last read or written here. */
  let diskHash = null;
  let busy = false;

  const options = (compiler, extra = {}) => ({
    ...(host.theme === undefined ? {} : { theme: host.theme }),
    // Custom presets the page carries as typed data, so the theme resolves
    // here exactly as it did for the CLI.
    ...(Array.isArray(host.themes) && typeof compiler.themeCatalog === 'function'
      ? { themeCatalog: compiler.themeCatalog(host.themes) }
      : {}),
    ...extra,
  });

  async function build(kind, spec, extra = {}) {
    const compiler = await loadCompiler();
    if (compiler === null) throw new Error(t.noCompiler);
    if (kind === 'published') return compiler.compile(spec, options(compiler)).html;
    return compiler.compile(
      spec,
      options(compiler, {
        editable: true,
        editorRuntime: RUNTIME,
        editorCompiler: document.getElementById('ak-edit-compiler')?.textContent ?? '',
        // History or a draft can bring back a frame this page no longer has.
        keepEditorCompiler: true,
        ...extra,
      }),
    ).html;
  }

  function failure(error) {
    const reason = error instanceof Error ? error.message : String(error);
    return reason === t.noCompiler ? reason : t.failed(reason);
  }

  async function pick(suggestedName) {
    return window.showSaveFilePicker({
      suggestedName,
      types: [{ description: 'HTML', accept: { 'text/html': ['.html', '.htm'] } }],
    });
  }

  async function writable(target) {
    let state = 'granted';
    if (typeof target.queryPermission === 'function') {
      state = await target.queryPermission({ mode: 'readwrite' });
      if (state === 'prompt' && typeof target.requestPermission === 'function') {
        state = await target.requestPermission({ mode: 'readwrite' });
      }
    }
    return state === 'granted';
  }

  /** True when the file holds what this tab expects (or nothing yet). */
  async function unchangedOnDisk(target) {
    const file = await target.getFile();
    if (file.size === 0) return true;
    const found = readEditable(await file.text());
    if (found === null) return false;
    if (found.id !== host.documentId) return false;
    return found.hash === (diskHash ?? specHash(host.origin()));
  }

  async function write(target, html) {
    const stream = await target.createWritable();
    try {
      await stream.write(html);
      await stream.close();
    } catch (error) {
      try {
        await stream.abort?.();
      } catch {
        // The write already failed; that error is the one to report.
      }
      throw error;
    }
  }

  /**
   * @param {{ confirm: (message: string) => Promise<'overwrite' | 'save-as' | 'cancel'> }} ui
   * @returns {Promise<string>} The status to show.
   */
  async function save(ui) {
    if (!host.valid()) return t.invalid;
    const spec = host.current();
    if (adapter !== null) return saveToHost(ui, spec);
    let html;
    try {
      html = await build('editable', spec, { documentId: host.documentId });
    } catch (error) {
      return failure(error);
    }
    const name = fileName();
    if (!supported) {
      download(name, html);
      return t.downloaded(name);
    }
    let target = handle;
    try {
      if (target === null) target = await pick(name);
    } catch (error) {
      return error?.name === 'AbortError' ? t.cancelled : fallback(name, html, t.writeFailed);
    }
    try {
      if (!(await writable(target))) {
        handle = null;
        return fallback(name, html, t.denied);
      }
      if (!(await unchangedOnDisk(target))) {
        const choice = await ui.confirm(t.changed(target.name ?? name));
        if (choice === 'save-as') return saveAs();
        if (choice !== 'overwrite') return t.cancelled;
      }
      await write(target, html);
    } catch (error) {
      handle = null;
      if (error?.name === 'AbortError') return t.cancelled;
      return fallback(name, html, error?.name === 'NotAllowedError' ? t.denied : t.writeFailed);
    }
    handle = target;
    diskHash = specHash(spec);
    host.onSaved(spec);
    return t.saved(target.name ?? name);
  }

  /**
   * What to say when the host wrote nothing. A `refused` reply carries a whole
   * sentence in the host's language; anything else is a reason to introduce.
   * The result is only ever shown as text.
   */
  function refusal(reply) {
    const message = typeof reply.message === 'string' ? reply.message.trim() : '';
    if (message === '') return t.notSaved;
    return reply.status === 'refused' ? message : t.refused(message);
  }

  /** A host call that throws wrote nothing either; nothing was being built. */
  async function ask(call) {
    try {
      return await call();
    } catch (error) {
      return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }

  async function saveToHost(ui, spec) {
    let reply = await ask(() => adapter.save(spec));
    if (reply.status === 'conflict') {
      const question = adapter.remote ? t.changedRemote : t.changed;
      const choice = await ui.confirm(question(adapter.name));
      if (choice === 'save-as') return saveAs();
      if (choice !== 'overwrite') return t.cancelled;
      reply = await ask(() => adapter.save(spec, { overwrite: true }));
    }
    if (reply.status !== 'saved') return refusal(reply);
    host.onSaved(spec);
    return t.saved(adapter.name);
  }

  function fallback(name, html, message) {
    download(name, html);
    return message(name);
  }

  async function saveAs() {
    if (!host.valid()) return t.invalid;
    const spec = host.current();
    if (adapter !== null) {
      const reply = await ask(() => adapter.saveCopy(spec));
      return reply.status === 'saved' ? t.savedAs(reply.name) : refusal(reply);
    }
    const id = newDocumentId(host.documentId);
    let html;
    try {
      html = await build('editable', spec, { documentId: id });
    } catch (error) {
      return failure(error);
    }
    const name = `${stem(fileName())}-copy.html`;
    if (!supported) {
      download(name, html);
      return t.downloaded(name);
    }
    let target;
    try {
      target = await pick(name);
    } catch (error) {
      return error?.name === 'AbortError' ? t.cancelled : fallback(name, html, t.writeFailed);
    }
    try {
      if (!(await writable(target))) return fallback(name, html, t.denied);
      await write(target, html);
    } catch (error) {
      if (error?.name === 'AbortError') return t.cancelled;
      return fallback(name, html, error?.name === 'NotAllowedError' ? t.denied : t.writeFailed);
    }
    return t.savedAs(target.name ?? name);
  }

  async function exportEditable({ includeHistory }) {
    if (!host.valid()) return t.invalid;
    const name = `${stem(fileName())}-editable.html`;
    try {
      const history = includeHistory ? await host.history.exportHistory() : undefined;
      const html = await build('editable', host.current(), {
        documentId: host.documentId,
        ...(history === undefined ? {} : { editableHistory: history }),
      });
      download(name, html);
      return history === undefined
        ? t.exportedEditable(name)
        : t.exportedEditableHistory(name, history.snapshots.length);
    } catch (error) {
      return failure(error);
    }
  }

  async function exportPublished() {
    if (!host.valid()) return t.invalid;
    const name = `${stem(fileName())}-published.html`;
    try {
      download(name, await build('published', host.current()));
      return t.exportedPublished(name);
    } catch (error) {
      return failure(error);
    }
  }

  const guard =
    (run) =>
    async (...args) => {
      // One file operation at a time; say so instead of ignoring the click.
      if (busy) return t.busy;
      busy = true;
      try {
        return await run(...args);
      } finally {
        busy = false;
      }
    };

  return {
    strings: t,
    available: hasCompiler(),
    supported,
    save: guard(save),
    saveAs: guard(saveAs),
    exportEditable: guard(exportEditable),
    exportPublished: guard(exportPublished),
  };
}
