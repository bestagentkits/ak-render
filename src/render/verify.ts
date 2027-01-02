/**
 * Post-render verification.
 *
 * The compiler checks its own output before releasing it. These are invariants
 * that must hold for every emitted artifact regardless of the spec, so a
 * regression in a renderer fails the compile instead of shipping a page with a
 * missing main landmark or an inline handler.
 */

import { type Diagnostic, DiagnosticBag } from '../diagnostics.js';
import type { IrDocument } from '../ir.js';
import type { FeatureModule } from '../registry/block-module.js';
import type { RuntimeFeature } from '../registry/roster.js';
import {
  cssImports,
  cssLoadsRemotely,
  isRemoteUrl,
  isScriptUrl,
  readTags,
  type Tag,
  urlsOf,
} from './markup.js';
import { motionDiagnostics } from './motion.js';

export interface VerifyInput {
  html: string;
  ir: Pick<IrDocument, 'policy'>;
  csp: string;
  styleNonce: string;
  scriptNonce: string;
  features: ReadonlySet<RuntimeFeature>;
  css: string;
  js: string;
  /** Registry features; their markers are checked like the core ones. */
  moduleFeatures?: readonly FeatureModule[];
  /**
   * A slide deck: it has no skip link, and embeds widget CSS without the page
   * features that would declare it. Every safety check still applies.
   */
  deck?: boolean;
}

/**
 * A stable substring that must appear in the emitted CSS exactly when the
 * feature is used. The bidirectional check below is what proves feature CSS is
 * tree-shaken rather than merely present.
 */
const FEATURE_MARKERS: Readonly<Partial<Record<RuntimeFeature, string>>> = {
  tabs: '.ak-tabs',
  accordion: '.ak-accordion',
  carousel: '.ak-carousel',
  slider: '.ak-slider',
  dialog: 'dialog.ak-dialog',
  filter: '.ak-search',
  syntax: '.ak-tk-',
  theme: '.ak-theme-toggle',
  chart: '.ak-chart',
  diagram: '.ak-diagram',
  'diagram-viewer': '.ak-dv-bar',
  media: '.ak-media-fallback',
  'media-size': '.ak-media :is(img,video)[width][height]',
  outline: '.ak-toc',
  bento: '.ak-bento',
  marquee: '.ak-marquee',
  terminal: '.ak-terminal',
  tree: '.ak-tree',
  'before-after': '.ak-ba-stage',
  kpi: '.ak-kpi',
  showcase: '.ak-showcase',
  cta: '.ak-cta',
  frame: '.ak-frame-view',
  checklist: '.ak-checklist',
  state: '.ak-when',
  motion: '[data-ak-motion]',
  cite: '.ak-cite{',
  annotation: '.ak-annot{',
  'source-kind': '.ak-kind{',
  'story-exhibit': '.ak-story-exhibits{',
  'story-chart': '.ak-story-exhibits[data-ak-charted]',
  'story-kpi': '.ak-story-exhibits .ak-kpi-grid',
  signal: '.ak-signals{',
  'chart-highlight': '.ak-chart[data-ak-highlight]{',
  'stat-link': '.ak-stat-link{',
  'stat-fit': '.ak-stats[data-ak-fit]{',
  'stat-hold': '.ak-stats:has(>:nth-child(13)){',
  'quote-break': '.ak-quote cite[data-ak-break]{',
  'code-wrap': 'html[data-ak-still] .ak-code pre{',
  'table-fit': 'html[data-ak-still] .ak-main .ak-table-wrap:not([data-ak-still-fit])',
  'hero-text': '.ak-hero p{overflow-wrap',
};

/** Features whose behavior requires emitted JavaScript. */
const SCRIPTED_FEATURES: readonly RuntimeFeature[] = [
  'tabs',
  'carousel',
  'slider',
  'filter',
  'theme',
  'dialog',
  'outline',
  'before-after',
  'state',
  'diagram-viewer',
];

