/**
 * Where Cloud Docs is and who is calling, from the environment only. A token
 * is never read from an argument, a file in the document folder or a URL.
 */

import { CloudDocumentError } from './cloud-errors.js';

export const CLOUD_URL_ENV = 'AK_RENDER_CLOUD_URL';
/** The first one that is set wins. */
export const CLOUD_TOKEN_ENVS = ['AK_RENDER_ACCESS_TOKEN', 'AK_RENDER_API_KEY'] as const;

export interface CloudConfig {
  /** Origin, plus a path prefix when the deployment has one; no trailing slash. */
  baseUrl: string;
  token: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * HTTPS only, except to this machine. No message echoes the value: a URL can
 * carry a credential by mistake.
 */
export function checkCloudUrl(value: string): string {
  const refuse = (why: string) =>
    new CloudDocumentError(
      'CONFIG',
      `the Cloud URL ${why}; set ${CLOUD_URL_ENV} to an https address`,
    );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw refuse('is not a URL');
  }
  if (url.username !== '' || url.password !== '')
    throw refuse('must not hold a user name or password');
  if (url.search !== '' || url.hash !== '') throw refuse('must not have a query or fragment');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw refuse('must use https (http is accepted only for this machine)');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}

export function checkCloudToken(value: string): string {
  if (!/^[\x21-\x7e]+$/u.test(value)) {
    throw new CloudDocumentError(
      'CONFIG',
      `the Cloud token holds a space or a character a header cannot carry; set ${CLOUD_TOKEN_ENVS.join(' or ')} again`,
    );
  }
  return value;
}

export function cloudConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CloudConfig {
  const url = env[CLOUD_URL_ENV]?.trim();
  const token = CLOUD_TOKEN_ENVS.map((name) => env[name]?.trim()).find((value) => value);
  if (!url || !token) {
    throw new CloudDocumentError(
      'CONFIG',
      `Cloud Docs is not configured: set ${CLOUD_URL_ENV} and ${CLOUD_TOKEN_ENVS.join(' or ')} in the environment`,
    );
  }
  return { baseUrl: checkCloudUrl(url), token: checkCloudToken(token) };
}
