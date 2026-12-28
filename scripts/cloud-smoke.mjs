#!/usr/bin/env node
/**
 * Live smoke test for a deployed cloud renderer: remote MCP plus REST.
 *
 *   BASE_URL=https://render.agentkit.best node scripts/cloud-smoke.mjs
 *   BASE_URL=... TOKEN=<agentkit bearer> node scripts/cloud-smoke.mjs
 *   BASE_URL=... TOKEN=... EXPECT_EXPORT=1 node scripts/cloud-smoke.mjs
 *   BASE_URL=... EXPECT_DOCUMENTS=0 node scripts/cloud-smoke.mjs
 *
 * Without TOKEN only the unauthenticated surface is checked. Where the
 * deployment enables OAuth, that is the discovery chain: /mcp without a bearer
 * answers 401 naming the protected-resource metadata, the metadata names an
 * authorization server, and that server advertises the resource's scopes.
 * Otherwise it is anonymous MCP initialize, tools/list and catalog, and render
 * refused without a bearer. Either way a rejected bearer answers 401 with a
 * Bearer challenge. With OAuth on, the MCP discovery calls run with TOKEN. With
 * TOKEN it also renders through MCP and REST, checks the artifact is the same
 * HTML from both, and runs a share through create, read, revoke and gone.
 * It renders with retainSpec and downloads the page and its spec through the
 * signed URLs artifact-export returns.
 * Screenshot and PDF are checked when the deployment answers them; a 501
 * (no Browser Run binding), or artifact-export answering DOWNLOAD_UNAVAILABLE
 * (no signing key), is reported, and fails only with EXPECT_EXPORT=1.
 *
 * GET /v1/version is always checked, and MCP tools/list must name exactly the
 * tools it reports, over both the 2025-11-25 handshake and a stateless
 * 2026-07-28 request. EXPECT_BUILD=<sha> fails unless the Worker reports that
 * commit (the deploy job sets it); CURRENT_SHA=<sha> only notes a mismatch, so
 * a smoke-only run shows deploy lag without failing.
 * Production must list the document tool and require a bearer for the REST
 * collection. EXPECT_DOCUMENTS=0 checks a deployment with both switched off.
 * With a user token, also read one page of the personal document index.
 *
 * Every listed tool must state readOnlyHint, destructiveHint and openWorldHint
 * as booleans (with OAuth on, that needs TOKEN), /v1/version must name every
 * tool the ChatGPT package's review cases name, and the authorization server must support the OAuth client mode
 * that package declares (packaging/chatgpt/mcp.json). With TOKEN, the artifact
 * must be served as text/html, an invalid spec must come back as a tool error
 * naming its diagnostic, and the expiry of a private render and of a share must
 * match the documented one hour and SHARE_DAYS (default 30) days.
 * /.well-known/openai-apps-challenge is reported when it answers and fails only
 * with EXPECT_OPENAI_CHALLENGE=1.
 *
 * The token is sent only as an Authorization header to BASE_URL and is never
 * printed. Every share this script creates is revoked before it exits.
 */

import { readFileSync } from 'node:fs';
import { reviewedToolNames } from './build-chatgpt-plugin.mjs';
import { expectedOAuthResource } from './release-readiness-lib.mjs';

const BASE_URL = (process.env.BASE_URL ?? 'https://render.agentkit.best').replace(/\/+$/u, '');
const TOKEN = process.env.TOKEN ?? '';
const EXPECT_EXPORT = process.env.EXPECT_EXPORT === '1';
const EXPECT_DOCUMENTS = process.env.EXPECT_DOCUMENTS !== '0';
const EXPECT_BUILD = process.env.EXPECT_BUILD ?? '';
const CURRENT_SHA = process.env.CURRENT_SHA ?? '';
const EXPECT_OPENAI_CHALLENGE = process.env.EXPECT_OPENAI_CHALLENGE === '1';
const SHARE_DAYS = Number(process.env.SHARE_DAYS ?? '30');
const MODERN_PROTOCOL = '2026-07-28';
const ARTIFACT_SECONDS = 60 * 60;

