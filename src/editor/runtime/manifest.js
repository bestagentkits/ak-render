/**
 * The editor manifest the compiler embeds (`#ak-edit-registry`, built by
 * `src/editor/editor-manifest.ts` from the registry's authoring metadata and
 * prop schemas). The insert menu and the inspector are generated from it.
 */

export function readManifest() {
  const element = document.getElementById('ak-edit-registry');
  let parsed = null;
  try {
    parsed = JSON.parse(element?.textContent ?? 'null');
  } catch {
    parsed = null;
  }
  const blocks = Array.isArray(parsed?.blocks) ? parsed.blocks : [];
  const byType = new Map(blocks.map((entry) => [entry.type, entry]));
  const inspector = new Set(
    blocks.filter((entry) => entry.editing === 'inspector').map((entry) => entry.type),
  );
  return { blocks, byType, inspector };
}

/** Media types inserted from a local file, with the file kinds each accepts. */
export const MEDIA_TYPES = {
  image: { kinds: ['image'], accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif' },
  video: { kinds: ['video'], accept: 'video/mp4,video/webm,video/ogg' },
  audio: {
    kinds: ['audio'],
    accept: 'audio/mpeg,audio/ogg,audio/wav,audio/webm,audio/mp4,audio/aac,audio/flac,.m4a,.flac',
  },
  attachment: { kinds: ['file', 'image', 'audio', 'video'], accept: '' },
};

/** A readable label for a prop or type name: `linkText` → "Link text". */
export function humanize(name) {
  const words = String(name)
    .replace(/([a-z])([A-Z])/gu, '$1 $2')
    .replace(/[-_]+/gu, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
