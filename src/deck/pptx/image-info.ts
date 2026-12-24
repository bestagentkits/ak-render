/** Pixel size of an embedded PNG, JPEG or GIF, needed to crop or letterbox it. */

export interface PixelSize {
  width: number;
  height: number;
}

export function pixelSize(type: string, bytes: Uint8Array): PixelSize | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: PixelSize | undefined;
  if (type === 'image/png' && bytes.length >= 24) {
    size = { width: view.getUint32(16), height: view.getUint32(20) };
  } else if (type === 'image/gif' && bytes.length >= 10) {
    size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  } else if (type === 'image/jpeg') {
    let at = 2;
    while (at + 9 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1] as number;
      // Start-of-frame markers carry the size; C4, C8 and CC do not.
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        size = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
        break;
      }
      at += 2 + view.getUint16(at + 2);
    }
  }
  return size === undefined || size.width === 0 || size.height === 0 ? undefined : size;
}