const chatgptPackage = JSON.parse(
  readFileSync(new URL('../packaging/chatgpt/mcp.json', import.meta.url), 'utf8'),
);
const CHATGPT_CLIENT_MODE = Object.values(chatgptPackage.mcpServers)[0]?.extensions?.['com.openai']
  ?.auth?.client?.mode;

const SPEC = {
  version: 1,
  meta: { title: 'Cloud smoke' },
  blocks: [
    { type: 'hero', title: 'Cloud smoke' },
    { type: 'stats', items: [{ label: 'Checks', value: '1' }] },
  ],
};

const failures = [];
const createdShares = [];

function check(condition, label, detail = '') {
  if (condition) {
    console.log(`ok    ${label}`);
  } else {
    console.log(`FAIL  ${label}${detail === '' ? '' : `: ${detail}`}`);
    failures.push(label);
  }
  return condition;
}

function notice(message) {
  console.log(`note  ${message}`);
}

const auth = (withToken) => (withToken && TOKEN !== '' ? { authorization: `Bearer ${TOKEN}` } : {});

let rpcId = 0;

/** POST one JSON-RPC message to /mcp and return { status, body }. */
async function mcp(method, params, withToken = false) {
  rpcId += 1;
  const response = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...auth(withToken),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      ...(method.startsWith('notifications/') ? {} : { id: rpcId }),
      method,
      ...(params === undefined ? {} : { params }),
    }),
  });
  const text = await response.text();
  let body;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body };
}

/** POST one stateless 2026-07-28 request, with its body mirrored in headers. */
async function modernMcp(method, params, withToken = false) {
  rpcId += 1;
  const response = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': MODERN_PROTOCOL,
      'mcp-method': method,
      ...auth(withToken),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: rpcId,
      method,
      params: {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL,
          'io.modelcontextprotocol/clientInfo': { name: 'ak-render-cloud-smoke', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  const text = await response.text();
  let body;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { status: response.status, body };
}

/** GET /v1/version: the deployed build and the tool names it serves. */
async function versionCheck() {
  let response;
  let body;
  // Right after a deploy some edge locations still serve the old build for a
  // few seconds, so wait for the expected one before judging it.
  for (let attempt = 1; ; attempt += 1) {
    response = await fetch(`${BASE_URL}/v1/version`);
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    if (EXPECT_BUILD === '' || body?.build === EXPECT_BUILD || attempt >= 6) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  const ok = check(
    response.status === 200 && Array.isArray(body?.tools) && body.tools.length > 0,
    'GET /v1/version reports the deployed tools',
    `status ${response.status}`,
  );
  if (!ok) return [];
  notice(`deployed ${body.name}@${body.version} build ${body.build ?? '(unknown)'}`);
  check(
    body.tools.includes('document') === EXPECT_DOCUMENTS,
    EXPECT_DOCUMENTS ? 'deployment lists the document tool' : 'deployment omits the document tool',
  );
  if (EXPECT_BUILD !== '') {
    check(body.build === EXPECT_BUILD, 'deployed build matches the commit', `${body.build}`);
  } else if (CURRENT_SHA !== '' && body.build !== CURRENT_SHA) {
    notice(`deployed build ${body.build ?? '(unknown)'} lags ${CURRENT_SHA}; redeploy to sync`);
  }
  check(
    body.protocolVersions?.[0] === MODERN_PROTOCOL,
    `deployment serves MCP ${MODERN_PROTOCOL}`,
    JSON.stringify(body.protocolVersions),
  );
  return body.tools;
}

/** Call one tool and parse its text content as JSON when it is JSON. */
async function callTool(name, args, withToken = false) {
  const { status, body } = await mcp('tools/call', { name, arguments: args }, withToken);
  const result = body?.result;
  const raw = result?.content?.[0]?.text ?? '';
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = { text: raw };
  }
  return { status, isError: result?.isError === true, payload, error: body?.error };
}

/** Whether an ISO expiry lies `seconds` from now, give or take five minutes. */
function expiresIn(expiresAt, seconds) {
  const remaining = (Date.parse(String(expiresAt)) - Date.now()) / 1000;
  return Math.abs(remaining - seconds) < 5 * 60;
}

function isHtmlDocument(html) {
  return /^<!doctype html>/iu.test(html.trimStart()) && html.trimEnd().endsWith('</html>');
}

async function rest(method, path, body, withToken = true) {
  return fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...auth(withToken),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/**
 * Probe /mcp without a bearer. A 401 whose challenge names
 * `resource_metadata` means OAuth is on: check the discovery chain and return
 * true, so the MCP discovery calls run with TOKEN.
 */
async function oauthDiscovery() {
  const probe = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'probe', method: 'tools/list' }),
  });
  const challenge = probe.headers.get('www-authenticate') ?? '';
  const metadataUrl = /resource_metadata="([^"]+)"/u.exec(challenge)?.[1];
  if (probe.status !== 401 || metadataUrl === undefined) return false;
  check(true, 'mcp without a bearer answers 401 naming the resource metadata');

  const metadata = await (await fetch(metadataUrl)).json();
  const issuer = metadata.authorization_servers?.[0];
  check(
    metadata.resource === expectedOAuthResource(BASE_URL) && typeof issuer === 'string',
    'protected-resource metadata names this resource and an authorization server',
    JSON.stringify(metadata),
  );
  const server = await (await fetch(`${issuer}/.well-known/oauth-authorization-server`)).json();
  check(
    server.issuer === issuer &&
      (metadata.scopes_supported ?? []).every((scope) => server.scopes_supported?.includes(scope)),
    'authorization server advertises the resource scopes',
    JSON.stringify(server.scopes_supported),
  );
  const clientModeSupported = {
    cimd: server.client_id_metadata_document_supported === true,
    dcr: typeof server.registration_endpoint === 'string',
    provided: true,
  }[CHATGPT_CLIENT_MODE ?? 'provided'];
  check(
    clientModeSupported === true &&
      (server.code_challenge_methods_supported ?? []).includes('S256'),
    `authorization server supports the ChatGPT package's ${CHATGPT_CLIENT_MODE ?? 'provided'} client with PKCE S256`,
    JSON.stringify({
      registration_endpoint: server.registration_endpoint,
      client_id_metadata_document_supported: server.client_id_metadata_document_supported,
      code_challenge_methods_supported: server.code_challenge_methods_supported,
    }),
  );
  return true;
}

