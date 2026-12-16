// Assemble the opt-in editable copy from a freshly compiled static page.
//
// The static page is the compiler's untouched output: it is what a reader sees
// with JavaScript off. The editable copy appends three elements before
// </body> (the canonical spec as inert JSON, the editor stylesheet and the
// editor script) and adds their nonces to the page's own Content Security
// Policy. No other directive changes: connect-src stays 'none', no
// 'unsafe-inline' and no 'unsafe-eval'. Runs in Node and in the browser.

const SOURCE_ID = 'ak-edit-source';
export const RUNTIME_ID = 'ak-edit-runtime';
export const STYLE_ID = 'ak-edit-style';

/** Small deterministic hash (FNV-1a, base36) for nonces. */
function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** JSON that cannot close its <script> element. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll(' ', '\\u2028')
    .replaceAll(' ', '\\u2029');
}

export interface EditorPayload {
  css: string;
  js: string;
}

export function buildEditable(staticHtml: string, spec: unknown, payload: EditorPayload): string {
  const styleNonce = `akedit${fnv(payload.css)}`;
  const scriptNonce = `akedit${fnv(payload.js)}`;
  const withCsp = staticHtml.replace(
    /(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/u,
    (_, open: string, policy: string, close: string) =>
      open +
      policy
        .replace(/style-src ((?:&#39;[a-z0-9-]+&#39; ?)+)/u, `style-src $1 &#39;nonce-${styleNonce}&#39;`)
        .replace(/script-src ((?:&#39;[a-z0-9-]+&#39; ?)+)/u, `script-src $1 &#39;nonce-${scriptNonce}&#39;`) +
      close,
  );
  if (withCsp === staticHtml) throw new Error('static page has no Content Security Policy');
  const injected =
    `<script type="application/json" id="${SOURCE_ID}">${scriptJson(spec)}</script>` +
    `<style nonce="${styleNonce}" id="${STYLE_ID}">${payload.css}</style>` +
    `<script nonce="${scriptNonce}" id="${RUNTIME_ID}">${payload.js.replaceAll('</script', '<\\/script')}</script>`;
  const at = withCsp.lastIndexOf('</body>');
  return `${withCsp.slice(0, at)}${injected}${withCsp.slice(at)}`;
}

export function readSource(doc: Document): unknown {
  return JSON.parse(doc.getElementById(SOURCE_ID)?.textContent ?? 'null');
}
