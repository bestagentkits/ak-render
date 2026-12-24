/**
 * The MCP Apps adapter (ADR 0005): the `ui://` view template, capability
 * negotiation, the view's resources and render-result shaping.
 *
 * This module imports the compiler's types; the compiler never imports it, so
 * compiled bytes stay identical whether a page is written to disk, stored or
 * shown in a view (a unit test checks the import direction). The view is a
 * static, trusted template that frames the unchanged compiled page in a
 * nested `srcdoc` iframe; per-render bytes reach it through a handle read with
 * `resources/read`, never through the tool result.
 *
 * Experimental and off by default: a server serves the view only when it was
 * started with `AK_RENDER_MCP_APPS=1` and the client declares the
 * `io.modelcontextprotocol/ui` extension with `text/html;profile=mcp-app`.
 * Everything else sees exactly the tools, results and capabilities it saw
 * before.
 */

import { sha256Hex } from '../../hash.js';
import type { CompileResult } from '../../render/render.js';
import type { ToolResult } from '../mcp-protocol.js';
import {
  createRenderHandleStore,
  isRenderHandle,
  type RenderHandleStore,
} from './render-handles.js';
import { RENDER_VIEW_TEMPLATE } from './render-view.generated.js';

/** The MCP Apps extension a client declares in its capabilities. */
export const APPS_EXTENSION = 'io.modelcontextprotocol/ui';
/** The view's MIME type; a client must list it under the extension's `mimeTypes`. */
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';
/** Major version of the view contract; part of the template URI. */
export const VIEW_VERSION = 1;
/** The one view template this release serves. */
export const VIEW_URI = `ui://ak-render/view/${VIEW_VERSION}`;
/** The `_meta` key a render result names its bytes under, for the view only. */
export const VIEW_RESULT_META_KEY = 'ak-render/view';
/** Environment flag that turns the experimental view on. */
export const APPS_FLAG = 'AK_RENDER_MCP_APPS';
/** `data.code` of a `resources/read` for a handle whose bytes are gone. */
export const RENDER_EXPIRED = 'RENDER_EXPIRED';
/** Tools whose result the view shows. Only `render` in this slice. */
export const VIEW_TOOLS: readonly string[] = ['render'];

/** The template and its digest, as generated from `view/render-view.html`. */
export const VIEW_TEMPLATE = RENDER_VIEW_TEMPLATE;

/**
 * `_meta.ui` of the template: no connect, resource or frame domains (the page
 * arrives as `srcdoc`, which no origin serves), and a host border.
 */
export const VIEW_UI_META = {
  csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
  prefersBorder: true,
} as const;

/** One server's view state: its handle store and what a legacy client declared. */
export interface McpAppsSurface {
  readonly handles: RenderHandleStore;
  /** Set by a legacy `initialize`; stdio is one client per process. */
  legacyUi: boolean;
}

export function createAppsSurface(store: RenderHandleStore = createRenderHandleStore()) {
  const surface: McpAppsSurface = { handles: store, legacyUi: false };
  return surface;
}

/** The surface for a server whose environment turns the flag on, else `undefined`. */
export function appsSurfaceFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): McpAppsSurface | undefined {
  return env[APPS_FLAG] === '1' ? createAppsSurface() : undefined;
}

/** True when client capabilities declare the Apps extension with the view's MIME type. */
export function declaresAppsSupport(capabilities: unknown): boolean {
  if (typeof capabilities !== 'object' || capabilities === null) return false;
  const extensions = (capabilities as { extensions?: unknown }).extensions;
  if (typeof extensions !== 'object' || extensions === null) return false;
  const ui = (extensions as Record<string, unknown>)[APPS_EXTENSION];
  if (typeof ui !== 'object' || ui === null) return false;
  const mimeTypes = (ui as { mimeTypes?: unknown }).mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(APP_MIME_TYPE);
}

/** A tool list entry, with `_meta.ui.resourceUri` on the tools the view shows. */
export function withViewLink<T extends { name: string }>(entry: T): T {
  if (!VIEW_TOOLS.includes(entry.name)) return entry;
  return { ...entry, _meta: { ui: { resourceUri: VIEW_URI } } };
}

/** The template's `resources/list` entry. */
export function viewResourceEntry(): Record<string, unknown> {
  return {
    uri: VIEW_URI,
    name: 'ak-render-view',
    title: 'AK Render page view',
    description: 'Shows a rendered page with its outline.',
    mimeType: APP_MIME_TYPE,
    size: VIEW_TEMPLATE.size,
    _meta: { ui: VIEW_UI_META },
  };
}

/** Methods this module answers for a client with the view. */
export const VIEW_RESOURCE_METHODS = [
  'resources/list',
  'resources/templates/list',
  'resources/read',
] as const;
export type ViewResourceMethod = (typeof VIEW_RESOURCE_METHODS)[number];

export function isViewResourceMethod(method: string): method is ViewResourceMethod {
  return (VIEW_RESOURCE_METHODS as readonly string[]).includes(method);
}

