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
    ['a tag that never closes its quote', '<img alt="" src="https://evil.test/x" title="a>'],
    ['an external script', '<script src="x.js"></script>'],
    ['a frame', '<iframe></iframe>'],
  ])('still reports %s', (_name, body) => {
    expect(findings(body)).not.toEqual([]);
  });
});