export function verifyDocument(input: VerifyInput): Diagnostic[] {
  const bag = new DiagnosticBag();
  const { html } = input;
  const tags = readTags(html);
  const open = tags.filter((tag) => !tag.closing);
  const named = (name: string): Tag[] => open.filter((tag) => tag.name === name);
  const has = (tag: Tag, name: string): boolean => tag.attributes.some(([key]) => key === name);
  const valuesOf = (name: string): string[] =>
    open.flatMap((tag) => tag.attributes.filter(([key]) => key === name).map(([, value]) => value));
  const report = (
    message: string,
    code: 'SPEC_VALIDATION_ERROR' | 'INTERNAL_ERROR' | 'POLICY_VIOLATION' = 'INTERNAL_ERROR',
  ): void => {
    bag.add({ code, message, path: '$' });
  };

  if (named('h1').length !== 1) {
    report(`expected exactly one <h1>, found ${named('h1').length}`);
  }
  if (!/<main[\s>]/iu.test(html)) report('missing a <main> landmark');
  if (!/<html[^>]+lang="/iu.test(html)) report('missing a language attribute on <html>');
  if (input.deck !== true && !/<a class="ak-skip"/iu.test(html)) report('missing a skip link');

  if (!/default-src 'none'/u.test(input.csp)) report("CSP must start from default-src 'none'");
  if (/unsafe-inline|unsafe-eval/iu.test(input.csp)) {
    report('CSP must not permit unsafe-inline or unsafe-eval', 'POLICY_VIOLATION');
  }
  if (!input.csp.includes(`'nonce-${input.styleNonce}'`))
    report('CSP style nonce does not match the emitted style element');
  if (input.js === '') {
    if (!input.csp.includes("script-src 'none'")) {
      report("expected script-src 'none' when no script is emitted");
    }
  } else if (!input.csp.includes(`script-src 'nonce-${input.scriptNonce}'`)) {
    report('CSP script nonce does not match the emitted script element');
  }

  if (open.some((tag) => tag.attributes.some(([name]) => /^on[a-z]/u.test(name)))) {
    report('emitted inline event handler attribute', 'POLICY_VIOLATION');
  }
  if (
    named('link').some((tag) =>
      tag.attributes.some(([k, v]) => k === 'rel' && /stylesheet/iu.test(v)),
    )
  ) {
    report('emitted a remote stylesheet link', 'POLICY_VIOLATION');
  }
  // Only where CSS is read: the same words in text or an attribute are data.
  const styles = [...named('style').map((tag) => tag.text ?? ''), ...valuesOf('style')];
  if ([...styles, input.css].some(cssImports)) {
    report('emitted an @import rule', 'POLICY_VIOLATION');
  }
  if (named('base').length > 0) report('emitted a base element', 'POLICY_VIOLATION');
  if (
    named('meta').some((tag) =>
      tag.attributes.some(([k, v]) => k === 'http-equiv' && /^\s*refresh\s*$/iu.test(v)),
    )
  ) {
    report('emitted a meta refresh', 'POLICY_VIOLATION');
  }
  const urls = open.map(urlsOf);
  if (urls.some(({ loads, links }) => [...loads, ...links].some(isScriptUrl))) {
    report('emitted a script URL', 'POLICY_VIOLATION');
  }
  // Faces are only ever inlined: any other source would be a request on open.
  // Every source of every face is checked, not just the first: a fallback list
  // could otherwise hide a remote `url()` or a `local()` lookup behind an
  // embedded one.
  const fontSources = [...input.css.matchAll(/@font-face\{([^}]*)\}/gu)];
  const embeddedOnly = (body: string): boolean => {
    const urls = [...body.matchAll(/url\(\s*['"]?([^)'"]{0,40})/gu)];
    return (
      urls.length > 0 &&
      !/local\(/iu.test(body) &&
      urls.every((url) => /^data:font\/(?:woff2|woff|ttf|otf);base64,/u.test(url[1] ?? ''))
    );
  };
  if (fontSources.some((match) => !embeddedOnly(match[1] ?? ''))) {
    report('an @font-face rule loads a non-embedded source', 'POLICY_VIOLATION');
  }
  if (fontSources.length > 0 !== input.csp.includes('font-src data:')) {
    report('CSP font-src does not match the embedded faces');
  }
  if (named('script').some((tag) => has(tag, 'src') || has(tag, 'href'))) {
    report('emitted an external script', 'POLICY_VIOLATION');
  }
  if (named('iframe').length > 0) report('emitted an iframe', 'POLICY_VIOLATION');

  if (
    input.ir.policy.network === 'deny' &&
    (urls.some(({ loads }) => loads.some(isRemoteUrl)) ||
      [...styles, input.css].some(cssLoadsRemotely))
  ) {
    report(
      'emitted a remote resource reference while the network policy denies access',
      'POLICY_VIOLATION',
    );
  }

  for (const image of named('img')) {
    if (!has(image, 'alt')) report('an <img> element is missing alt text');
  }

  const ids = valuesOf('data-ak-id').filter((id) => id !== '');
  if (new Set(ids).size !== ids.length) {
    report('duplicate data-ak-id values: a target would resolve ambiguously');
  }

  if (named('table').length !== named('thead').length) {
    report('every table must have a header row');
  }
  if (named('th').some((tag) => !has(tag, 'scope'))) {
    report('a <th> element is missing a scope attribute');
  }
  for (const button of named('button')) {
    if (!has(button, 'type')) report('a <button> element is missing an explicit type');
  }

  if (!/:focus-visible/u.test(html)) report('missing a :focus-visible rule');
  if (!/prefers-reduced-motion/u.test(html)) report('missing a prefers-reduced-motion rule');
  for (const message of motionDiagnostics(input.css)) report(message);

  const markers: [RuntimeFeature, string, boolean][] = [
    ...(Object.entries(FEATURE_MARKERS) as [RuntimeFeature, string][]).map(
      ([feature, marker]): [RuntimeFeature, string, boolean] => [
        feature,
        marker,
        SCRIPTED_FEATURES.includes(feature),
      ],
    ),
    ...(input.moduleFeatures ?? []).map((feature): [RuntimeFeature, string, boolean] => [
      feature.name,
      feature.marker,
      feature.script !== undefined,
    ]),
  ];
  for (const [feature, marker, scripted] of input.deck === true ? [] : markers) {
    const used = input.features.has(feature);
    const emitted = input.css.includes(marker);
    if (used && !emitted) report(`feature "${feature}" is used but its stylesheet was not emitted`);
    if (!used && emitted) {
      report(
        `feature "${feature}" is not used but its stylesheet was emitted (tree-shaking regression)`,
      );
    }
    if (used && scripted && input.js === '') {
      report(`feature "${feature}" requires runtime behavior but no script was emitted`);
    }
  }

  return bag.list();
}

/** Verify the IR itself before rendering, catching compiler-side inconsistencies. */
export function verifyIr(ir: IrDocument, features: ReadonlySet<RuntimeFeature>): Diagnostic[] {
  const bag = new DiagnosticBag();
  const ids = new Set<string>();
  for (const node of ir.nodes) {
    if (ids.has(node.id)) {
      bag.add({
        code: 'INTERNAL_ERROR',
        path: node.path,
        nodeId: node.id,
        message: `duplicate node id "${node.id}"`,
      });
    }
    ids.add(node.id);
    for (const feature of node.runtimeFeatures) {
      if (!features.has(feature)) {
        bag.add({
          code: 'INTERNAL_ERROR',
          path: node.path,
          nodeId: node.id,
          message: `runtime feature "${feature}" was not collected`,
        });
      }
    }
  }
  return bag.list();
}
