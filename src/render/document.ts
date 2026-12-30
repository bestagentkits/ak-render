/**
 * Document assembly.
 *
 * The emitted artifact is a single file that must be self-defending: it is
 * opened from `file://`, so it cannot rely on response headers. The Content
 * Security Policy is therefore embedded, derived from the page's own network
 * policy, and the inline style and script elements carry deterministic nonces
 * so the policy can name exactly what is allowed instead of falling back to
 * `'unsafe-inline'`.
 *
 * Nonces are derived from a content hash, not from randomness: a random nonce
 * would break byte-determinism, and a nonce does not need to be unpredictable
 * to be useful here (it only has to distinguish the compiler's own elements).
 */

import { ADAPTER_STYLE_MARKER } from '../diagram/adapter.js';
import { stableHash } from '../hash.js';
import type { IrDocument, NetworkPolicy } from '../ir.js';
import { nonDefaultRecipes } from '../theme/recipes.js';
import { chromeFor } from './chrome-strings.js';
import { escapeAttribute, escapeText } from './escape.js';
import { type MotionPolicy, rootMotionAttribute } from './motion.js';
import { needsLiveRegion } from './runtime.js';

export interface DocumentInput {
  ir: IrDocument;
  compilerVersion: string;
  css: string;
  /** `data:` URLs of the faces to decode before the first paint. */
  fontPreloads?: readonly string[];
  js: string;
  body: string;
  /** Extra origins a permitted capability needs in the policy, deduplicated. */
  allowedOrigins: string[];
  /**
   * Origins the page fetches from (remote glTF/GLB under the `models`
   * capability). They open `connect-src` and nothing else; absent or empty
   * keeps it `'none'`.
   */
  connectOrigins?: string[];
  /**
   * The page loads a glTF model. GLTFLoader reads inlined models and their
   * buffers through `fetch` (`data:`) and GLB textures through `blob:` URLs,
   * so `connect-src` and `img-src` open to exactly those schemes and the
   * allowed model origins; a page without a model keeps `connect-src 'none'`.
   */
  modelLoader?: boolean;
  /**
   * The page plays audio or video embedded as `data:` URIs (the spec's
   * `assets`), or is an editable page that can insert them, so `media-src`
   * names `data:`. Absent, the policy is unchanged.
   */
  embeddedMedia?: boolean;
  themeToggle: boolean;
  /** Resolved theme density, emitted as a document-level attribute. */
  density: string;
  /** The theme's motion policy; the runtime reads it from the root element. */
  motion?: MotionPolicy;
  /**
   * Resolved component recipes. Each non-default choice becomes a
   * `data-r-<surface>` attribute that scopes its recipe sheet; defaults emit
   * nothing, so a page without recipes keeps its bytes.
   */
  recipes?: Readonly<Record<string, string>>;
  /** Rendered page outline; omitted or empty when the page has none. */
  outline?: string;
  /**
   * Emit the live region. Omitted: derived from the core features the page's
   * blocks declare; the compiler passes it so registry features count too.
   */
  liveRegion?: boolean;
  /**
   * The serialized spec of an editable page (`compile({ editable: true })`),
   * emitted as inert JSON before the runtime that reads it.
   */
  editSource?: string;
  /** The editor manifest of an editable page (`src/editor/editor-manifest.ts`), as inert JSON. */
  editManifest?: string;
  /**
   * The editable page's document identity as serialized JSON (`{"id":...}`),
   * read by its drafts and history. Emitted only with `editSource`.
   */
  editDocument?: string;
  /**
   * The bundled compiler of an editable page, kept inert (`text/plain`) until
   * the page saves or exports and runs it under the page's script nonce.
   * Emitted only with `editSource`; never contains `</script`.
   */
  editCompiler?: string;
  /** Serialized history an editable export opted into, as inert JSON. */
  editHistory?: string;
}

export interface AssembledDocument {
  html: string;
  csp: string;
  styleNonce: string;
  scriptNonce: string;
}

function directives(
  policy: NetworkPolicy,
  input: DocumentInput,
  styleNonce: string,
  scriptNonce: string,
): string {
  const origins = [...new Set(input.allowedOrigins)].sort();
  const connects = [...new Set(input.connectOrigins ?? [])].sort();
  // `'self'` lets the page's own relative assets load when the file is served
  // over HTTP(S) instead of opened from disk. It adds no fetch path: remote URLs
  // in the spec are still gated by the network policy before they reach markup.
  const loader = input.modelLoader === true;
  const imageSources = [
    ...new Set([
      'data:',
      ...(loader ? ['blob:'] : []),
      'file:',
      "'self'",
      ...origins,
      ...(loader ? connects : []),
    ]),
  ];
  const connectSources = loader ? ['data:', 'blob:', ...connects] : connects;
  const mediaSources = [
    ...(input.embeddedMedia === true ? ['data:'] : []),
    'file:',
    "'self'",
    ...origins,
  ];
  const parts = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    connectSources.length === 0 ? "connect-src 'none'" : `connect-src ${connectSources.join(' ')}`,
    // Only embedded `data:` faces are ever allowed; a page without one keeps fonts closed.
    input.css.includes('@font-face') ? 'font-src data:' : "font-src 'none'",
    `img-src ${imageSources.join(' ')}`,
    `media-src ${mediaSources.join(' ')}`,
    `style-src 'nonce-${styleNonce}'`,
  ];
  parts.push(input.js === '' ? "script-src 'none'" : `script-src 'nonce-${scriptNonce}'`);
  if (policy !== 'deny' && policy.allow.length > 0) {
    parts.push(`/* network capabilities: ${policy.allow.join(', ')} */`);
  }
  return parts.join('; ');
}