async function unauthenticatedSurface() {
  const deployedTools = await versionCheck();
  const unlisted = reviewedToolNames().filter((name) => !deployedTools.includes(name));
  check(
    unlisted.length === 0,
    'deployment serves every tool the ChatGPT review cases name',
    unlisted.join(','),
  );
  const oauth = await oauthDiscovery();
  if (oauth && TOKEN === '') {
    notice('OAuth is on and TOKEN is not set; MCP discovery calls skipped');
    notice('tool hints in tools/list not checked; they need TOKEN');
  } else {
    await mcpDiscovery(oauth, deployedTools);
  }
  await rejectedBearerChecks();
  await openaiChallenge();
}

/** The OpenAI plugin portal's domain-verification token, when one is set. */
async function openaiChallenge() {
  const response = await fetch(`${BASE_URL}/.well-known/openai-apps-challenge`);
  const body = (await response.text()).trim();
  const served =
    response.status === 200 &&
    (response.headers.get('content-type') ?? '').startsWith('text/plain') &&
    body !== '';
  if (served || EXPECT_OPENAI_CHALLENGE) {
    check(served, 'openai-apps-challenge serves a plain-text token', `status ${response.status}`);
  } else {
    notice(`openai-apps-challenge: status ${response.status} (no token set); skipped`);
  }
}

