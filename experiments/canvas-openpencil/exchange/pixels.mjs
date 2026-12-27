// Rasterize two independent projections, before export and after re-opening.
// A separate (imperfect) external reference is the archive's original thumbnail.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { resolveScene, sceneToSvg } from '../../../dist/canvas/render/index.js';
import { canvasFontFaceCss } from '../../../dist/canvas/text/font-face.js';
import { createFontRegistry } from '../../../dist/canvas/text/fonts.js';
import { parseDesign } from '../../../dist/design/index.js';

function svg(design, frame) {
  const scene = resolveScene(parseDesign(design).document, createFontRegistry());
  return sceneToSvg(scene, { frame, fontCss: canvasFontFaceCss(scene.families) });
}
// Rasterize the actual inline SVG. Drawing an SVG image into a canvas before
// its embedded fonts settle can produce an empty text layer even after decode().
async function raster(page, markup, width, height, bg) {
  await page.setContent(`<!DOCTYPE html><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
    <body style="margin:0;background:${bg}">${markup}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const face of document.fonts)
      if (face.status === 'error') throw new Error('Font load failed');
  });
  const image = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
  return 'data:image/png;base64,' + image.toString('base64');
}

export async function visualProbe() {
  const browser = await chromium.launch({ headless: true });
  try {
    const version = browser.version();
    if (!version.startsWith('153.')) throw new Error('Use CI Chromium 153');
    const page = await browser.newPage({
      offline: true,
      deviceScaleFactor: 1,
      serviceWorkers: 'block',
    });
    await page.route('**/*', (route) => route.abort());
    return {
      version,
      close: () => browser.close(),
      async compare({ archive, session, edited, reopened, name, out }) {
        const original = svg(session.design);
        const compare = async (images, width, height, bg, tag) => {
          const panels = [];
          for (const image of images) {
            panels.push(
              image.startsWith('<svg') ? await raster(page, image, width, height, bg) : image,
            );
          }
          const { counts, contact, ink } = await page.evaluate(
            async ({ images, width, height, bg }) => {
              const canvas = document.createElement('canvas');
              canvas.width = width * images.length;
              canvas.height = height;
              const sheet = canvas.getContext('2d');
              const panel = document.createElement('canvas');
              panel.width = width;
              panel.height = height;
              const ctx = panel.getContext('2d', { willReadFrequently: true });
              const samples = [];
              for (const [i, src] of images.entries()) {
                const img = new Image();
                img.src = src;
                await img.decode();
                ctx.fillStyle = bg;
                ctx.fillRect(0, 0, width, height);
                ctx.drawImage(img, 0, 0, width, height);
                samples.push(ctx.getImageData(0, 0, width, height).data);
                sheet.drawImage(panel, i * width, 0);
              }
              // Count pixels differing in any channel between adjacent panels.
              const counts = samples.slice(1).map((pixels, i) => {
                let changed = 0;
                for (let p = 0; p < pixels.length; p += 4) {
                  for (let c = p; c < p + 4; c++)
                    if (pixels[c] !== samples[i][c]) {
                      changed++;
                      break;
                    }
                }
                return changed;
              });
              ctx.fillRect(0, 0, 1, 1);
              const background = ctx.getImageData(0, 0, 1, 1).data;
              const ink = samples.map((pixels) => {
                let nonBlank = 0;
                for (let i = 0; i < pixels.length; i += 4)
                  if (
                    pixels[i] !== background[0] ||
                    pixels[i + 1] !== background[1] ||
                    pixels[i + 2] !== background[2]
                  )
                    nonBlank++;
                return nonBlank;
              });
              return { counts, contact: canvas.toDataURL(), ink };
            },
            { images: panels, width, height, bg },
          );
          if (out)
            await writeFile(
              join(out, name + '-' + tag + '.png'),
              Buffer.from(contact.split(',')[1], 'base64'),
              { flag: 'wx' },
            );
          return { counts, ink };
        };
        const fit = (markup) =>
          markup.replace(/width="[^"]+" height="[^"]+" viewBox="([^"]+)"/, (_, box) => {
            const [x, y, w, h] = box.split(' ').map(Number);
            // A small, fixed margin keeps shadows and overflowing text in view.
            const view = [x - w * 0.15, y - h * 0.15, w * 1.3, h * 1.3].join(' ');
            return `width="640" height="360" viewBox="${view}"`;
          });
        const {
          counts: [editPixels, reopenPixels],
          ink,
        } = await compare(
          [original, svg(edited), svg(reopened)].map(fit),
          640,
          360,
          '#eeeeee',
          'roundtrip',
        );
        const result = { editPixels, reopenPixels, ink };
        const meta = JSON.parse(archive.metaJSON).client_meta;
        const { width, height } = meta.thumbnail_size;
        const rect = meta.render_coordinates;
        if (width > 1 && height > 1 && rect.width > 0 && rect.height > 0) {
          const { r, g, b } = meta.background_color;
          const bg = 'rgb(' + [r, g, b].map((v) => Math.round(255 * v)).join(',') + ')';
          const doc = parseDesign(session.design).document;
          const thumb =
            'data:image/png;base64,' + Buffer.from(archive.thumbnailPNG).toString('base64');
          result.thumbnail = { width, height, changedByPage: [] };
          // The thumbnail metadata supplies a rectangle but no reliable page ID.
          for (const id of doc.children) {
            const origin = session.viewports.get(id);
            const view = [
              rect.x - origin.x + doc.nodes[id].x,
              rect.y - origin.y,
              rect.width,
              rect.height,
            ].join(' ');
            const frame = svg(session.design, id).replace(
              /width="[^"]+" height="[^"]+" viewBox="[^"]+"/,
              `width="${width}" height="${height}" viewBox="${view}"`,
            );
            const {
              counts: [changed],
            } = await compare([thumb, frame], width, height, bg, 'preview-' + id);
            result.thumbnail.changedByPage.push(changed);
          }
        }
        return result;
      },
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
