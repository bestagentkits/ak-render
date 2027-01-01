/**
 * Attachment: a file the reader can download, with its name, type, size and
 * a caption. The file is embedded in the spec (`src: asset:<id>`, emitted as
 * a `data:` link with a `download` name, so the page stays one offline file),
 * a relative path that travels beside the page, or an https link. Nothing is
 * fetched: a link is only followed when the reader clicks it.
 */

import { pathKey } from '../../diagnostics.js';
import type { IrNode } from '../../ir.js';
import type { BlockModule, CheckContext } from '../../registry/block-module.js';
import {
  anchorProps,
  define,
  str as strProp,
  txt,
  urlProp,
} from '../../registry/define-helpers.js';
import { figureCaption, nodeAttributes, stringProp } from '../../render/block-helpers.js';
import { chromeFor } from '../../render/chrome-strings.js';
import { escapeText, escapeUrl, renderAttributes } from '../../render/escape.js';
import {
  assetReferenceId,
  EMBEDDED_ASSET_EXTENSIONS,
  type EmbeddedAsset,
  embeddedDataUri,
  formatBytes,
} from '../../spec/embedded-assets.js';

/** Short label for a MIME type, e.g. `PDF`, `DOCX`, `PNG`. */
const TYPE_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(EMBEDDED_ASSET_EXTENSIONS)
    .reverse()
    .map(([extension, type]) => [type, extension.toUpperCase()]),
);

function lastSegment(reference: string): string {
  const path = reference.split(/[?#]/u)[0] ?? '';
  const segment =
    path
      .split('/')
      .filter((part) => part !== '')
      .pop() ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function extensionOf(name: string): string {
  const match = /\.([a-z0-9]{1,8})$/iu.exec(name);
  return match?.[1]?.toUpperCase() ?? '';
}

interface ResolvedFile {
  href: string;
  /** Name shown to readers: the title, else the file name. */
  name: string;
  /** Name the download is saved under: always the file's own name. */
  fileName: string;
  badge: string;
  meta: string[];
  download: boolean;
}

function resolveFile(
  node: IrNode,
  assets: Record<string, EmbeddedAsset> | undefined,
): ResolvedFile {
  const src = stringProp(node, 'src');
  const title = stringProp(node, 'title');
  const id = assetReferenceId(src);
  const asset = id === undefined ? undefined : assets?.[id];
  if (asset !== undefined) {
    const name = asset.name ?? `${asset.id}.${(TYPE_LABELS[asset.type] ?? 'bin').toLowerCase()}`;
    const badge = TYPE_LABELS[asset.type] ?? extensionOf(name);
    return {
      href: embeddedDataUri(asset),
      name: title || name,
      fileName: name,
      badge,
      meta: [badge, formatBytes(asset.bytes)],
      download: true,
    };
  }
  const remote = /^https?:/iu.test(src);
  const file = lastSegment(src);
  const badge = extensionOf(file);
  return {
    href: escapeUrl(src),
    name: title || file || src,
    fileName: file,
    badge,
    meta: badge === '' ? [] : [badge],
    download: !remote,
  };
}

function render(
  node: IrNode,
  context: { ir: { assets?: Record<string, EmbeddedAsset>; meta: { locale: string } } },
): string {
  const chrome = chromeFor(context.ir.meta.locale);
  const file = resolveFile(node, context.ir.assets);
  const downloadName = file.download ? lastSegment(file.fileName) || 'file' : '';
  const action = chrome(file.download ? 'Download' : 'Open link');
  const link = renderAttributes({
    class: 'ak-attachment-link',
    href: file.href,
    ...(file.download ? { download: downloadName } : { rel: 'noreferrer noopener' }),
  });
  return [
    `<figure${renderAttributes(nodeAttributes(node, { class: 'ak-block ak-attachment' }))}>`,
    `<a${link}>`,
    `<span class="ak-attachment-badge" aria-hidden="true">${escapeText(file.badge || chrome('FILE'))}</span>`,
    `<span class="ak-attachment-body"><span class="ak-attachment-name">${escapeText(file.name)}</span>`,
    `<span class="ak-attachment-meta">${escapeText([...file.meta, action].join(' · '))}</span></span>`,
    `<svg class="ak-attachment-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12m-5-5 5 5 5-5M5 20h14"/></svg>`,
    '</a>',
    figureCaption(node.props.caption),
    '</figure>',
  ].join('');
}

/** A download needs a name the reader can trust: say so when there is none. */
function check(node: IrNode, { bag }: CheckContext): void {
  const src = stringProp(node, 'src');
  if (assetReferenceId(src) !== undefined || /^https?:/iu.test(src)) return;
  if (lastSegment(src) === '') {
    bag.add({
      code: 'SPEC_VALIDATION_ERROR',
      path: pathKey(node.path, 'src'),
      nodeId: node.id,
      message: 'an attachment path must name a file, not a folder',
    });
  }
}

export const attachmentBlock: BlockModule = {
  definition: define({
    type: 'attachment',
    category: 'media',
    tags: ['file'],
    useCases: ['attach a PDF', 'share a source file'],
    purpose: 'A downloadable file with its name, type, size and caption.',
    summary: 'Attachment: a file to download, with type, size and caption.',
    props: {
      src: urlProp({
        required: true,
        embedded: true,
        schemes: ['https'],
        description:
          'asset:<id> for a file embedded in the spec, a relative path beside the page, or an https link. Never fetched.',
      }),
      title: strProp({
        maxLength: 200,
        description: 'Name shown to readers; defaults to the file name.',
      }),
      caption: txt(),
      ...anchorProps,
    },
    runtimeFeatures: ['attachment'],
    sizing: {
      sizes: ['medium'],
      default: 'medium',
      responsive: 'A full-width row that wraps its name; the caption sits below.',
    },
    a11y: 'One real link whose text names the file, its type and size, and whether it downloads or opens; the badge and arrow are hidden from assistive technology.',
  }),
  render,
  check,
  authoring: {
    editing: 'inspector',
    category: 'media',
    insertable: true,
    inspect: ['title', 'caption'],
  },
};
