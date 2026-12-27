/** Exercise a fixed publication viewport without setting clip on the design. */
export const edgeMap = JSON.stringify({
  version: 1,
  frame: 'root',
  lang: 'vi',
  width: 'fixed',
  layers: { title: { use: 'Heading', level: 1 } },
  components: {},
});

export function edgeCase(literal: boolean) {
  return JSON.stringify({
    format: 'akdesign',
    version: 1,
    id: 'edge',
    children: ['root'],
    tokens: {
      'title-size': { type: 'number', value: 42 },
      ink: { type: 'color', value: '#123456' },
    },
    nodes: {
      root: { id: 'root', type: 'frame', x: 0, y: 0, width: 200, height: 80, children: ['title'] },
      title: {
        id: 'title',
        type: 'text',
        x: literal ? 50 : -12,
        y: literal ? -105 : -46,
        width: 220,
        height: 60,
        layoutItem: { height: 'hug' },
        text: literal ? '\n\nTuổi thơ\n\n' : '\nTuổi thơ\n',
        textStyle: {
          fontSize: literal ? 42 : { token: 'title-size' },
          fontWeight: 700,
          color: literal ? '#123456' : { token: 'ink' },
        },
      },
    },
  });
}
