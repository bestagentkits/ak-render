import { mount } from '@bestagentkits/render/canvas-sdk';

const solid = (color) => [{ kind: 'solid', color }];
const card = {
  format: 'akdesign',
  version: 1,
  id: 'postcard',
  name: 'Hội An',
  children: ['board'],
  nodes: {
    board: {
      id: 'board',
      type: 'artboard',
      width: 720,
      height: 400,
      x: 0,
      y: 0,
      children: ['sky', 'sun', 'horizon', 'headline', 'series'],
      fills: solid('#FCF2DF'),
    },
    sky: {
      id: 'sky',
      type: 'shape',
      shape: 'rectangle',
      x: 402,
      y: 0,
      width: 318,
      height: 400,
      fills: solid('#185548'),
      locks: { geometry: true },
    },
    sun: {
      id: 'sun',
      type: 'shape',
      shape: 'ellipse',
      x: 460,
      y: 65,
      width: 198,
      height: 198,
      fills: solid('#F8B34E'),
    },
    horizon: {
      id: 'horizon',
      type: 'shape',
      shape: 'rectangle',
      x: 426,
      y: 213,
      width: 270,
      height: 15,
      fills: solid('#185548'),
    },
    headline: {
      id: 'headline',
      name: 'Headline',
      type: 'text',
      x: 40,
      y: 135,
      width: 350,
      height: 175,
      text: 'Chào Hội An',
      textStyle: { fontSize: 48, fontWeight: 700, color: '#154E42' },
    },
    series: {
      id: 'series',
      type: 'text',
      x: 44,
      y: 74,
      width: 300,
      height: 42,
      text: 'VIỆT NAM     /     01',
      textStyle: { fontSize: 17, fontWeight: 600, letterSpacing: 2, color: '#8F4A1A' },
    },
  },
};

const canvas = mount(document.getElementById('canvas'), {
  versions: [1],
  capabilities: ['edit', 'save', 'export'],
  label: 'Postcard',
});
const feedback = document.getElementById('feedback');
canvas.subscribe((event) => {
  if (['change', 'undo', 'redo'].includes(event.type)) feedback.textContent = 'Unsaved changes';
});
function download(name, content, mime) {
  const link = document.createElement('a');
  link.download = name;
  link.href = URL.createObjectURL(new Blob([content], { type: mime }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function handle(action) {
  try {
    action();
  } catch (error) {
    feedback.textContent = error.message;
  }
}
document.getElementById('save').onclick = () =>
  handle(() => {
    download('postcard.akdesign', canvas.save().source, 'application/json');
    feedback.textContent = 'Design ready';
  });
document.getElementById('export').onclick = () =>
  handle(() => {
    const out = canvas.export('board', 'svg');
    download('postcard.svg', out.content, 'image/svg+xml');
    feedback.textContent = out.warnings.map((w) => w.message).join(' ') || 'SVG ready';
  });
canvas.load(JSON.stringify(card)).catch((error) => {
  feedback.textContent = error.message;
});
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) canvas.dispose();
});
