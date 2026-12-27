import { chromium } from '@playwright/test';
import { resolveImage } from '../../dist/canvas/image/asset.js';
import { imageAsset } from '../../dist/canvas/image/edit.js';
import { captureHtml, withDrawnPage } from '../../dist/canvas/io/export-browser.js';
import { prepareFrame } from '../../dist/canvas/io/export-frame.js';
import { reportFrame } from '../../dist/canvas/io/export-judge.js';
import { frameSvg } from '../../dist/canvas/io/export-svg.js';
import { nodeDecompressors } from '../../dist/canvas/text/node-fonts.js';
import { requireInput } from './geometry.mjs';

function rgb(value) {
  requireInput(
    typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value),
    'Use six-digit sRGB colors',
  );
  return [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16));
}

// These functions run on the private offline page. They receive only numbers,
// colors and a screenshot, never instructions from the source document.
async function decodePictures() {
  for (const image of document.querySelectorAll('image')) {
    const data = image.href.baseVal;
    if (!data.startsWith('data:image/')) throw new Error('Expected an embedded picture');
    const img = new Image();
    img.src = data;
    await img.decode();
    const bitmap = await createImageBitmap(img);
    bitmap.close();
  }
}
async function duotone({ png, low, high }) {
  const image = new Image();
  image.src = `data:image/png;base64,${png}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height);
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const ratio = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    for (let j = 0; j < 3; j++) data[i + j] = low[j] + ratio * (high[j] - low[j]);
  }
  ctx.putImageData(pixels, 0, 0);
  return canvas.toDataURL('image/png').split(',')[1];
}

export async function raster(doc, node, action) {
  const { width, height, id, x, y, rotation = 0, flipX = false, flipY = false } = node;
  requireInput(
    ['artboard', 'frame'].includes(node.type) && node.clip === true,
    'Flatten a clipped frame or artboard',
  );
  requireInput(
    [width, height].every((d) => Number.isInteger(d) && d > 0 && d <= 2048) &&
      width * height <= 1048576,
    'Use integer sides up to 2048 and at most 1,048,576 pixels',
  );
  const colors =
    action.op === 'duotone' ? { low: rgb(action.low), high: rgb(action.high) } : undefined;
  const blur = action.op === 'blur' ? action.radius : 0;
  if (action.op === 'blur')
    requireInput(
      Number.isFinite(blur) && blur > 0 && blur <= 32,
      'Blur radius must be above zero and at most 32',
    );
  // Capture in the frame's local space. The resulting native image retains
  // the original layer's transform once, even under a flipped parent.
  const local = {
    ...doc,
    nodes: { ...doc.nodes, [id]: { ...node, rotation: 0, flipX: false, flipY: false } },
  };
  const frame = prepareFrame(local, id, 'png', nodeDecompressors);
  requireInput(
    frame.width === width && frame.height === height && !frame.paintCut,
    'The frame is resized or its own paint leaves its bounds',
  );
  let decodedPixels = 0;
  for (const { item, left } of frame.layers.values()) {
    if (left || item.node.type !== 'image') continue;
    const image = resolveImage(local, item.node);
    requireInput(image.ok, image.message);
    decodedPixels += image.width * image.height;
    requireInput(decodedPixels <= 8 * 1024 * 1024, 'More than 8,388,608 decoded picture pixels');
  }
  const judged = reportFrame(frame, 'png');
  requireInput(
    !judged.changed.length && !judged.restyled.length,
    'Resolve unsupported layers and font substitutions before flattening',
  );
  const bytes = await withDrawnPage(
    {
      html: captureHtml(frameSvg(frame), width, height),
      faces: frame.faces,
      viewport: { width, height },
      scale: 1,
      executablePath: chromium.executablePath(),
      timeoutMs: 30000,
    },
    async (page, remaining) => {
      await page.evaluate(decodePictures);
      if (blur)
        await page.evaluate((amount) => {
          document.querySelector('svg').style.filter = `blur(${amount}px)`;
        }, blur);
      const image = await page.screenshot({
        type: 'png',
        omitBackground: true,
        timeout: remaining(),
      });
      return colors
        ? Buffer.from(
            await page.evaluate(duotone, { png: image.toString('base64'), ...colors }),
            'base64',
          )
        : image;
    },
  );
  const asset = imageAsset(doc, bytes);
  requireInput(asset.ok, asset.message);
  return {
    node: {
      id: action.id,
      type: 'image',
      x,
      y,
      width,
      height,
      rotation,
      flipX,
      flipY,
      asset: asset.id,
      fit: 'fill',
    },
    assets: asset.command ? [asset.command] : [],
    layers: judged.report.layers,
    warnings: frame.warnings,
  };
}
