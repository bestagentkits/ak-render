/**
 * The real documents Worker in this process, for the Cloud Docs client: real
 * routing, auth, rate limits and Durable Object classes over in-memory
 * bindings. Nothing leaves the process.
 */

import { vi } from 'vitest';
import type { Env } from '../../../apps/cloud/src/bindings.js';
import { DocumentObject } from '../../../apps/cloud/src/document-object.js';
import { DocumentOwnerObject } from '../../../apps/cloud/src/document-owner-object.js';
import { handleRequest } from '../../../apps/cloud/src/index.js';
import { clearPrincipalCache } from '../../../apps/cloud/src/principal-cache.js';
import { createCloudDocumentStore } from '../../../src/cloud/cloud-document-store.js';
import {
  type CloudFetch,
  createCloudDocumentsClient,
} from '../../../src/cloud/cloud-documents-client.js';
import { FakeNamespace } from './cloud-live-harness.js';
import { activeEntitlements, FakeR2, harness, ORIGIN, TOKEN } from './cloud-worker-harness.js';

export { ORIGIN, TOKEN };

export interface Sent {
  url: string;
  method: string;
  body: string | undefined;
}

export function cloudWorker() {
  const made = harness({ limits: { render: 10_000, validate: 10_000, 'auth-ip': 10_000 } });
  const bindings: Env = made['env'];
  /** Whom the bearer stands for; change it to take access away. */
  const account = { userId: 'user-1' };
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(activeEntitlements(account.userId)), {
          headers: { 'content-type': 'application/json' },
        }),
    ),
  );
  const now = () => new Date('2026-12-20T12:00:00.000Z');
  Object.assign(bindings, {
    DOCUMENTS_ENABLED: '1',
    DOCUMENTS: new FakeNamespace(
      () => bindings,
      (state, variables) => new DocumentObject(state, variables, now),
    ),
    DOCUMENT_OWNERS: new FakeNamespace(
      () => bindings,
      (state, variables) => new DocumentOwnerObject(state, variables, now),
    ),
    DOCUMENT_BODIES: new FakeR2(),
  });

  const sent: Sent[] = [];
  /**
   * `offline`: nothing arrives. `lost`: it arrives and the answer is lost.
   * `portal`: a sign-in page answers instead of the service.
   */
  const network: { fault?: 'offline' | 'lost' | 'portal' | undefined } = {};
  const fetch: CloudFetch = async (url, init) => {
    sent.push({
      url,
      method: init.method ?? 'GET',
      body: init.body === undefined ? undefined : String(init.body),
    });
    if (network.fault === 'offline') throw new TypeError(`fetch failed ${TOKEN}`);
    if (network.fault === 'portal') return new Response('<html>Sign in to Wi-Fi</html>');
    const response = await handleRequest(new Request(url, init), bindings, now());
    if (network.fault === 'lost') throw new TypeError('socket hang up');
    return response;
  };
  const client = () => createCloudDocumentsClient({ baseUrl: ORIGIN, token: TOKEN, fetch });
  return {
    /** The Worker's in-memory bindings, for a test that calls the Worker itself. */
    bindings,
    account,
    sent,
    network,
    fetch,
    client,
    /** One device: its own client and store. */
    device: () => createCloudDocumentStore(client()),
    signOut: () => {
      account.userId = 'user-2';
      clearPrincipalCache();
    },
  };
}
