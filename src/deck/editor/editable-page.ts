/**
 * The parts `compileDeck` adds to make a deck editable: the source it edits, the
 * compiler that rebuilds the file offline and the editor runtime. Browser-safe,
 * so the compiler an editable deck carries can write the next editable copy.
 */

import { documentIdFrom, isDocumentId } from '../../document/document-identity.js';
import { EDITOR_CSS } from '../../editor/editor-styles.js';
import { HISTORY_CSS } from '../../editor/history-styles.js';
import { RenderError } from '../../errors.js';
import type { JsonValue } from '../../json.js';
import { serializeJsonForScript } from '../../render/escape.js';
import { specHash } from '../../spec/spec-hash.js';
import { withDeckIds } from '../identity.js';
import type { DeckDocument } from '../types.js';
import { DECK_EDITOR_CSS } from './editor-styles.js';
import type { HostFiles } from './host-files.js';

export interface EditableDeckOptions {
  /** Write an editable deck: the file carries its source and an editor. */
  editable?: boolean;
  /** The id drafts and history are kept under; by default, from the content. */
  documentId?: string;
  /** The bundled editor script of an editable deck. */
  editorRuntime?: string;
  /** The bundled deck compiler an editable deck carries to save itself. */
  editorCompiler?: string;
  /** History an editable export opted into (`ak-history/1`). */
  editableHistory?: JsonValue;
  /**
   * Files beside the source, read by a host that serves this page to edit a
   * deck in place. A file for the disk never carries them.
   */
  hostFiles?: HostFiles;
}

export interface EditableParts {
  css: string;
  runtime: string;
  /** Inert elements that follow the static view. */
  data: string;
}

const inert = (id: string, value: string, type = 'application/json'): string =>
  `<script type="${type}" id="${id}">${value}</script>`;

export function editableParts(deck: DeckDocument, options: EditableDeckOptions): EditableParts {
  const { editorRuntime: runtime, editorCompiler: compiler, documentId } = options;
  if (runtime === undefined || compiler === undefined) {
    throw new RenderError('INTERNAL_ERROR', 'an editable deck needs the editor and its compiler', {
      path: '$',
    });
  }
  if (/<\/script/iu.test(runtime) || /<\/script/iu.test(compiler)) {
    throw new RenderError('INTERNAL_ERROR', 'the editor bundles must not contain </script', {
      path: '$',
    });
  }
  if (documentId !== undefined && !isDocumentId(documentId)) {
    throw new RenderError(
      'SPEC_VALIDATION_ERROR',
      'documentId is 1 to 64 lowercase letters, digits or dashes',
      { path: '$', details: { option: 'documentId' } },
    );
  }
  const source = withDeckIds(deck);
  const id = documentId ?? documentIdFrom(specHash(source as unknown as JsonValue));
  return {
    css: `${EDITOR_CSS}\n${HISTORY_CSS}\n${DECK_EDITOR_CSS}`,
    runtime,
    data: [
      inert('ak-edit-source', serializeJsonForScript(source)),
      inert('ak-edit-document', serializeJsonForScript({ id })),
      ...(options.editableHistory === undefined
        ? []
        : [inert('ak-edit-history', serializeJsonForScript(options.editableHistory))]),
      ...(options.hostFiles === undefined
        ? []
        : [inert('ak-deck-files', serializeJsonForScript(options.hostFiles))]),
      inert('ak-edit-compiler', compiler, 'text/plain'),
    ].join('\n'),
  };
}
