// Reproducible classic PDF containing path, literal text and raw RGB artwork.

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';

function stream(data, extra = '', compress = true) {
  const bytes = compress ? deflateSync(data) : Buffer.from(data);
  return `<< ${extra} /Length ${bytes.length}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n${bytes.toString('latin1')}\nendstream`;
}
export const contents = [
  '0.98 0.96 0.91 rg 0 0 320 180 re f',
  'q 0.19 0.38 0.33 rg 1 0 0 1 38 30 cm',
  '0 60 m 35 130 52 25 92 65 c 118 50 l 0 0 l h f* Q',
  '0.13 0.21 0.19 rg BT /F1 20 Tf 32 137 Td (Summer print) Tj ET',
  'q 56 0 0 56 224 45 cm /Im1 Do Q',
].join('\n');
export function sample({
  operations = contents,
  catalog = '',
  page = '',
  image = '',
  images = Buffer.from([186, 87, 55, 231, 183, 96, 237, 210, 173, 88, 126, 101]),
  extra = '',
  compress = true,
  two = false,
  pageHeight = 180,
} = {}) {
  const pageDict = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 ${pageHeight}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im1 6 0 R >> >> ${page} >>`;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalog} >>`,
    `<< /Type /Pages /Count ${two ? '2 /Kids [3 0 R 7 0 R]' : '1 /Kids [3 0 R]'} >>`,
    pageDict,
    stream(operations, '', compress),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    stream(
      images,
      `/Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceRGB ${image}`,
      compress,
    ),
  ];
  if (two) objects.push(pageDict);
  if (extra) objects.push(extra);
  let data = '%PDF-1.4\n%\xBE\xBE\xBE\xBE\n';
  const offsets = [];
  for (const [i, obj] of objects.entries()) {
    offsets.push(data.length);
    data += `${String(i + 1)} 0 obj\n${obj}\nendobj\n`;
  }
  const xref = data.length;
  data += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const at of offsets) data += `${String(at).padStart(10, '0')} 00000 n \n`;
  data += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(data, 'latin1');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(process.argv[2], sample(), { flag: 'wx' });
}
