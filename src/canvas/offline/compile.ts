/** Node entry point for an explicitly editable copy. The browser code stays
 * outside the normal Canvas library and is read only for this format. */
import { readFileSync } from 'node:fs';
import type { DesignDocument } from '../../design/types.js';
import { assemble } from './file.js';
import { pack } from './pack.js';

function runtime(): string {
  for (const location of [
    './runtime.bundle.js',
    '../../../dist/canvas/offline/runtime.bundle.js',
  ]) {
    try {
      return readFileSync(new URL(location, import.meta.url), 'utf8');
    } catch {
      // Source trees use the bundle from dist. Installed packages carry it beside this file.
    }
  }
  throw new Error(
    'Canvas editor unavailable. Run pnpm build before exporting an editable HTML file.',
  );
}

/** Compile a whole design for private, offline editing. No revision history. */
export function compileEditableCanvas(document: DesignDocument) {
  return assemble(pack(document), runtime());
}