/** initialize, tools/list, catalog and recipe; with a bearer where OAuth requires one. */
async function mcpDiscovery(withToken, deployedTools) {
  const init = await mcp(
    'initialize',
    {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'ak-render-cloud-smoke', version: '1' },
    },
    withToken,
  );
  check(
    init.status === 200 && typeof init.body?.result?.protocolVersion === 'string',
    'mcp initialize',
    `status ${init.status}`,
  );
  const initialized = await mcp('notifications/initialized', undefined, withToken);
  check(
    initialized.status === 202,
    'mcp notification accepted with 202',
    `status ${initialized.status}`,
  );

  const listed = await mcp('tools/list', {}, withToken);
  const names = (listed.body?.result?.tools ?? []).map((tool) => tool.name);
  check(
    [
      'catalog',
      'search-catalog',
      'describe',
      'validate',
      'render',
      'themes',
      'recipes',
      'recipe',
    ].every((name) => names.includes(name)),
    'mcp tools/list',
    names.join(','),
  );
  check(
    names.join(',') === deployedTools.join(','),
    'mcp tools/list matches /v1/version',
    `${names.join(',')} vs ${deployedTools.join(',')}`,
  );
  const unhinted = (listed.body?.result?.tools ?? [])
    .filter((tool) =>
      ['readOnlyHint', 'destructiveHint', 'openWorldHint'].some(
        (hint) => typeof tool.annotations?.[hint] !== 'boolean',
      ),
    )
    .map((tool) => tool.name);
  check(unhinted.length === 0, 'mcp tools/list states every tool hint', unhinted.join(','));

  const discover = await modernMcp('server/discover', {}, withToken);
  check(
    discover.status === 200 &&
      discover.body?.result?.resultType === 'complete' &&
      discover.body.result.supportedVersions?.includes(MODERN_PROTOCOL),
    `mcp ${MODERN_PROTOCOL} server/discover`,
    `status ${discover.status}`,
  );
  const modernList = await modernMcp('tools/list', {}, withToken);
  const modernNames = (modernList.body?.result?.tools ?? []).map((tool) => tool.name);
  check(
    modernList.status === 200 && modernNames.join(',') === names.join(','),
    `mcp ${MODERN_PROTOCOL} tools/list matches the handshake list`,
    `status ${modernList.status}`,
  );

  const how = withToken ? 'with a bearer' : 'without a bearer';
  const catalog = await callTool('catalog', {}, withToken);
  check(!catalog.isError && catalog.payload.blockCount > 0, `mcp catalog ${how}`);

  const recipe = await callTool('recipe', { name: 'dashboard' }, withToken);
  // The recipe tool replies with the YAML starter spec, not JSON.
  check(
    !recipe.isError && String(recipe.payload.text ?? '').includes('version: 1'),
    `mcp recipe ${how}`,
    JSON.stringify(recipe.payload).slice(0, 200),
  );

  // With OAuth on, the 401 probe already proved render is refused without a bearer.
  if (withToken) return;
  const render = await callTool('render', { spec: SPEC });
  check(
    render.isError && render.payload.code === 'UNAUTHENTICATED',
    'mcp render refused without a bearer',
    JSON.stringify(render.payload),
  );
}

