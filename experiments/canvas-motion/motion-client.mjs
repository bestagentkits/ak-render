import { effectiveLocks } from '../../dist/design/commands/locks.js';
import { snapshot, validateMotion } from './layers.mjs';

export function mount({ root, current, element, field, button, number, select, change, status }) {
  const data = () => current().state;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const quiet = () => still.matches || data().policy !== 'full';
  const stage = element('div', undefined, 'stage');
  const panel = element('aside');
  const image = element('img');
  image.alt = 'Current timeline frame';
  const slider = element('input');
  slider.type = 'range';
  slider.min = 0;
  slider.step = 1;
  const time = element('output');
  const track = element('div', undefined, 'keys');
  const timeline = element('div', undefined, 'tools');
  const note = element('span', undefined, 'muted');
  const mode = element('div', undefined, 'row');
  let ms = 0,
    active,
    selected = 0,
    point = 0,
    vertex = 0,
    playing = 0;
  const play = button('Play', toggle);
  const download = button('Freeze SVG', () => {
    stop();
    const link = element('a');
    link.download = `frame-${ms}.svg`;
    link.href = source();
    link.click();
  });
  download.className = 'push';
  timeline.append(
    play,
    button('First frame', () => seek(0)),
    time,
    download,
  );
  mode.append(element('p', 'Layer keyframes', 'tag'), note);
  stage.append(image, timeline, field('Time in milliseconds', slider), mode, track);
  root.append(stage, panel);

  function source() {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshot(data(), ms))}`;
  }
  function paint(value) {
    ms = Math.round(Math.max(0, Math.min(value, data().durationMs)));
    slider.value = ms;
    time.textContent = `${ms} / ${data().durationMs} ms`;
    image.src = source();
  }
  function stop() {
    if (playing) cancelAnimationFrame(playing);
    playing = 0;
    play.textContent = 'Play';
  }
  function seek(value) {
    stop();
    paint(value);
  }
  function toggle() {
    if (playing || quiet()) {
      stop();
      return;
    }
    const start = performance.now() - (ms >= data().durationMs ? 0 : ms);
    play.textContent = 'Pause';
    const tick = (now) => {
      if (quiet()) {
        stop();
        return;
      }
      try {
        paint(now - start);
      } catch (error) {
        stop();
        status(error.message, true);
        return;
      }
      if (ms >= data().durationMs) stop();
      else playing = requestAnimationFrame(tick);
    };
    playing = requestAnimationFrame(tick);
  }
  slider.oninput = () => seek(slider.valueAsNumber);
  const policy = () => {
    stop();
    play.disabled = quiet();
    note.textContent = quiet() ? 'Reduced motion · manual scrub only' : 'Select a time to edit';
  };
  still.addEventListener('change', policy);
  window.addEventListener('beforeprint', stop);

  function render() {
    const { design, tracks, durationMs } = data();
    const nodes = Object.values(design.nodes).filter((node) =>
      ['shape', 'path', 'text'].includes(node.type),
    );
    active ??= tracks[0]?.layer ?? nodes[0].id;
    const node = design.nodes[active];
    const locks = effectiveLocks(design, active);
    const locked = locks.includes('motion');
    const fixed = locked || locks.includes('geometry');
    const item = tracks.find((t) => t.layer === active);
    const choose = select(
      'Layer',
      nodes.map((n) => [
        n.id,
        (tracks.some((t) => t.layer === n.id) ? '◆  ' : '') + (n.name ?? n.id),
      ]),
      active,
      (id) => {
        active = id;
        selected = point = vertex = 0;
        render();
      },
    );
    policy();
    slider.max = durationMs;
    paint(ms);
    panel.replaceChildren(
      element('p', 'Motion inspector', 'tag'),
      choose,
      element(
        'p',
        locks.length ? `Locked · ${locks.join(', ')}` : `Stable ID · ${active}`,
        'muted',
      ),
    );
    track.replaceChildren();
    if (!item) {
      panel.append(
        button(
          'Add motion',
          () =>
            change(() => {
              tracks.push({ layer: active, keyframes: [{ offset: 0 }, { offset: 1 }] });
            }),
          locked,
        ),
      );
      return;
    }
    const frames = item.keyframes;
    selected = Math.min(selected, frames.length - 1);
    const currentFrame = frames[selected];
    frames.forEach((frame, i) => {
      const key = button(`${Math.round(frame.offset * durationMs)} ms`, () => {
        selected = i;
        ms = Math.round(frame.offset * durationMs);
        render();
      });
      key.setAttribute('aria-pressed', String(i === selected));
      track.append(key);
    });
    const insert = button(
      'Insert at playhead',
      () => {
        const offset = ms / durationMs;
        const index = frames.findIndex((k) => k.offset > offset);
        if (index < 1 || frames.some((k) => Math.round(k.offset * durationMs) === ms)) {
          status('Choose a time between two keyframes.', true);
          return;
        }
        change(() => {
          const a = frames[index - 1],
            b = frames[index];
          const added = { offset };
          for (const name of ['x', 'y', 'rotation', 'opacity', 'shape']) {
            if (a[name] === undefined && b[name] === undefined) continue;
            const empty = name === 'opacity' ? 1 : 0;
            const t = (offset - a.offset) / (b.offset - a.offset);
            added[name] = (1 - t) * (a[name] ?? empty) + t * (b[name] ?? empty);
          }
          frames.splice(index, 0, added);
          selected = index;
        });
      },
      locked || frames.length >= 32,
    );
    const remove = button(
      'Remove key',
      () =>
        change(() => {
          frames.splice(selected, 1);
          selected--;
        }),
      locked || selected === 0 || selected === frames.length - 1,
    );
    const tools = element('div', undefined, 'tools');
    tools.append(insert, remove);
    track.append(tools);
    const fields = element('div', undefined, 'fields');
    const input = (label, name, disabled) =>
      number(
        label,
        currentFrame[name] ?? (name === 'opacity' ? 1 : 0),
        (value) =>
          change(() => {
            currentFrame[name] = value;
            ms = Math.round(currentFrame.offset * durationMs);
          }),
        disabled,
      );
    fields.append(
      input('Offset X', 'x', fixed),
      input('Offset Y', 'y', fixed),
      input('Rotation °', 'rotation', fixed),
      input('Opacity · 0–1', 'opacity', locked || locks.includes('style')),
    );
    if (item.morph)
      fields.append(input('Morph · 0–1', 'shape', fixed || locks.includes('content')));
    panel.append(
      element('h4', `Key at ${Math.round(currentFrame.offset * durationMs)} ms`),
      fields,
      element('hr'),
    );
    if (item.path) {
      point = Math.min(point, item.path.length - 1);
      const anchor = item.path[point];
      const coords = element('div', undefined, 'fields');
      function pair(label, p) {
        for (const axis of ['x', 'y'])
          coords.append(
            number(
              `${label} ${axis.toUpperCase()}`,
              p[axis],
              (value) =>
                change(() => {
                  p[axis] = value;
                }),
              fixed,
            ),
          );
      }
      pair('Point', anchor);
      if (anchor.c1) pair('In', anchor.c1);
      if (anchor.c2) pair('Out', anchor.c2);
      panel.append(
        select(
          'Motion path',
          item.path.map((_, i) => [i, `Point ${i + 1}`]),
          point,
          (v) => {
            point = Number(v);
            render();
          },
        ),
        coords,
        button(
          'Remove path',
          () =>
            change(() => {
              delete item.path;
            }),
          fixed,
        ),
      );
    } else
      panel.append(
        button(
          'Add curved path',
          () =>
            change(() => {
              const { x, y } = node;
              item.path = [
                { x, y, c2: { x: x + 40, y: y - 40 } },
                { x: x + 100, y, c1: { x: x + 60, y: y - 40 } },
              ];
            }),
          fixed,
        ),
      );
    if (node.type === 'path') {
      const disabled = fixed || locks.includes('content');
      if (item.morph) {
        const points = item.morph.flatMap((part) => part.points);
        vertex = Math.min(vertex, points.length - 1);
        const coords = element('div', undefined, 'fields');
        const p = points[vertex];
        for (const axis of ['x', 'y'])
          coords.append(
            number(
              `Target ${axis.toUpperCase()}`,
              p[axis],
              (n) =>
                change(() => {
                  p[axis] = n;
                }),
              disabled,
            ),
          );
        panel.append(
          select(
            'Morph target',
            points.map((_, i) => [i, `Vertex ${i + 1}`]),
            vertex,
            (v) => {
              vertex = Number(v);
              render();
            },
          ),
          coords,
        );
      } else
        panel.append(
          button(
            'Add morph target',
            () =>
              change(() => {
                item.morph = node.subpaths.map((part) => ({
                  closed: part.closed,
                  points: part.points.map(({ x, y, in: a, out: b }) => ({
                    x,
                    y,
                    ...(a ? { in: a } : {}),
                    ...(b ? { out: b } : {}),
                  })),
                }));
                frames.at(-1).shape = 1;
              }),
            disabled,
          ),
        );
    }
    panel.append(
      button(
        'Remove track',
        () =>
          change(() => {
            tracks.splice(tracks.indexOf(item), 1);
          }),
        locked,
      ),
    );
  }
  return {
    render,
    stop,
    poster: () => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshot(data(), 0))}`,
    validate: () => validateMotion(data()),
    dispose: () => {
      stop();
      still.removeEventListener('change', policy);
      window.removeEventListener('beforeprint', stop);
    },
  };
}
