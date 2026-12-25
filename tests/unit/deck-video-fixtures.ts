/**
 * Narrated decks for the video tests. The recordings are synthesised here, so
 * that their length and the place of every beep are known to the sample.
 */

export const TONE_RATE = 8_000;

export interface Beep {
  at: number;
  seconds?: number;
}

/** Mono 16-bit WAV: silence with a 1 kHz beep at each given second. */
export function wav(seconds: number, beeps: readonly Beep[] = [], level = 0.6): Buffer {
  const samples = Math.round(seconds * TONE_RATE);
  const out = Buffer.alloc(44 + samples * 2);
  out.write('RIFF', 0);
  out.writeUInt32LE(36 + samples * 2, 4);
  out.write('WAVEfmt ', 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(TONE_RATE, 24);
  out.writeUInt32LE(TONE_RATE * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36);
  out.writeUInt32LE(samples * 2, 40);
  for (const beep of beeps) {
    const first = Math.round(beep.at * TONE_RATE);
    const count = Math.round((beep.seconds ?? 0.1) * TONE_RATE);
    for (let i = 0; i < count && first + i < samples; i += 1) {
      const value = Math.sin((2 * Math.PI * 1000 * i) / TONE_RATE) * level;
      out.writeInt16LE(Math.round(value * 32_767), 44 + (first + i) * 2);
    }
  }
  return out;
}

export const audioAsset = (bytes: Buffer) => ({
  type: 'audio/wav',
  data: bytes.toString('base64'),
});

const fade = { kind: 'fade', durationMs: 500, easing: 'standard' };
const cue = (id: string, preset: string, extra: object = {}) => ({
  id,
  kind: 'entrance',
  preset,
  trigger: 'click',
  delayMs: 0,
  durationMs: 600,
  easing: 'standard',
  ...extra,
});

/**
 * Three slides: a narrated title with captions, a narrated list whose two
 * clicks are cued, and a silent chart timed by `duration`.
 */
export function shortDeck(): Record<string, unknown> {
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Video sample', lang: 'en' },
    theme: 'product-studio',
    captions: { mode: 'sidecar', lang: 'en' },
    assets: {
      intro: audioAsset(wav(3, [{ at: 0.5 }])),
      points: audioAsset(wav(5, [{ at: 1.5 }, { at: 3 }, { at: 4 }])),
      bed: audioAsset(wav(20, [], 0)),
    },
    audio: { src: 'asset:bed', gainDb: -20 },
    slides: [
      {
        id: 'open',
        layout: 'cover',
        objects: [
          { type: 'text', id: 'open-title', slot: 'title', text: 'A talk that plays itself' },
        ],
        narration: {
          audio: 'asset:intro',
          captions: [{ startMs: 500, endMs: 2500, text: 'Welcome. This deck narrates itself.' }],
        },
      },
      {
        id: 'points',
        layout: 'title-content',
        transition: fade,
        objects: [
          { type: 'text', id: 'points-title', slot: 'title', text: 'Three things' },
          { type: 'text', id: 'one', step: 1, text: 'Narration sets the pace' },
          {
            type: 'text',
            id: 'two',
            step: 2,
            animation: [cue('two-in', 'rise')],
            text: 'Clicks land on their cue',
          },
        ],
        narration: {
          audio: 'asset:points',
          trimStartMs: 500,
          cues: [
            { cueId: 'step:1', atMs: 1000 },
            { cueId: 'two-in', atMs: 2500 },
          ],
          captions: [
            { startMs: 1000, endMs: 2400, text: 'First, narration sets the pace.' },
            { startMs: 2500, endMs: 4400, text: 'Then clicks land <on their cue> & stay there.' },
          ],
        },
      },
      {
        id: 'numbers',
        layout: 'chart',
        duration: 2,
        transition: fade,
        objects: [
          { type: 'text', id: 'numbers-title', slot: 'title', text: 'Frames per part' },
          {
            type: 'chart',
            id: 'numbers-chart',
            chart: 'bar',
            categories: ['Intro', 'Points', 'Numbers'],
            series: [{ name: 'Seconds', values: [3, 4.5, 2] }],
            animation: [cue('chart-in', 'wipe', { trigger: 'after' })],
          },
        ],
      },
    ],
  };
}

const PARTS = [
  'Where we are',
  'What changed',
  'The plan',
  'How it works',
  'Evidence',
  'Risks',
  'Cost',
  'Timeline',
  'Decisions',
  'Next steps',
];

/** Ten narrated slides of thirty seconds: five minutes, with a beep every ten. */
export function fiveMinuteDeck(): Record<string, unknown> {
  const beeps = [{ at: 1 }, { at: 11 }, { at: 21 }, { at: 29 }];
  return {
    kind: 'deck',
    version: 1,
    meta: { title: 'Five minute sample', lang: 'en' },
    theme: 'product-studio',
    captions: { mode: 'burned-in', lang: 'en' },
    assets: { voice: audioAsset(wav(30, beeps)) },
    slides: PARTS.map((title, i) => ({
      id: `part-${i + 1}`,
      layout: i === 0 ? 'cover' : 'title-content',
      ...(i === 0 ? {} : { transition: fade }),
      objects:
        i === 0
          ? [{ type: 'text', id: 'part-1-title', slot: 'title', text: title }]
          : [
              { type: 'text', id: `part-${i + 1}-title`, slot: 'title', text: title },
              {
                type: 'text',
                id: `part-${i + 1}-first`,
                animation: [cue(`first-${i + 1}`, 'rise')],
                text: `The first point of "${title.toLowerCase()}"`,
              },
              {
                type: 'text',
                id: `part-${i + 1}-second`,
                animation: [cue(`second-${i + 1}`, 'slide-left')],
                text: 'And the second, on its cue',
              },
            ],
      narration: {
        audio: 'asset:voice',
        ...(i === 0
          ? {}
          : {
              cues: [
                { cueId: 'step:1', atMs: 11_000 },
                { cueId: 'step:2', atMs: 21_000 },
              ],
            }),
        captions: [
          { startMs: 1000, endMs: 9000, text: `Part ${i + 1}: ${title.toLowerCase()}.` },
          { startMs: 11_000, endMs: 19_000, text: 'The first point arrives as it is spoken.' },
          { startMs: 21_000, endMs: 29_500, text: 'And the second follows it.' },
        ],
      },
    })),
  };
}
