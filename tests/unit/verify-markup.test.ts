import { describe, expect, it } from 'vitest';
import { verifyDocument } from '../../src/render/verify.js';

function findings(body: string): string[] {
  return verifyDocument({
    html: `<html lang="en"><style>:focus-visible{}@media (prefers-reduced-motion){}</style><main><h1>t</h1>${body}</main></html>`,
    ir: { policy: { network: 'deny' } as never },
    csp: "default-src 'none'; style-src 'nonce-a'; script-src 'none'",
    styleNonce: 'a',
    scriptNonce: 'b',
    features: new Set(),
    css: ':focus-visible{}@media (prefers-reduced-motion:reduce){}',
    js: '',
    deck: true,
  }).map((finding) => finding.message);
}

describe('markup verification', () => {
  it('reads text inside a quoted attribute as data', () => {
    for (const text of [
      '<img src=https://evil.test/x>',
      '<iframe src=https://evil.test/x>',
      '<a onclick=go()>',
      '<script src=x.js>',
    ]) {
      expect(findings(`<p aria-label="a ${text} b" title='${text}'>x</p>`)).toEqual([]);
    }
  });

  it.each([
    ['a remote image', '<img alt="" src="https://evil.test/x">'],
    ['an unquoted remote source', '<img alt="" src=https://evil.test/x>'],
    ['a handler after a quoted value holding >', '<p title="a>b" onclick="go()">x</p>'],
    ['a handler after a stray quote', '<p data-x=a"b onclick=go()>x</p><p title="y">z</p>'],
    ['an image after an empty comment', '<!--><img alt="" src="https://evil.test/x"><!-- -->'],
    [
      'an image after a paragraph end that leaves foreign content',
      '<svg></p><style><!--</style><img alt="" src="https://evil.test/a">--></svg>',
    ],
    [
      'an image after a line break end that leaves foreign content',
      '<math></br><style><!--</style><img alt="" src="https://evil.test/a">--></math>',
    ],
    [
      'an image after an HTML element that leaves foreign content',
      '<svg><div></div><style><!--</style><img alt="" src="https://evil.test/a">--></svg>',
    ],
    [
      'an image after a noscript that scripting reads as raw text',
      '<noscript><p title="</noscript><img alt=&quot;&quot; src=https://evil.test/b>"></noscript>',
    ],
    [
      'an image inside a noscript, which a page without scripts shows',
      '<noscript><img alt="" src="https://evil.test/c"></noscript>',
    ],
    [
      'an image in a style inside foreign content after HTML inside it',
      '<svg><foreignObject><p>a</p></foreignObject><style><img alt="" src="https://evil.test/d"></style></svg>',
    ],
    ['a tag that never closes its quote', '<img alt="" src="https://evil.test/x" title="a>'],
    ['an external script', '<script src="x.js"></script>'],
    ['a frame', '<iframe></iframe>'],
  ])('still reports %s', (_name, body) => {
    expect(findings(body)).not.toEqual([]);
  });

  it.each([
    [
      'a source behind an unquoted value ending in =',
      '<img alt="" data-a=x=" b src=https://evil.test/x y="z">',
    ],
    ['a handler behind an unquoted value ending in =', '<p data-a=x=" b onclick=go() y="z">x</p>'],
    [
      'an image after a title holding a comment opener',
      '<title><!--</title><img alt="" src="https://evil.test/x"><!-- -->',
    ],
    [
      'an image after a textarea holding a comment opener',
      '<textarea><!--</textarea><img alt="" src="https://evil.test/x"><!-- -->',
    ],
    [
      'a frame between a commented script opener and a script',
      '<!-- <script> --><iframe src="https://evil.test/x"></iframe><script></script>',
    ],
    ['a protocol-relative source', '<img alt="" src="//evil.test/x">'],
    ['an entity-encoded source', '<img alt="" src="&#104;ttps&colon;//evil.test/x">'],
    ['a remote srcset candidate', '<img alt="" src="a.png" srcset="a.png 1x, //evil.test/x 2x">'],
    ['a preload image set', '<link rel="preload" as="image" imagesrcset="https://evil.test/x 1x">'],
    ['a meta refresh', '<meta http-equiv="refresh" content="0;url=https://evil.test/">'],
    ['a base element', '<base href="https://evil.test/">'],
    [
      'a remote url in a style attribute',
      '<p style="background:url(&quot;//evil.test/x&quot;)">x</p>',
    ],
    ['an escaped import in a style element', '<style>@\\69mport "a.css";</style>'],
    ['remote object data', '<object data="https://evil.test/x"></object>'],
    ['a remote form action', '<form action="https://evil.test/x"></form>'],
    ['a remote svg image', '<svg><image href="https://evil.test/x"/></svg>'],
    ['a remote svg reference', '<svg><use xlink:href="//evil.test/x#a"/></svg>'],
    ['a handler after a slash', '<svg/onload=go()></svg>'],
    ['a handler right after a quoted value', '<p title="a"onclick=go()>x</p>'],
    ['a script link', '<a href="java&Tab;script:go()">x</a>'],
  ])('reports %s', (_name, body) => {
    expect(findings(body)).not.toEqual([]);
  });

  it('lets text mention an import and a link leave the page', () => {
    expect(
      findings(
        '<section aria-label="Use @import here"><p>@import and url(//x)</p><a href="https://example.test/a">a</a><img alt="@import" src="data:image/png;base64,AA,//8="></section>',
      ),
    ).toEqual([]);
  });
});
