/** XML text for OOXML parts. Every untrusted string passes through `esc`. */

export const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
export const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
/** The three namespaces of a PresentationML part. */
export const PML = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;

/** Characters XML 1.0 cannot carry at all, lone surrogates included. */
const INVALID =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point.
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu;

export function esc(value: string): string {
  return value
    .replace(INVALID, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export interface Relationship {
  id: string;
  /** Last segment of the relationship type URI, or a full URI. */
  type: string;
  target: string;
  external?: boolean;
}

export function relationships(list: readonly Relationship[]): string {
  const items = list.map((rel) => {
    const type = rel.type.includes('://') ? rel.type : `${NS_R}/${rel.type}`;
    const mode = rel.external ? ' TargetMode="External"' : '';
    return `<Relationship Id="${rel.id}" Type="${type}" Target="${esc(rel.target)}"${mode}/>`;
  });
  return `${HEADER}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;
}

export function contentTypes(
  defaults: Readonly<Record<string, string>>,
  overrides: readonly (readonly [string, string])[],
): string {
  const d = Object.entries(defaults).map(
    ([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`,
  );
  const o = overrides.map(
    ([part, type]) => `<Override PartName="/${part}" ContentType="${type}"/>`,
  );
  return `${HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${d.join('')}${o.join('')}</Types>`;
}

export const RELS_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
export const OOXML = 'application/vnd.openxmlformats-officedocument';
