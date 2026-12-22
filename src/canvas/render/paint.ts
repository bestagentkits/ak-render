/**
 * What the scene drawing shares: number and attribute writing, and `<defs>`
 * whose ids come from the layer key, so one layer can be drawn again without
 * renaming anything else.
 */
import { escapeAttribute } from '../../render/escape.js';
import { tidy } from '../geometry/affine.js';

export const num = (value: number): string => String(tidy(value, 4));
export const attr = (value: string): string => escapeAttribute(value);

/** A reversible, collision-free XML id fragment for a layer key. */
export const safeId = (key: string): string =>
  key.replace(/[^A-Za-z0-9-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`);

/** Collects the `<defs>` of one layer. */
export function createDefs(key: string) {
  const parts: string[] = [];
  let count = 0;
  return {
    add(markup: (id: string) => string): string {
      count += 1;
      const id = `ak-${safeId(key)}-${count}`;
      parts.push(markup(id));
      return id;
    },
    markup: (): string => (parts.length ? `<defs>${parts.join('')}</defs>` : ''),
  };
}
export type Defs = ReturnType<typeof createDefs>;
