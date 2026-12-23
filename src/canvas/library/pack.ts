/** A library made from the components of a design, with the tokens and assets they name. */

import { isTokenRef } from '../../design/dependencies.js';
import { childIds, nodeOf, subtreeIds } from '../../design/tree.js';
import type {
  DesignDocument,
  DesignNode,
  InstanceNode,
  LibraryLicense,
  LibraryNotice,
} from '../../design/types.js';
import { ROOT_FIELDS } from '../../design/validate.js';
import { namedBy, referencedAssets, withAliases } from './references.js';
import { LIBRARY_KIND, LIBRARY_VERSION, type LibraryFile } from './types.js';

export interface PackOptions {
  id: string;
  release: number;
  name?: string;
  license?: LibraryLicense;
  provenance?: LibraryFile['provenance'];
  /** Component ids; all the design's own components when absent. */
  components?: string[];
}

export type PackResult =
  | { ok: true; file: LibraryFile; warnings: string[] }
  | { ok: false; message: string };

/**
 * What the file takes from libraries the design uses, with their terms: the
 * packer's licence does not reach it. Notices those libraries carried go along.
 */
function noticesFor(
  doc: DesignDocument,
  components: ReadonlySet<string>,
  tokens: ReadonlySet<string>,
  assets: ReadonlySet<string>,
): LibraryNotice[] {
  const out: LibraryNotice[] = [];
  for (const use of doc.libraries ?? []) {
    const taken = use.components.map((c) => c.id).filter((id) => components.has(id));
    const needs =
      taken.length > 0 ||
      use.tokens.some((t) => tokens.has(t.name)) ||
      use.assets.some((a) => assets.has(a.id));
    if (!needs) continue;
    out.push({
      library: use.id,
      release: use.release,
      ...(use.license ? { license: use.license } : {}),
      ...(use.provenance ? { provenance: use.provenance } : {}),
      components: taken,
    });
    for (const notice of use.notices ?? [])
      out.push({ ...notice, components: notice.components.filter((id) => components.has(id)) });
  }
  return out;
}

const warningFor = (notice: LibraryNotice): string => {
  const terms = [notice.license?.spdx ?? notice.license?.name, notice.license?.holder]
    .filter(Boolean)
    .join(', ');
  return `content from library "${notice.library}" release ${notice.release} keeps its own licence (${terms || 'none declared'}) and is not covered by the licence of this library`;
};

export function packLibrary(doc: DesignDocument, options: PackOptions): PackResult {
  const borrowed = new Set((doc.libraries ?? []).flatMap((l) => l.components.map((c) => c.id)));
  // Components that are not inside another component, in document order.
  const tops: string[] = [];
  const stack = [...doc.children].reverse();
  while (stack.length > 0) {
    const id = stack.pop() as string;
    const node = nodeOf(doc, id);
    if (!node) continue;
    if (node.type === 'component') tops.push(id);
    else {
      const children = childIds(node);
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i] as string);
    }
  }
  const unknown = options.components?.find((id) => !tops.includes(id));
  if (unknown !== undefined)
    return { ok: false, message: `"${unknown.slice(0, 64)}" is not a component of the design` };
  const owner = new Map<string, string>();
  for (const top of tops) for (const id of subtreeIds(doc, top)) owner.set(id, top);
  const taken = new Set<string>();
  const want = [...(options.components ?? tops.filter((id) => !borrowed.has(id)))];
  while (want.length > 0) {
    const top = want.pop() as string;
    if (taken.has(top)) continue;
    taken.add(top);
    for (const id of subtreeIds(doc, top)) {
      const node = nodeOf(doc, id) as DesignNode;
      if (node.type !== 'instance') continue;
      const next = owner.get((node as InstanceNode).component);
      if (next !== undefined) want.push(next);
    }
  }
  if (taken.size === 0) return { ok: false, message: 'the design has no components to share' };
  const children = tops.filter((id) => taken.has(id));
  const inside = new Set(children.flatMap((id) => subtreeIds(doc, id)));
  const nodes: Record<string, DesignNode> = {};
  for (const id of inside) {
    const { locks, links, hidden, ...node } = nodeOf(doc, id) as DesignNode;
    const kept = links?.filter((link) => inside.has(link.to));
    const root = children.includes(id);
    nodes[id] = {
      ...node,
      ...(locks ? { locks } : {}),
      // Whether a definition shows on the canvas is each design's own choice.
      ...(hidden !== undefined && !root ? { hidden } : {}),
      ...(kept && kept.length > 0 ? { links: kept } : {}),
    } as DesignNode;
    if (node.type === 'instance') {
      const target = (node as unknown as InstanceNode).component;
      if (!inside.has(target))
        return { ok: false, message: `instance "${id}" shows a component that cannot be taken` };
    }
  }
  const used = namedBy(Object.values(nodes), new Map());
  // Every token of the design's own is published, used here or not.
  const borrowedTokens = new Set((doc.libraries ?? []).flatMap((l) => l.tokens.map((t) => t.name)));
  const own = Object.keys(doc.tokens ?? {}).filter((name) => !borrowedTokens.has(name));
  const wanted = withAliases(doc.tokens ?? {}, [...own, ...used.tokens]);
  const tokens = Object.fromEntries(
    Object.entries(doc.tokens ?? {}).filter(([name]) => wanted.has(name)),
  );
  for (const token of Object.values(tokens))
    if (isTokenRef(token.value) && !Object.hasOwn(tokens, token.value.token))
      return { ok: false, message: 'a token names a token the design lacks' };
  const referenced = referencedAssets(Object.values(nodes), Object.values(tokens), doc);
  const assets = Object.fromEntries(
    Object.entries(doc.assets ?? {}).filter(([id]) => referenced.has(id)),
  );
  const notices = noticesFor(doc, inside, wanted, referenced);
  const left = Object.keys(doc)
    .filter((key) => !ROOT_FIELDS.has(key))
    .map(
      (key) =>
        `$.${key.slice(0, 64)}: this version does not know this field; it belongs to the design and is not in the library`,
    );
  return {
    ok: true,
    warnings: [...left, ...notices.map(warningFor)],
    file: {
      kind: LIBRARY_KIND,
      version: LIBRARY_VERSION,
      id: options.id,
      release: options.release,
      ...(options.name === undefined ? {} : { name: options.name }),
      ...(options.license ? { license: options.license } : {}),
      ...(options.provenance ? { provenance: options.provenance } : {}),
      ...(notices.length > 0 ? { notices } : {}),
      children,
      nodes,
      ...(Object.keys(tokens).length > 0 ? { tokens } : {}),
      ...(Object.keys(assets).length > 0 ? { assets } : {}),
    },
  };
}