async function rejectedBearerChecks() {
  // A presented bearer the entitlements endpoint rejects is an HTTP 401 with
  // a Bearer challenge, so an MCP client knows to re-authenticate.
  const rejected = await fetch(`${BASE_URL}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-11-25',
      authorization: 'Bearer ak-render-smoke-invalid-token',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'rejected', method: 'tools/list' }),
  });
  check(
    rejected.status === 401 && /^Bearer /u.test(rejected.headers.get('www-authenticate') ?? ''),
    'mcp rejected bearer answers 401 with a Bearer challenge',
    `status ${rejected.status}`,
  );

  const restRender = await rest('POST', '/v1/render', { spec: SPEC }, false);
  check(
    restRender.status === 401,
    'rest render refused without a bearer',
    `status ${restRender.status}`,
  );

  const documents = await rest('GET', '/v1/documents', undefined, false);
  check(
    documents.status === (EXPECT_DOCUMENTS ? 401 : 404),
    EXPECT_DOCUMENTS ? 'documents require a bearer' : 'documents route is disabled',
    `status ${documents.status}`,
  );

  const unknownShare = await rest(
    'GET',
    '/v1/share/11111111-2222-3333-4444-555555555555',
    undefined,
    false,
  );
  check(unknownShare.status === 404, 'unknown share answers 404', `status ${unknownShare.status}`);

  const get = await fetch(`${BASE_URL}/mcp`);
  check(get.status === 405, 'GET /mcp answers 405', `status ${get.status}`);
}

async function authenticatedSurface() {
  if (EXPECT_DOCUMENTS) {
    const documents = await rest('GET', '/v1/documents?limit=1');
    const body = await documents.json().catch(() => null);
    // A license-only smoke token can render but cannot own documents.
    if (documents.status === 403 && body?.code === 'DOC_FORBIDDEN') {
      notice('TOKEN lacks document access; authenticated document list skipped');
    } else {
      check(
        documents.status === 200 && body?.ok === true && Array.isArray(body.documents),
        'rest document list',
        `status ${documents.status}`,
      );
    }
  }
  const validate = await callTool('validate', { spec: SPEC }, true);
  check(
    !validate.isError && validate.payload.ok === true,
    'mcp validate',
    JSON.stringify(validate.payload),
  );

  const render = await callTool('render', { spec: SPEC }, true);
  if (
    !check(
      !render.isError && typeof render.payload.artifactUrl === 'string',
      'mcp render',
      JSON.stringify(render.payload),
    )
  ) {
    return;
  }
  check(
    !JSON.stringify(render.payload).includes('<html'),
    'mcp render keeps HTML out of the reply',
  );
  const artifact = await fetch(render.payload.artifactUrl);
  const artifactHtml = await artifact.text();
  check(
    artifact.status === 200 &&
      (artifact.headers.get('content-type') ?? '').startsWith('text/html') &&
      isHtmlDocument(artifactHtml),
    'mcp artifact is an HTML document served as text/html',
    `status ${artifact.status} ${artifact.headers.get('content-type')}`,
  );
  check(
    expiresIn(render.payload.expiresAt, ARTIFACT_SECONDS),
    'mcp render artifact expires in one hour',
    String(render.payload.expiresAt),
  );

  const invalid = await callTool(
    'render',
    { spec: { ...SPEC, blocks: [{ type: 'no-such-block' }] } },
    true,
  );
  check(
    invalid.isError &&
      typeof invalid.payload.code === 'string' &&
      JSON.stringify(invalid.payload).includes('$.blocks[0].type'),
    'mcp render of an invalid spec is a tool error naming the diagnostic path',
    JSON.stringify(invalid.payload).slice(0, 300),
  );
  // Builds with the failure envelope (apps/cloud/README.md, Failures) class the
  // error and give a requestId; an older build has neither and is not failed here.
  if ('failure' in invalid.payload) {
    check(
      invalid.payload.failure === 'SPEC_INVALID' &&
        invalid.payload.retryable === false &&
        typeof invalid.payload.requestId === 'string' &&
        typeof invalid.payload.remediation === 'string',
      'mcp render of an invalid spec carries the failure envelope',
      JSON.stringify(invalid.payload).slice(0, 300),
    );
  }
  check(
    new TextEncoder().encode(artifactHtml).length === render.payload.bytes,
    'mcp artifact byte count matches the summary',
  );

  const restRender = await rest('POST', '/v1/render', { spec: SPEC });
  const restHtml = await restRender.text();
  check(
    restRender.status === 200 && isHtmlDocument(restHtml),
    'rest render',
    `status ${restRender.status}`,
  );
  check(restHtml === artifactHtml, 'mcp and rest render return identical bytes');

  // Share lifecycle over REST: create, read, revoke, gone.
  const created = await rest('POST', '/v1/share', { spec: SPEC });
  const share = created.status === 201 ? await created.json() : undefined;
  if (
    check(
      share !== undefined && typeof share.id === 'string',
      'share created',
      `status ${created.status}`,
    )
  ) {
    createdShares.push(share.id);
    const read = await rest('GET', `/v1/share/${share.id}`, undefined, false);
    check(
      read.status === 200 && isHtmlDocument(await read.text()),
      'share readable without a bearer',
    );
    const revoked = await rest('DELETE', `/v1/share/${share.id}`);
    check(revoked.status === 200, 'share revoked by its owner', `status ${revoked.status}`);
    if (revoked.status === 200) createdShares.splice(createdShares.indexOf(share.id), 1);
    const gone = await rest('GET', `/v1/share/${share.id}`, undefined, false);
    check(gone.status === 404, 'revoked share no longer resolves', `status ${gone.status}`);
  }

  // Share through MCP, then clean it up.
  const shared = await callTool('render', { spec: SPEC, share: true }, true);
  if (
    check(
      !shared.isError && shared.payload.shared === true,
      'mcp render with share',
      JSON.stringify(shared.payload),
    )
  ) {
    const id = String(shared.payload.artifactUrl).split('/').pop();
    createdShares.push(id);
    check(
      expiresIn(shared.payload.expiresAt, SHARE_DAYS * 24 * 60 * 60),
      `mcp share expires in ${SHARE_DAYS} days`,
      String(shared.payload.expiresAt),
    );
  }

  await artifactExport();

  await exportSurface('screenshot', 'image/png', (bytes) => bytes[0] === 0x89 && bytes[1] === 0x50);
  await exportSurface(
    'pdf',
    'application/pdf',
    (bytes) => new TextDecoder().decode(bytes.slice(0, 4)) === '%PDF',
  );
}

async function artifactExport() {
  const rendered = await callTool('render', { spec: SPEC, retainSpec: true }, true);
  if (
    !check(
      !rendered.isError && rendered.payload.specRetained === true,
      'mcp render with retainSpec',
      JSON.stringify(rendered.payload),
    )
  ) {
    return;
  }
  const exported = await callTool(
    'artifact-export',
    { artifact: rendered.payload.artifactUrl, formats: ['html', 'spec'] },
    true,
  );
  if (exported.isError && exported.payload.code === 'DOWNLOAD_UNAVAILABLE' && !EXPECT_EXPORT) {
    notice('artifact-export: DOWNLOAD_UNAVAILABLE (no signing key); skipped');
    return;
  }
  const downloads = exported.payload.downloads ?? {};
  if (
    !check(
      !exported.isError && typeof downloads.html === 'string' && typeof downloads.spec === 'string',
      'mcp artifact-export',
      JSON.stringify(exported.payload),
    )
  ) {
    return;
  }
  const page = await (await fetch(rendered.payload.artifactUrl)).text();
  const html = await fetch(downloads.html);
  check(
    html.status === 200 && (await html.text()) === page,
    'artifact-export html download matches the artifact',
    `status ${html.status}`,
  );
  const spec = await fetch(downloads.spec);
  const specText = spec.status === 200 ? await spec.text() : '';
  let specMatches = false;
  try {
    specMatches = JSON.stringify(JSON.parse(specText)) === JSON.stringify(SPEC);
  } catch {}
  check(specMatches, 'artifact-export spec download returns the spec', `status ${spec.status}`);
}

async function exportSurface(route, contentType, looksRight) {
  const response = await rest('POST', `/v1/${route}`, { spec: SPEC });
  if (response.status === 501 && !EXPECT_EXPORT) {
    notice(`${route}: 501 EXPORT_UNAVAILABLE (no Browser Run binding); skipped`);
    return;
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  check(
    response.status === 200 &&
      (response.headers.get('content-type') ?? '').startsWith(contentType) &&
      looksRight(bytes),
    `${route} export`,
    `status ${response.status}`,
  );
}

async function cleanup() {
  for (const id of createdShares) {
    const response = await rest('DELETE', `/v1/share/${id}`);
    if (response.status !== 200) notice(`could not revoke share ${id}: status ${response.status}`);
  }
}

console.log(`cloud smoke against ${BASE_URL}`);
try {
  await unauthenticatedSurface();
  if (TOKEN === '') {
    notice('TOKEN is not set; authenticated render, share and export checks skipped');
  } else {
    await authenticatedSurface();
  }
} catch (error) {
  failures.push(error instanceof Error ? error.message : String(error));
  console.log(`FAIL  ${failures.at(-1)}`);
} finally {
  if (TOKEN !== '') await cleanup();
}

if (failures.length > 0) {
  console.error(`cloud smoke FAILED: ${failures.length} check(s)`);
  process.exit(1);
}
console.log('cloud smoke passed');
