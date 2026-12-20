/**
 * Per-render handles for the MCP App view on the stdio server.
 *
 * A render result names its compiled bytes with a handle
 * (`ak-render-render://<sha256 hex>`), and the view reads them with
 * `resources/read`. Stdio keeps the last few pages in process memory, keyed by
 * their SHA-256, and never touches disk or network for them. An evicted or
 * unknown handle is gone for good: the reader gets `RENDER_EXPIRED`, never
 * stale or partial bytes.
 */

/** Scheme of a per-render handle. */
export const RENDER_HANDLE_SCHEME = 'ak-render-render://';

const HANDLE = /^ak-render-render:\/\/([0-9a-f]{64})$/u;

/** Defaults: a few recent pages, bounded by count and by total size. */
export const DEFAULT_HANDLE_CAPACITY = 8;
export const DEFAULT_HANDLE_MAX_BYTES = 32 * 1024 * 1024;

export interface RenderHandleStore {
  /** Keep `html` under its hex SHA-256 and return the handle URI. */
  put(sha256Hex: string, html: string): string;
  /** The bytes a handle names, or `undefined` once evicted or never stored. */
  read(handle: string): string | undefined;
  /** Number of pages held, for tests. */
  readonly size: number;
}

/** True when `uri` has the shape of a per-render handle (live or not). */
export function isRenderHandle(uri: unknown): uri is string {
  return typeof uri === 'string' && HANDLE.test(uri);
}

export function renderHandleFor(sha256Hex: string): string {
  return `${RENDER_HANDLE_SCHEME}${sha256Hex}`;
}

/**
 * An in-memory, least-recently-used store. Putting or reading an entry makes
 * it the newest; the oldest go first when either bound is exceeded.
 */
export function createRenderHandleStore(
  options: { capacity?: number; maxBytes?: number } = {},
): RenderHandleStore {
  const capacity = options.capacity ?? DEFAULT_HANDLE_CAPACITY;
  const maxBytes = options.maxBytes ?? DEFAULT_HANDLE_MAX_BYTES;
  const entries = new Map<string, string>();
  let bytes = 0;
  const encoder = new TextEncoder();
  const sizes = new Map<string, number>();

  const remove = (key: string): void => {
    bytes -= sizes.get(key) ?? 0;
    sizes.delete(key);
    entries.delete(key);
  };

  return {
    put(sha256Hex, html) {
      if (!/^[0-9a-f]{64}$/u.test(sha256Hex)) throw new TypeError('expected a hex SHA-256');
      if (entries.has(sha256Hex)) remove(sha256Hex);
      const size = encoder.encode(html).length;
      entries.set(sha256Hex, html);
      sizes.set(sha256Hex, size);
      bytes += size;
      for (const key of entries.keys()) {
        if (entries.size <= capacity && bytes <= maxBytes) break;
        if (key === sha256Hex) continue;
        remove(key);
      }
      return renderHandleFor(sha256Hex);
    },
    read(handle) {
      const key = HANDLE.exec(handle)?.[1];
      if (key === undefined) return undefined;
      const html = entries.get(key);
      if (html === undefined) return undefined;
      // Touch: move to the newest position.
      entries.delete(key);
      entries.set(key, html);
      return html;
    },
    get size() {
      return entries.size;
    },
  };
}
