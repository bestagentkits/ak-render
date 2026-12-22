/**
 * The style rules of a file's `<style>` elements. A selector is a tag, `.class`,
 * `#id` or `*`, alone or in a comma list; every other rule is named to the
 * caller and not applied.
 */
import type { XmlElement } from './svg-tokenizer.js';

/** A longer single value is not read. */
export const MAX_STYLE_VALUE = 4_096;

export interface Declaration {
  property: string;
  value: string;
  important: boolean;
}

/** The `name: value` pairs of a `style` attribute or a rule body. */
export function declarations(text: string): Declaration[] {
  const out: Declaration[] = [];
  for (const part of text.split(';')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    let value = part.slice(colon + 1).trim();
    const bang = value.lastIndexOf('!');
    const important =
      bang >= 0 &&
      value
        .slice(bang + 1)
        .trim()
        .toLowerCase() === 'important';
    if (important) value = value.slice(0, bang).trim();
    if (property) out.push({ property, value, important });
  }
  return out;
}

export function withoutComments(css: string): string {
  let out = '';
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf('/*', at);
    if (open < 0) return out + css.slice(at);
    out += `${css.slice(at, open)} `;
    const close = css.indexOf('*/', open + 2);
    if (close < 0) break;
    at = close + 2;
  }
  return out;
}

const SELECTOR = /^(\*|[.#]?-?[A-Za-z_][A-Za-z0-9_-]*)$/;

interface Held {
  value: string;
  important: boolean;
  order: number;
}

export class Stylesheet {
  /** By selector as written: `rect`, `.name`, `#id` or `*`. */
  private readonly rules = new Map<string, Map<string, Held>>();
  private order = 0;

  constructor(private readonly properties: ReadonlySet<string>) {}

  add(
    css: string,
    unsupported: (what: string, kind: 'selector' | 'property' | 'value') => void,
  ): void {
    const text = withoutComments(css);
    let at = 0;
    while (at < text.length) {
      const open = text.indexOf('{', at);
      const close = open < 0 ? -1 : text.indexOf('}', open + 1);
      if (close < 0) {
        const rest = text.slice(at).trim();
        if (rest) unsupported(rest, 'selector');
        return;
      }
      const selectors = text.slice(at, open).split(',');
      const body = declarations(text.slice(open + 1, close));
      at = close + 1;
      this.order += 1;
      const applied = new Map<string, Held>();
      for (const { property, value, important } of body) {
        if (!this.properties.has(property)) unsupported(property, 'property');
        else if (value.length > MAX_STYLE_VALUE) unsupported(property, 'value');
        else if (important || !applied.get(property)?.important)
          applied.set(property, { value, important, order: this.order });
      }
      for (const selector of selectors) {
        const name = selector.trim();
        if (name.length > 200 || !SELECTOR.test(name)) {
          unsupported(name, 'selector');
          continue;
        }
        if (applied.size === 0) continue;
        let held = this.rules.get(name);
        if (!held) {
          held = new Map();
          this.rules.set(name, held);
        }
        for (const [property, entry] of applied)
          if (entry.important || !held.get(property)?.important) held.set(property, entry);
      }
    }
  }

  /** The winning declaration of each property for one element. */
  match(element: XmlElement): Map<string, { value: string; important: boolean }> {
    const found = new Map<string, Held & { weight: number }>();
    if (this.rules.size === 0) return found;
    const take = (selector: string, weight: number) => {
      for (const [property, entry] of this.rules.get(selector) ?? []) {
        const now = found.get(property);
        const wins =
          !now ||
          (entry.important !== now.important
            ? entry.important
            : weight !== now.weight
              ? weight > now.weight
              : entry.order > now.order);
        if (wins) found.set(property, { ...entry, weight });
      }
    };
    take('*', 0);
    take(element.name.replace(/^svg:/, ''), 1);
    for (const name of new Set((element.attributes.get('class') ?? '').split(/\s+/)))
      if (name) take(`.${name}`, 10);
    const id = element.attributes.get('id');
    if (id) take(`#${id}`, 100);
    return found;
  }
}
