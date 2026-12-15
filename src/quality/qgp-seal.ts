/**
 * Host-keyed seal for QGP receipts.
 *
 * A receipt's own digest is an unkeyed SHA-256: it catches an accidental or
 * inconsistent edit, but anyone can recompute it after forging a receipt. A
 * seal is an HMAC-SHA256 of the receipt digest under a secret only the host
 * holds (`receiptKey`), so a report sealed by this host can be told apart
 * from one written by someone else. Web Crypto only: the Worker runs it too.
 */

import { QgpPolicyError } from './qgp-policy.js';

export const QGP_SEAL_PREFIX = 'hmac-sha256:';

/** Shortest host key accepted, in characters. */
export const QGP_SEAL_KEY_MIN_LENGTH = 32;

const HEX = /^[0-9a-f]{64}$/u;

/** Refuse a key too short to be a secret. The message never contains the key. */
export function checkQgpSealKey(key: string): void {
  if (key.length < QGP_SEAL_KEY_MIN_LENGTH) {
    throw new QgpPolicyError(
      `the QGP receipt key must be at least ${QGP_SEAL_KEY_MIN_LENGTH} characters`,
    );
  }
}

function hmacKey(key: string): Promise<CryptoKey> {
  checkQgpSealKey(key);
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

/** Seal a receipt digest. */
export async function qgpSeal(key: string, receiptDigest: string): Promise<string> {
  const mac = await crypto.subtle.sign(
    'HMAC',
    await hmacKey(key),
    new TextEncoder().encode(receiptDigest),
  );
  const hex = [...new Uint8Array(mac)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${QGP_SEAL_PREFIX}${hex}`;
}

/** Does `seal` seal `receiptDigest` under `key`? Compared by Web Crypto, in constant time. */
export async function qgpSealValid(
  key: string,
  receiptDigest: string,
  seal: unknown,
): Promise<boolean> {
  if (typeof seal !== 'string' || !seal.startsWith(QGP_SEAL_PREFIX)) return false;
  const hex = seal.slice(QGP_SEAL_PREFIX.length);
  if (!HEX.test(hex)) return false;
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return crypto.subtle.verify(
    'HMAC',
    await hmacKey(key),
    bytes,
    new TextEncoder().encode(receiptDigest),
  );
}
