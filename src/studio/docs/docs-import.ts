/**
 * Bring an editable page (a file saved or exported by the editor) into a
 * folder: its spec becomes a document, and the history it carries becomes that
 * document's revisions, with their names, authors and times.
 */

import { assignBlockIds } from '../../document/block-ids.js';
import type { FileDocumentStore, FileSaveResult } from '../../document/file-store.js';
import {
  createMemoryBackend,
  importHistory,
  listSnapshots,
  loadSnapshot,
} from '../../document/local-history.js';
import { RenderError } from '../../errors.js';
import { isPlainObject, type JsonValue } from '../../json.js';
import { specHash } from '../../spec/spec-hash.js';

export interface ImportedDocument {
  id: string;
  path: string;
  /** Revisions the new document holds. */
  revisions: number;
  /** Snapshots that were damaged and left out. */
  rejected: number;
}

interface Version {
  spec: JsonValue;
  actor: { kind: 'person' | 'agent' | 'system'; name?: string };
  message?: string;
  at?: string;
}

/** The inert JSON the page carries under `id`; `<` is always escaped in it. */
function embedded(html: string, id: string): unknown {
  const match = new RegExp(`<script type="application/json" id="${id}">([^<]*)</script>`, 'u').exec(
    html,
  );
  if (match?.[1] === undefined) return undefined;
  try {
    return JSON.parse(match[1]) as unknown;
  } catch {
    throw new RenderError('SPEC_PARSE_ERROR', `the page's ${id} data is damaged`);
  }
}

async function versionsOf(history: unknown): Promise<{ versions: Version[]; rejected: number }> {
  if (!isPlainObject(history) || typeof history.documentId !== 'string') {
    return { versions: [], rejected: 0 };
  }
  const id = history.documentId;
  const backend = createMemoryBackend();
  const { rejected } = await importHistory(backend, id, history);
  const versions: Version[] = [];
  for (const meta of (await listSnapshots(backend, id)).snapshots.reverse()) {
    const loaded = await loadSnapshot(backend, id, meta.id);
    if (!loaded.ok) continue;
    versions.push({ spec: loaded.spec, actor: meta.actor, message: meta.name, at: meta.at });
  }
  return { versions, rejected };
}

export async function importEditablePage(
  store: FileDocumentStore,
  html: string,
  path: string,
): Promise<ImportedDocument> {
  const source = embedded(html, 'ak-edit-source');
  if (!isPlainObject(source)) {
    throw new RenderError(
      'SPEC_PARSE_ERROR',
      'this is not an editable page; only a page written with --editable or saved by the editor carries its source',
    );
  }
  // A theme chosen outside the spec travels beside it; keep it with the document.
  const page = embedded(html, 'ak-edit-document');
  if (isPlainObject(page) && page.theme !== undefined && source.theme === undefined) {
    source.theme = page.theme;
  }
  const { versions, rejected } = await versionsOf(embedded(html, 'ak-edit-history'));
  const current = source as JsonValue;
  const last = versions.at(-1);
  // The page's source carries every block id; a snapshot may have left them out.
  const identified = (spec: JsonValue) => specHash(assignBlockIds(spec));
  if (last === undefined || identified(last.spec) !== identified(current)) {
    versions.push({ spec: current, actor: { kind: 'person' }, message: 'imported page' });
  }

  let id = '';
  let head: string | null = null;
  let revisions = 0;
  for (const version of versions) {
    const request = {
      spec: version.spec,
      actor: version.actor,
      ...(version.message === undefined ? {} : { message: version.message }),
      ...(version.at === undefined ? {} : { at: version.at }),
    };
    const result: FileSaveResult =
      head === null
        ? await store.create({ path, ...request })
        : await store.save({ id, baseRevision: head, ...request });
    if (!result.ok) {
      const first = result.diagnostics.find((item) => item.severity === 'error');
      // An old version this compiler refuses is left out; the current one is not.
      if (version.spec !== current && result.code === 'INVALID_DOCUMENT') continue;
      throw new RenderError(
        'SPEC_VALIDATION_ERROR',
        first ? `${result.message}: ${first.path} ${first.message}` : result.message,
      );
    }
    id = result.document.id;
    head = result.document.revision.id;
    if (!result.unchanged) revisions += 1;
  }
  return { id, path, revisions, rejected };
}
