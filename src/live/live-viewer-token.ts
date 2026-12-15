/**
 * Signed viewer capabilities for one live session.
 *
 * A viewer token lets its holder read one session's preview, events and
 * snapshot metadata until it expires or the session revokes viewer access.
 * It is separate from the writer credential on purpose: a preview link can be
 * opened in a browser, pasted or leaked without granting `update`, `finish`
 * or any other write.
 *
 * Format: `lv1.<epoch>.<expiresAtSeconds>.<signature>`, where the signature is
 * HMAC-SHA256 over `<sessionId>.<epoch>.<expiresAtSeconds>` under the
 * surface's signing key. Revocation bumps the session's viewer epoch, which
 * every older token names, so no token store is needed.
 *
 * Transport: the preview URL carries the token only in its fragment. The
 * shell exchanges it once (`POST <base>/access` with the token in the
 * `x-live-viewer` header) for an `HttpOnly; SameSite=Strict` cookie scoped to
 * the session's path; every later read sends only the cookie, so no request
 * URL carries the token and no script (the shell's after the exchange, or the
 * sandboxed page's ever) can read it. Non-browser clients may send the header
 * on each read instead. A query parameter is never accepted.
 *
 * No Node-only import is allowed here; the Worker bundles this module.
 */

const PREFIX = 'lv1';

/** Cookie holding the viewer token after the exchange; its Path is the session base. */
export const LIVE_VIEWER_COOKIE = 'ak_live_viewer';
/** Header carrying the viewer token: the exchange, or a non-browser client's reads. */
export const LIVE_VIEWER_HEADER = 'x-live-viewer';

/** The viewer token a request presents: the header, else the cookie. Never the URL. */
export function viewerTokenOf(request: Request): string | null {
  const header = request.headers.get(LIVE_VIEWER_HEADER);
  if (header !== null) return header;
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === LIVE_VIEWER_COOKIE)
      return part.slice(eq + 1).trim();
  }
  return null;
}

/** The `Set-Cookie` value that stores a verified token for one session path. */
export function viewerCookie(
  token: string,
  path: string,
  expiresAt: Date,
  now: Date,
  secure: boolean,
): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  return [
    `${LIVE_VIEWER_COOKIE}=${token}`,
    `Path=${path}`,
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}
const encoder = new TextEncoder();

function base64Url(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

async function sign(secret: string, message: string): Promise<string> {
  return base64Url(
    await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(message)),
  );
}

/** Constant-time comparison of two ASCII strings (viewer tokens, asset keys). */
export function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1)
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

export async function signViewerToken(
  secret: string,
  sessionId: string,
  epoch: number,
  expiresAt: Date,
): Promise<string> {
  const exp = Math.floor(expiresAt.getTime() / 1000);
  return `${PREFIX}.${epoch}.${exp}.${await sign(secret, `${sessionId}.${epoch}.${exp}`)}`;
}

export type ViewerTokenCheck =
  | { ok: true }
  | { ok: false; reason: 'malformed' | 'expired' | 'revoked' };

/** Verify a token for a session at its current epoch. */
export async function verifyViewerToken(
  secret: string,
  sessionId: string,
  currentEpoch: number,
  token: string | null | undefined,
  now: Date,
): Promise<ViewerTokenCheck> {
  if (typeof token !== 'string' || token.length > 256) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) return { ok: false, reason: 'malformed' };
  const [, epochText = '', expText = '', signature = ''] = parts;
  if (!/^\d{1,9}$/u.test(epochText) || !/^\d{1,12}$/u.test(expText)) {
    return { ok: false, reason: 'malformed' };
  }
  const expected = await sign(secret, `${sessionId}.${epochText}.${expText}`);
  if (!equal(expected, signature)) return { ok: false, reason: 'malformed' };
  if (Number(expText) * 1000 <= now.getTime()) return { ok: false, reason: 'expired' };
  if (Number(epochText) !== currentEpoch) return { ok: false, reason: 'revoked' };
  return { ok: true };
}
