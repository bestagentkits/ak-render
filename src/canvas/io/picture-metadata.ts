/**
 * Whether a picture's file carries data about itself: EXIF, XMP, comments and
 * their like. It is found by walking the file's blocks, and nothing is read out
 * of it.
 */

const tag = (bytes: Uint8Array, at: number): string =>
  String.fromCharCode(...bytes.subarray(at, at + 4));

function jpeg(bytes: Uint8Array): boolean {
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] as number;
    if (marker === 0xff) at += 1;
    else {
      // APP1 is EXIF or XMP, APP13 the publishing records, FE a comment.
      if (marker === 0xe1 || marker === 0xed || marker === 0xfe) return true;
      if (marker === 0xda || marker === 0xd9) break;
      at += 2 + (((bytes[at + 2] as number) << 8) | (bytes[at + 3] as number));
    }
  }
  return false;
}

const PNG_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

function png(bytes: Uint8Array, view: DataView): boolean {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at))
    if (PNG_CHUNKS.has(tag(bytes, at + 4))) return true;
  return false;
}

function webp(bytes: Uint8Array, view: DataView): boolean {
  for (let at = 12; at + 8 <= bytes.length; ) {
    const name = tag(bytes, at);
    if (name === 'EXIF' || name === 'XMP ') return true;
    const length = view.getUint32(at + 4, true);
    at += 8 + length + (length % 2);
  }
  return false;
}

export function carriesMetadata(mime: string, bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mime === 'image/jpeg') return jpeg(bytes);
  if (mime === 'image/png') return png(bytes, view);
  return mime === 'image/webp' && webp(bytes, view);
}