/** True when `resources/read` of `uri` is this module's to answer. */
export function isViewResourceUri(uri: unknown): boolean {
  return uri === VIEW_URI || isRenderHandle(uri);
}

/** The outcome of a view `resources/read`. */
export type ViewReadOutcome =
  | { kind: 'result'; result: Record<string, unknown>; cacheScope: 'public' | 'private' }
  | { kind: 'invalid'; message: string; data?: Record<string, unknown> };

/** Answer `resources/read` of the template or a per-render handle. */
export function readViewResource(uri: unknown, surface: McpAppsSurface): ViewReadOutcome {
  if (uri === VIEW_URI) {
    return {
      kind: 'result',
      cacheScope: 'public',
      result: {
        contents: [
          {
            uri: VIEW_URI,
            mimeType: APP_MIME_TYPE,
            text: VIEW_TEMPLATE.text,
            _meta: { ui: VIEW_UI_META },
          },
        ],
      },
    };
  }
  if (isRenderHandle(uri)) {
    const html = surface.handles.read(uri);
    if (html === undefined) {
      return {
        kind: 'invalid',
        message: 'the rendered page has expired; render it again',
        data: { code: RENDER_EXPIRED, uri },
      };
    }
    return {
      kind: 'result',
      cacheScope: 'private',
      result: { contents: [{ uri, mimeType: 'text/html', text: html }] },
    };
  }
  return {
    kind: 'invalid',
    message: `resource not found: ${String(uri).slice(0, 200)}`,
  };
}

/** Longest heading the outline carries; the view needs a label, not the text. */
const MAX_HEADING = 120;
/** Most outline entries a result carries. */
const MAX_OUTLINE = 100;
const HEADING_PROPS = ['title', 'heading', 'headline', 'label'] as const;

/** One top-level block as the outline shows it. */
export interface OutlineEntry {
  id: string;
  type: string;
  heading?: string;
}

/**
 * `structuredContent` of a render result: what the view draws even after the
 * bytes expire, and what a host may show the model. Never HTML and never the
 * spec body.
 */
export function renderStructuredContent(
  compiled: Pick<CompileResult, 'ir' | 'warnings'>,
  remote: { artifactUrl?: string; expiresAt?: string } = {},
): Record<string, unknown> {
  const root = compiled.ir.nodes.find((node) => node.id === compiled.ir.rootId);
  const byId = new Map(compiled.ir.nodes.map((node) => [node.id, node]));
  const top = (root?.children ?? []).flatMap((id) => {
    const node = byId.get(id);
    return node === undefined ? [] : [node];
  });
  const outline: OutlineEntry[] = top.slice(0, MAX_OUTLINE).map((node) => {
    const heading = HEADING_PROPS.map((key) => node.props[key]).find(
      (value): value is string => typeof value === 'string' && value.trim() !== '',
    );
    return {
      id: node.id,
      type: node.type,
      ...(heading === undefined ? {} : { heading: heading.trim().slice(0, MAX_HEADING) }),
    };
  });
  const counts = { error: 0, warning: 0 };
  for (const diagnostic of compiled.warnings) counts[diagnostic.severity] += 1;
  return {
    title: compiled.ir.meta.title,
    outline,
    ...(top.length > MAX_OUTLINE ? { outlineTruncated: true } : {}),
    diagnostics: counts,
    ...(remote.artifactUrl === undefined ? {} : { artifactUrl: remote.artifactUrl }),
    ...(remote.expiresAt === undefined ? {} : { expiresAt: remote.expiresAt }),
  };
}

/**
 * Add the view's data to a render result: keep the bytes under a handle, put
 * the outline in `structuredContent` and the handle in `_meta`. `content` is
 * left exactly as the caller built it.
 */
export async function withRenderView(
  base: ToolResult,
  compiled: Pick<CompileResult, 'html' | 'ir' | 'warnings'>,
  surface: McpAppsSurface,
): Promise<ToolResult> {
  const hex = await sha256Hex(compiled.html);
  const handle = surface.handles.put(hex, compiled.html);
  return {
    ...base,
    structuredContent: renderStructuredContent(compiled),
    _meta: {
      ...base._meta,
      [VIEW_RESULT_META_KEY]: { version: VIEW_VERSION, handle, sha256: `sha256:${hex}` },
    },
  };
}

/**
 * The view as the capability manifest records it for a surface that ships it.
 * The local stdio server ships it behind the flag; the hosted server does not
 * serve it yet.
 */
export const VIEW_CAPABILITY = {
  uri: VIEW_URI,
  mimeType: APP_MIME_TYPE,
  sha256: RENDER_VIEW_TEMPLATE.sha256,
  size: RENDER_VIEW_TEMPLATE.size,
  tools: VIEW_TOOLS,
  errorCodes: [RENDER_EXPIRED],
  flag: 'AK_RENDER_MCP_APPS=1',
};
