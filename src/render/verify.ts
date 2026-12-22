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

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

const INLINE_HANDLER = /<[^>]+\son[a-z]+\s*=/iu;
const REMOTE_SOURCE = /\ssrc\s*=\s*["']?https?:/iu;
const STYLESHEET_LINK = /<link[^>]+rel=["']?stylesheet/iu;
const CSS_IMPORT = /@import/iu;
const TH_WITHOUT_SCOPE = /<th(?=[\s>])(?![^>]*scope=)[^>]*>/iu;

/**
 * Remove element bodies whose contents are not markup.
 *
 * The runtime is emitted into a `script` element, and its JavaScript legitimately
 * contains text such as `if (open = ...)`; scanning it as markup produced a
 * false "inline handler" report. Attribute-level checks must only ever look at
 * the markup.
 */
/**
 * A comment, or one tag as the HTML parser reads it. A quote opens a value only
 * right after `=`; elsewhere it is an ordinary character. Inside a quoted value,
 * `<`, `>` and spaces are data.
 */
const TAG_OR_COMMENT =
  /<!--(?:-?>|[\s\S]*?--!?>)|<[a-z!/][^\s/>]*(?:=\s*(?:"[^"]*"|'[^']*'|[^\s"'>][^\s>]*)?|[\s/]+|[^\s/>=]+)*>/giu;
const QUOTED = /=\s*(?:"[^"]*"|'[^']*')/gu;

/**
 * The tags of a document and nothing else. Text content, comments, script and
 * style bodies are not markup, and neither is what a quoted attribute value
 * spells, so a title that reads like a tag is not mistaken for one. A quoted
 * value keeps its own start, which is what the URL check looks at.
 *
 * The runtime is emitted into a `script` element, and its JavaScript legitimately
 * contains text such as `if (open = ...)`; scanning it as markup produced a
 * false "inline handler" report.
 */
function markupOnly(html: string): string {
  const bare = html
    .replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/giu, '$1</script>')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, '<style></style>');
  let tags = '';
  let end = 0;
  for (const match of bare.matchAll(TAG_OR_COMMENT)) {
    // Anything that looks like the start of a tag but never closes is kept whole.
    const between = bare.slice(end, match.index);
    const open = /<[a-z!/]/iu.exec(between);
    if (open !== null) tags += between.slice(open.index);
    end = match.index + match[0].length;
    if (match[0].startsWith('<!--')) continue;
    tags += match[0].replace(QUOTED, (value) => value.replace(/[<>]|(?<!=\s*["'])\s/gu, '_'));
  }
  const rest = /<[a-z!/]/iu.exec(bare.slice(end));
  return rest === null ? tags : tags + bare.slice(end + rest.index);
}

export function verifyDocument(input: VerifyInput): Diagnostic[] {
  const bag = new DiagnosticBag();
  const { html } = input;
  const markup = markupOnly(html);
  const report = (
    message: string,
    code: 'SPEC_VALIDATION_ERROR' | 'INTERNAL_ERROR' | 'POLICY_VIOLATION' = 'INTERNAL_ERROR',
  ): void => {
    bag.add({ code, message, path: '$' });
  };

  if (countMatches(markup, /<h1[\s>]/giu) !== 1) {
    report(`expected exactly one <h1>, found ${countMatches(markup, /<h1[\s>]/giu)}`);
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

  if (INLINE_HANDLER.test(markup)) {
    report('emitted inline event handler attribute', 'POLICY_VIOLATION');
  }
  if (STYLESHEET_LINK.test(markup)) report('emitted a remote stylesheet link', 'POLICY_VIOLATION');
  if (CSS_IMPORT.test(markup)) report('emitted an @import rule', 'POLICY_VIOLATION');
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
      urls.every((url) => (url[1] ?? '').startsWith('data:font/woff2;base64,'))
    );
  };
  if (fontSources.some((match) => !embeddedOnly(match[1] ?? ''))) {
    report('an @font-face rule loads a non-embedded source', 'POLICY_VIOLATION');
  }
  if (fontSources.length > 0 !== input.csp.includes('font-src data:')) {
    report('CSP font-src does not match the embedded faces');
  }
  if (/<script[^>]+src=/iu.test(markup)) report('emitted an external script', 'POLICY_VIOLATION');
  if (/<iframe/iu.test(markup)) report('emitted an iframe', 'POLICY_VIOLATION');

  if (input.ir.policy.network === 'deny' && REMOTE_SOURCE.test(markup)) {
    report(
      'emitted a remote resource reference while the network policy denies access',
      'POLICY_VIOLATION',
    );
  }

  const images = markup.match(/<img\b[^>]*>/giu) ?? [];
  for (const image of images) {
    if (!/\salt="/iu.test(image)) report('an <img> element is missing alt text');
  }

  const ids = [...markup.matchAll(/data-ak-id="([^"]+)"/gu)].map((match) => match[1] ?? '');
  if (new Set(ids).size !== ids.length) {
    report('duplicate data-ak-id values: a target would resolve ambiguously');
  }

  const tables = markup.match(/<table\b[^>]*>/giu) ?? [];
  if (tables.length !== countMatches(markup, /<thead>/giu)) {
    report('every table must have a header row');
  }
  if (TH_WITHOUT_SCOPE.test(markup)) report('a <th> element is missing a scope attribute');

  const buttons = markup.match(/<button\b[^>]*>/giu) ?? [];
  for (const button of buttons) {
    if (!/\stype="/iu.test(button)) report('a <button> element is missing an explicit type');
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
