import { parseLibrary } from '../../dist/canvas/library/load.js';
import { scanJson } from '../../dist/design/parse.js';
import { check, digest, identity } from './storage.mjs';

export const maxBytes = 4 * 1024 * 1024;
const capabilities = new Set(['document.summary', 'shape.recolor']);
const text = (value) =>
  typeof value === 'string' &&
  value.trim() === value &&
  value.length > 0 &&
  value.length <= 160 &&
  !/[<>\p{C}]/u.test(value);
function only(value, keys) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
    'Unexpected manifest field',
  );
}
export function declarations(values) {
  check(
    Array.isArray(values) &&
      values.length > 0 &&
      new Set(values).size === values.length &&
      values.every((c) => capabilities.has(c)),
    'Invalid capability set',
  );
  return [...values].sort();
}

function terms(license, provenance) {
  only(license, ['holder', 'spdx', 'name', 'url']);
  only(provenance, ['author', 'source']);
  check(
    text(license.holder) &&
      text(license.spdx) &&
      /^[a-z0-9][a-z0-9.+-]*$/iu.test(license.spdx) &&
      (!Object.hasOwn(license, 'name') || text(license.name)) &&
      (!Object.hasOwn(license, 'url') || (text(license.url) && license.url.startsWith('https://'))),
    'Provide a license identifier and holder',
  );
  check(text(provenance.author) && text(provenance.source), 'Provide a source and author');
}

export function inspect(payload) {
  check(
    Buffer.byteLength(payload) <= maxBytes && !scanJson(payload).problem,
    'Invalid or oversized package',
  );
  const value = JSON.parse(payload);
  const { kind, id, release, name, license, provenance } = value;
  const [owner, slug, ...extra] = typeof id === 'string' ? id.split('.') : [];
  check(
    value.version === 1 &&
      identity(owner) &&
      identity(slug) &&
      !extra.length &&
      text(name) &&
      Number.isSafeInteger(release) &&
      release >= 1 &&
      release <= 1_000_000,
    'Expected an owner.name package at a numbered release',
  );
  terms(license, provenance);
  const metadata = { name, license, provenance };
  let library;
  if (kind === 'ak-library') {
    const parsed = parseLibrary(payload);
    check(parsed.ok && !parsed.warnings.length, 'Invalid or unsupported native library');
    library = parsed.library;
    // Native loading validates token names and types, but keeps extra keys.
    // A registry listing must not publish those keys as package metadata.
    check(
      library.requires === undefined || Array.isArray(library.requires),
      'Expected token requirements',
    );
    for (const token of library.requires ?? []) only(token, ['name', 'type']);
    for (const n of library.notices ?? []) {
      only(n, ['library', 'release', 'components', 'license', 'provenance']);
      terms(n.license, n.provenance);
    }
    metadata.libraryHash = library.sha256;
    metadata.components = library.children;
    metadata.notices = library.notices ?? [];
    metadata.requires = library.requires ?? [];
  } else {
    check(kind === 'ak-extension', 'Unsupported package type');
    only(value, [
      'kind',
      'version',
      'id',
      'release',
      'name',
      'license',
      'provenance',
      'capabilities',
    ]);
    metadata.capabilities = declarations(value.capabilities);
  }
  check(Buffer.byteLength(JSON.stringify(metadata)) <= 64 * 1024, 'Release listing exceeds 64 KiB');
  return {
    owner,
    id,
    kind,
    release,
    ref: `${id}@${release}`,
    digest: digest(payload),
    metadata,
    library,
  };
}