export function buildContentSecurityPolicy(input: DocumentInput): {
  csp: string;
  styleNonce: string;
  scriptNonce: string;
} {
  const styleNonce = `ak${stableHash(input.css).slice(0, 16)}`;
  const scriptNonce = `ak${stableHash(input.js).slice(0, 16)}`;
  return {
    csp: directives(input.ir.policy.network, input, styleNonce, scriptNonce),
    styleNonce,
    scriptNonce,
  };
}

/**
 * Give accepted diagram adapter `<style>` elements the page style nonce.
 *
 * Adapter markup passed the trust check before it reached the body, and the
 * renderer marked each of its style elements. Spec text cannot forge the
 * marker, because every `<` in spec text is escaped. The policy stays
 * nonce-only: no `'unsafe-inline'`, and inline `style` attributes stay refused.
 */
function nonceAdapterStyles(body: string, styleNonce: string): string {
  return body.replaceAll(
    `<style ${ADAPTER_STYLE_MARKER}`,
    `<style nonce="${escapeAttribute(styleNonce)}" ${ADAPTER_STYLE_MARKER}`,
  );
}

function motionAttribute(policy: MotionPolicy | undefined): string {
  const value = rootMotionAttribute(policy ?? 'full');
  return value === undefined ? '' : ` data-motion="${value}"`;
}

export function assembleDocument(input: DocumentInput): AssembledDocument {
  const { csp, styleNonce, scriptNonce } = buildContentSecurityPolicy(input);
  const { meta } = input.ir;
  const chrome = chromeFor(meta.locale);
  const liveRegion =
    (input.liveRegion ??
    needsLiveRegion(new Set(input.ir.nodes.flatMap((node) => node.runtimeFeatures))))
      ? `<div class="ak-sr" data-ak-live role="status" aria-live="polite"></div>`
      : '';
  const themeToggle = input.themeToggle
    ? `<div class="ak-page-bar"><button type="button" class="ak-btn ak-theme-toggle" data-ak-theme-toggle aria-pressed="false" aria-label="${chrome('Toggle dark theme')}">${chrome('Dark')}</button></div>`
    : '';
  // Share metadata comes only from the spec's own meta, so it stays
  // deterministic and never invents a URL the artifact does not have.
  const description =
    meta.description === undefined
      ? ''
      : [
          `<meta name="description" content="${escapeAttribute(meta.description)}" />`,
          `<meta property="og:description" content="${escapeAttribute(meta.description)}" />`,
        ].join('\n');
  const share = [
    `<meta property="og:title" content="${escapeAttribute(meta.title)}" />`,
    '<meta property="og:type" content="article" />',
    '<meta name="twitter:card" content="summary" />',
  ].join('\n');

  // The colophon names the generator and offers a way back to the top; it holds
  // no dates or paths, so the artifact stays byte-deterministic.
  const colophon = [
    '<footer class="ak-colophon">',
    `<p><span class="ak-colophon-title">${escapeText(meta.title)}</span>`,
    `<span>${chrome('Generated by {tool}', { tool: `@bestagentkits/render ${escapeText(input.compilerVersion)}` })}</span></p>`,
    `<a href="#ak-main-content">${chrome('Back to top')}</a>`,
    '</footer>',
  ].join('');

  const outline = input.outline ?? '';
  const recipeAttributes = nonDefaultRecipes(input.recipes)
    .map(([surface, choice]) => ` data-r-${surface}="${escapeAttribute(choice)}"`)
    .join('');
  const html = [
    '<!DOCTYPE html>',
    `<html lang="${escapeAttribute(meta.locale)}" data-density="${escapeAttribute(input.density)}"${motionAttribute(input.motion)}${recipeAttributes}>`,
    '<head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    '<meta name="color-scheme" content="light dark" />',
    `<meta name="generator" content="@bestagentkits/render ${escapeAttribute(input.compilerVersion)}" />`,
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}" />`,
    `<title>${escapeText(meta.title)}</title>`,
    description,
    share,
    // After the share tags: a link unfurler may read only the start of the file.
    ...(input.fontPreloads ?? []).map(
      (url) =>
        `<link rel="preload" as="font" type="font/woff2" crossorigin="anonymous" href="${url}" />`,
    ),
    `<style nonce="${escapeAttribute(styleNonce)}">${input.css}</style>`,
    '</head>',
    '<body>',
    `<a class="ak-skip" href="#ak-main-content">${chrome('Skip to main content')}</a>`,
    '<div class="ak-progress-rail" aria-hidden="true"></div>',
    `<div class="ak-shell${outline === '' ? '' : ' ak-shell--outline'}">`,
    themeToggle,
    nonceAdapterStyles(input.body, styleNonce),
    outline,
    colophon,
    '</div>',
    liveRegion,
    input.editSource === undefined
      ? ''
      : `<script type="application/json" id="ak-edit-source">${input.editSource}</script>`,
    input.editManifest === undefined
      ? ''
      : `<script type="application/json" id="ak-edit-registry">${input.editManifest}</script>`,
    input.editSource === undefined || input.editDocument === undefined
      ? ''
      : `<script type="application/json" id="ak-edit-document">${input.editDocument}</script>`,
    input.editSource === undefined || input.editHistory === undefined
      ? ''
      : `<script type="application/json" id="ak-edit-history">${input.editHistory}</script>`,
    input.editSource === undefined || input.editCompiler === undefined
      ? ''
      : `<script type="text/plain" id="ak-edit-compiler">${input.editCompiler}</script>`,
    input.js === '' ? '' : `<script nonce="${escapeAttribute(scriptNonce)}">${input.js}</script>`,
    '</body>',
    '</html>',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n');

  return { html, csp, styleNonce, scriptNonce };
}
